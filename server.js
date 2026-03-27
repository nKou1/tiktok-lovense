import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import axios from 'axios';
import dotenv from 'dotenv';
import cors from 'cors';
import { io as socketIoClient } from 'socket.io-client';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: { origin: "*" }
});

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// --- State Management ---
let state = {
    lovense: {
        token: null,
        socketUrl: null,
        connected: false,
        toys: [],
        qrCode: null
    },
    queue: [],
    logs: [],
    rawPayloads: []
};

let giftConfig = {};
let lovenseSocket = null;
let isProcessingQueue = false;

// --- Load Configuration ---
async function loadConfig() {
    try {
        const data = await fs.readFile(path.join(__dirname, 'gift-config.json'), 'utf8');
        giftConfig = JSON.parse(data);
        console.log('✅ Gift config loaded');
    } catch (err) {
        console.error('❌ Failed to load gift config:', err.message);
        giftConfig = { gifts: [], default: { intensity: 1, duration: 1, cooldown: 1 } };
    }
}
loadConfig();

// --- Utils ---
function addLog(message, type = 'info') {
    const log = { timestamp: new Date().toISOString(), message, type };
    state.logs.unshift(log);
    if (state.logs.length > 100) state.logs.pop();
    io.emit('state_update', { logs: state.logs });
}

function addRawPayload(payload) {
    state.rawPayloads.unshift({ timestamp: new Date().toISOString(), data: payload });
    if (state.rawPayloads.length > 50) state.rawPayloads.pop();
    io.emit('state_update', { rawPayloads: state.rawPayloads });
}

// --- Lovense API Integration ---
async function connectLovense() {
    try {
        const developerToken = process.env.LOVENSE_DEVELOPER_TOKEN;
        if (!developerToken) throw new Error('LOVENSE_DEVELOPER_TOKEN is not set in .env');

        addLog('Connecting to Lovense API...');

        // 1. Get Token
        const tokenRes = await axios.post('https://api.lovense-api.com/api/basicapi/getToken', {
            token: developerToken,
            uid: 'tiktok-user'
        });

        if (tokenRes.data.code !== 200) throw new Error(`getToken failed: ${tokenRes.data.message}`);
        state.lovense.token = tokenRes.data.data.token;
        state.lovense.qrCode = tokenRes.data.data.qr;

        // 2. Get Socket URL
        const socketRes = await axios.post('https://api.lovense-api.com/api/basicapi/getSocketUrl', {
            token: state.lovense.token
        });

        if (socketRes.data.code !== 200) throw new Error(`getSocketUrl failed: ${socketRes.data.message}`);
        state.lovense.socketUrl = socketRes.data.data.url;

        // 3. Connect Socket.IO
        setupLovenseSocket();

        io.emit('state_update', { lovense: state.lovense });
        addLog('Lovense initial setup complete. Scan QR code if needed.');
    } catch (err) {
        addLog(`Lovense connection error: ${err.message}`, 'error');
        state.lovense.connected = false;
        io.emit('state_update', { lovense: state.lovense });
    }
}

function setupLovenseSocket() {
    if (lovenseSocket) {
        lovenseSocket.disconnect();
    }

    addLog(`Connecting to Lovense Socket: ${state.lovense.socketUrl}`);
    lovenseSocket = socketIoClient(state.lovense.socketUrl, {
        transports: ['websocket'],
        query: { token: state.lovense.token }
    });

    lovenseSocket.on('connect', () => {
        addLog('Lovense Socket connected');
        state.lovense.connected = true;
        io.emit('state_update', { lovense: state.lovense });
    });

    lovenseSocket.on('disconnect', () => {
        addLog('Lovense Socket disconnected', 'warn');
        state.lovense.connected = false;
        io.emit('state_update', { lovense: state.lovense });
    });

    lovenseSocket.on('toy_list', (data) => {
        addLog(`Toys updated: ${Object.keys(data).length} toys found`);
        state.lovense.toys = Object.values(data);
        io.emit('state_update', { lovense: state.lovense });
    });

    lovenseSocket.on('error', (err) => {
        addLog(`Lovense Socket error: ${err}`, 'error');
    });
}

