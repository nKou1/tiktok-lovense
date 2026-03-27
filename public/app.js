const socket = io();

// DOM Elements
const appStatus = document.getElementById('app-status');
const toyStatus = document.getElementById('toy-status');
const qrSection = document.getElementById('qr-section');
const qrImage = document.getElementById('qr-image');
const queueCount = document.getElementById('queue-count');
const queueList = document.getElementById('queue-list');
const eventLogs = document.getElementById('event-logs');
const rawPayloads = document.getElementById('raw-payloads');
const configEditor = document.getElementById('config-editor');
const connectionDot = document.getElementById('connection-dot');
const connectionText = document.getElementById('connection-text');

// Buttons
const btnConnect = document.getElementById('btn-connect');
const btnTest = document.getElementById('btn-test');
const btnSaveConfig = document.getElementById('btn-save-config');

// Socket Events
socket.on('connect', () => {
    connectionDot.style.background = '#4caf50';
    connectionText.textContent = '接続済み';
});

socket.on('disconnect', () => {
    connectionDot.style.background = '#f44336';
    connectionText.textContent = '切断中';
});

socket.on('state_update', (data) => {
    if (data.lovense) updateLovenseStatus(data.lovense);
    if (data.queue) updateQueue(data.queue);
    if (data.logs) updateLogs(data.logs);
    if (data.rawPayloads) updateRawPayloads(data.rawPayloads);
    if (data.giftConfig) {
        if (!configEditor.matches(':focus')) {
            configEditor.value = JSON.stringify(data.giftConfig, null, 2);
        }
    }
});

function updateLovenseStatus(lovense) {
    if (lovense.connected) {
        appStatus.textContent = 'ON';
        appStatus.className = 'status-val status-on';
    } else {
        appStatus.textContent = 'OFF';
        appStatus.className = 'status-val status-off';
    }

    toyStatus.textContent = `${lovense.toys.length} toys`;
    toyStatus.className = lovense.toys.length > 0 ? 'status-val status-on' : 'status-val status-off';

    if (lovense.qrCode && !lovense.connected) {
        qrSection.style.display = 'block';
        qrImage.src = lovense.qrCode;
    } else {
        qrSection.style.display = 'none';
    }
}

function updateQueue(queue) {
    queueCount.textContent = queue.length;
    queueList.innerHTML = '';
    
    if (queue.length === 0) {
        queueList.innerHTML = '<p style="color:#666">キューは空です</p>';
        return;
    }

    queue.forEach(item => {
        const div = document.createElement('div');
        div.className = 'queue-item';
        div.innerHTML = `<strong>${item.username}</strong>: ${item.giftName} (強度:${item.intensity}, ${item.duration}s)`;
        queueList.appendChild(div);
    });
}

function updateLogs(logs) {
    eventLogs.innerHTML = '';
    logs.forEach(log => {
        const div = document.createElement('div');
        div.className = 'log-entry';
        const time = new Date(log.timestamp).toLocaleTimeString();
        div.innerHTML = `<span class="log-time">[${time}]</span> <span class="log-${log.type}">${log.message}</span>`;
        eventLogs.appendChild(div);
    });
}

function updateRawPayloads(payloads) {
    rawPayloads.innerHTML = '';
    payloads.forEach(p => {
        const div = document.createElement('div');
        div.className = 'log-entry';
        const time = new Date(p.timestamp).toLocaleTimeString();
        div.innerHTML = `<span class="log-time">[${time}]</span> <pre style="margin:0; font-size:0.7rem;">${JSON.stringify(p.data, null, 2)}</pre>`;
        rawPayloads.appendChild(div);
    });
}

// Button Actions
btnConnect.addEventListener('click', async () => {
    btnConnect.disabled = true;
    try {
        const res = await fetch('/api/lovense/connect', { method: 'POST' });
        if (!res.ok) throw new Error('接続リクエストに失敗しました');
    } catch (err) {
        alert(err.message);
    } finally {
        btnConnect.disabled = false;
    }
});

btnTest.addEventListener('click', async () => {
    const giftName = document.getElementById('test-gift-name').value;
    const repeatCount = parseInt(document.getElementById('test-repeat').value);
    
    try {
        await fetch('/api/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ giftName, repeatCount })
        });
    } catch (err) {
        alert('テスト送信に失敗しました');
    }
});

btnSaveConfig.addEventListener('click', async () => {
    try {
        const config = JSON.parse(configEditor.value);
        const res = await fetch('/api/gift-config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config)
        });
        if (res.ok) {
            alert('設定を保存しました');
        } else {
            throw new Error('保存に失敗しました');
        }
    } catch (err) {
        alert('JSON形式が正しくありません: ' + err.message);
    }
});
