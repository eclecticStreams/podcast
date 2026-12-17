const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const REC_DIR = process.env.REC_DIR || path.join(__dirname, 'recordings');
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024; // 4 GB per file
const MAX_PEERS = 8;

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const safe = (s) => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

const roomKeys = new Map(); // room -> hostKey
const rooms = new Map(); // room -> { peers: Map(id -> {ws,name,isHost}), rec: null | {session, mode} }
const sessions = new Set(); // "room/session"

fs.mkdirSync(REC_DIR, { recursive: true });

app.use(express.static(path.join(__dirname, 'public')));

// ICE servers. Add a TURN server via env vars for guests on strict networks.
app.get('/api/config', (req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(','),
      username: process.env.TURN_USER || '',
      credential: process.env.TURN_PASS || '',
    });
  }
  res.json({ iceServers });
});

// Each participant uploads their own local recording here when the host stops recording.
app.post('/upload', (req, res) => {
  const room = safe(req.query.room);
  const session = safe(req.query.session);
  const name = safe(req.query.name) || 'guest';
  const ext = ['webm', 'mp4'].includes(req.query.ext) ? req.query.ext : 'webm';
  if (!sessions.has(`${room}/${session}`)) return res.status(403).json({ error: 'Unknown session' });

  const dir = path.join(REC_DIR, room, session);
  fs.mkdirSync(dir, { recursive: true });
  const out = fs.createWriteStream(path.join(dir, `${name}.${ext}`));
  let size = 0;
  req.on('data', (d) => {
    size += d.length;
    if (size > MAX_UPLOAD) {
      req.destroy();
      out.destroy();
    }
  });
  req.pipe(out);
  out.on('finish', () => res.json({ ok: true, size }));
  out.on('error', () => res.status(500).json({ error: 'Write failed' }));
});

function checkKey(req, res) {
  const room = safe(req.query.room || req.params.room);
  if (!roomKeys.has(room) || roomKeys.get(room) !== req.query.key) {
    res.status(403).json({ error: 'Host key required' });
    return null;
  }
  return room;
}

app.get('/api/recordings', (req, res) => {
  const room = checkKey(req, res);
  if (!room) return;
  const session = safe(req.query.session);
  const dir = path.join(REC_DIR, room, session);
  if (!fs.existsSync(dir)) return res.json({ files: [] });
  const files = fs.readdirSync(dir).map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size }));
  res.json({ files });
});

app.get('/files/:room/:session/:file', (req, res) => {
  const room = checkKey(req, res);
  if (!room) return;
  const file = path.join(REC_DIR, room, safe(req.params.session), path.basename(req.params.file));
  if (!fs.existsSync(file)) return res.status(404).end();
  res.download(file);
});

// ---------- Signaling ----------
function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj, exceptId) {
  for (const [id, p] of room.peers) if (id !== exceptId) send(p.ws, obj);
}

wss.on('connection', (ws) => {
  let roomId = null;
  let myId = null;
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'join' && !roomId) {
      const rid = safe(msg.room);
      const hostKey = safe(msg.hostKey);
      if (!rid) return send(ws, { type: 'error', message: 'Invalid room' });
      if (!roomKeys.has(rid)) {
        if (!hostKey) return send(ws, { type: 'error', message: 'This studio has not been opened by the host yet.' });
        roomKeys.set(rid, hostKey);
      }
      const isHost = !!hostKey && roomKeys.get(rid) === hostKey;
      if (!rooms.has(rid)) rooms.set(rid, { peers: new Map(), rec: null });
      const room = rooms.get(rid);
      if (room.peers.size >= MAX_PEERS) return send(ws, { type: 'error', message: 'Studio is full.' });

      roomId = rid;
      myId = crypto.randomBytes(4).toString('hex');
      const name = String(msg.name || 'Guest').slice(0, 40);
      const peers = [...room.peers].map(([id, p]) => ({ id, name: p.name, isHost: p.isHost }));
      room.peers.set(myId, { ws, name, isHost });
      send(ws, { type: 'joined', id: myId, isHost, peers, rec: room.rec });
      broadcast(room, { type: 'peer-joined', id: myId, name, isHost }, myId);
      return;
    }

    const room = rooms.get(roomId);
    if (!room) return;

    if (msg.type === 'signal') {
      const target = room.peers.get(msg.to);
      if (target) send(target.ws, { type: 'signal', from: myId, data: msg.data });
    } else if (msg.type === 'rec') {
      const me = room.peers.get(myId);
      if (!me || !me.isHost) return;
      if (msg.action === 'start') {
        const session = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(2).toString('hex');
        sessions.add(`${roomId}/${session}`);
        room.rec = { session, mode: msg.mode === 'audio' ? 'audio' : 'video' };
        broadcast(room, { type: 'rec', action: 'start', ...room.rec });
      } else if (msg.action === 'stop' && room.rec) {
        const s = room.rec;
        room.rec = null;
        broadcast(room, { type: 'rec', action: 'stop', session: s.session, mode: s.mode });
      }
    } else if (msg.type === 'name') {
      const me = room.peers.get(myId);
      if (me) {
        me.name = String(msg.name || '').slice(0, 40);
        broadcast(room, { type: 'name', id: myId, name: me.name }, myId);
      }
    }
  });

  ws.on('close', () => {
    const room = rooms.get(roomId);
    if (!room) return;
    room.peers.delete(myId);
    broadcast(room, { type: 'peer-left', id: myId });
    if (room.peers.size === 0) rooms.delete(roomId);
  });
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

server.listen(PORT, () => console.log(`Podcast Studio running on http://localhost:${PORT}`));