async function sendToyCommand(intensity, duration) {
    if (!state.lovense.connected || state.lovense.toys.length === 0) {
        addLog('Skipping command: Lovense or Toy not connected', 'warn');
        return;
    }

    const command = {
        token: state.lovense.token,
        command: "Vibrate",
        strength: intensity,
        timeSec: duration,
        apiVer: 1
    };

    addLog(`Sending command: Intensity=${intensity}, Duration=${duration}s`);
    
    // Send to all connected toys
    for (const toy of state.lovense.toys) {
        lovenseSocket.emit('basicapi_send_toy_command_ts', {
            ...command,
            toyId: toy.id
        });
    }
}

// --- Queue Management ---
async function processQueue() {
    if (isProcessingQueue || state.queue.length === 0) return;

    isProcessingQueue = true;
    while (state.queue.length > 0) {
        const item = state.queue.shift();
        io.emit('state_update', { queue: state.queue });

        addLog(`Processing gift: ${item.giftName} from ${item.username}`);
        
        await sendToyCommand(item.intensity, item.duration);
        
        // Wait for duration + cooldown
        const waitTime = (item.duration + (item.cooldown || 0)) * 1000;
        await new Promise(resolve => setTimeout(resolve, waitTime));
    }
    isProcessingQueue = false;
}

function addToQueue(giftInfo) {
    // Apply config logic
    let config = giftConfig.gifts.find(g => g.giftId === giftInfo.giftId) ||
                 giftConfig.gifts.find(g => g.giftName === giftInfo.giftName) ||
                 giftConfig.default;

    let intensity = config.intensity;
    let duration = config.duration;
    let cooldown = config.cooldown || 0;

    // Repeat count adjustments
    if (giftInfo.repeatCount >= 10) {
        intensity += 2;
        duration += 2;
    } else if (giftInfo.repeatCount >= 5) {
        intensity += 2;
    }

    // Constraints (1-20)
    intensity = Math.max(1, Math.min(20, intensity));
    duration = Math.max(1, Math.min(20, duration));

    const queueItem = {
        ...giftInfo,
        intensity,
        duration,
        cooldown
    };

    state.queue.push(queueItem);
    io.emit('state_update', { queue: state.queue });
    addLog(`Added to queue: ${giftInfo.giftName} (x${giftInfo.repeatCount})`);
    
    processQueue();
}

// --- Routes ---

// Webhook Reception
app.post('/webhook/tikfinity', (req, res) => {
    const token = req.headers['authorization'] || req.query.token;
    if (process.env.WEBHOOK_TOKEN && token !== process.env.WEBHOOK_TOKEN) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    const payload = req.body;
    addRawPayload(payload);

    // Flexible extraction
    const giftName = payload.giftName || payload.event?.giftName || 'Unknown';
    const giftId = payload.giftId || payload.event?.giftId || null;
    const username = payload.username || payload.event?.username || 'Anonymous';
    const repeatCount = parseInt(payload.repeatCount || payload.event?.repeatCount || 1);
    const eventType = payload.eventType || payload.type || 'gift';

    if (eventType === 'gift' || payload.giftName) {
        addToQueue({ giftName, giftId, username, repeatCount, eventType });
    }

    res.json({ status: 'ok' });
});

// API Endpoints
app.get('/api/state', (req, res) => {
    res.json({ ...state, giftConfig });
});

app.post('/api/lovense/connect', async (req, res) => {
    await connectLovense();
    res.json({ status: 'ok' });
});

app.post('/api/gift-config', async (req, res) => {
    try {
        giftConfig = req.body;
        await fs.writeFile(path.join(__dirname, 'gift-config.json'), JSON.stringify(giftConfig, null, 2));
        addLog('Gift configuration updated');
        res.json({ status: 'ok' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/test', (req, res) => {
    const testGift = {
        giftName: req.body.giftName || 'Test Gift',
        giftId: req.body.giftId || 'test',
        username: 'Tester',
        repeatCount: req.body.repeatCount || 1,
        eventType: 'gift'
    };
    addToQueue(testGift);
    res.json({ status: 'ok' });
});

// --- Server Start ---
const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
});

io.on('connection', (socket) => {
    socket.emit('state_update', { ...state, giftConfig });
});
