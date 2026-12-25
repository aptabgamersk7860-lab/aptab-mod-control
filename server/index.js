const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 32) {
  console.error('Set ADMIN_TOKEN to a random secret of at least 32 characters.');
  process.exit(1);
}

const DATA_FILE = path.join(__dirname, 'data.json');
const seed = {
  globalEnabled: true,
  updatedAt: new Date().toISOString(),
  mods: [{
    id: 'stablefps',
    name: 'Stable FPS Plus',
    version: '26.2-22',
    minecraft: '26.2',
    environment: 'client',
    desiredEnabled: true,
    integrationStatus: 'registered_adapter_pending',
    note: 'Registered; runtime adapter not yet implemented.'
  }],
  clients: []
};
function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2)); return structuredClone(seed); }
}
let state = load();
function save() { fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2)); }
const app = express();
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, '..', 'web')));
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });
const sockets = new Map();

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function admin(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!safeEqual(token, ADMIN_TOKEN)) return res.status(401).json({ error: 'Unauthorized' });
  next();
}
function publicState() {
  return {
    globalEnabled: state.globalEnabled,
    updatedAt: state.updatedAt,
    mods: state.mods,
    clients: state.clients.map(c => ({
      clientId: c.clientId, username: c.username, online: c.online,
      lastSeen: c.lastSeen, minecraft: c.minecraft, adapterReady: c.adapterReady,
      appliedGlobalEnabled: c.appliedGlobalEnabled
    }))
  };
}
function broadcast() {
  const payload = JSON.stringify({ type: 'state', state: publicState() });
  for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload);
}
function touch() { state.updatedAt = new Date().toISOString(); save(); broadcast(); }

app.get('/api/state', (_req, res) => res.json(publicState()));
app.post('/api/admin/global', admin, (req, res) => {
  if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be boolean' });
  state.globalEnabled = req.body.enabled;
  touch();
  res.json({ ok: true, state: publicState() });
});
app.post('/api/admin/mods/:id', admin, (req, res) => {
  const mod = state.mods.find(m => m.id === req.params.id);
  if (!mod) return res.status(404).json({ error: 'Unknown mod' });
  if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be boolean' });
  mod.desiredEnabled = req.body.enabled;
  touch();
  res.json({ ok: true, mod });
});
app.post('/api/client/register', (req, res) => {
  const { clientId, username, minecraft, adapterReady } = req.body || {};
  if (typeof clientId !== 'string' || clientId.length < 8 || clientId.length > 128)
    return res.status(400).json({ error: 'Invalid clientId' });
  let client = state.clients.find(c => c.clientId === clientId);
  if (!client) {
    client = { clientId, username: 'Unknown', online: false };
    state.clients.push(client);
  }
  client.username = typeof username === 'string' ? username.slice(0, 32) : 'Unknown';
  client.minecraft = typeof minecraft === 'string' ? minecraft.slice(0, 32) : 'Unknown';
  client.adapterReady = adapterReady === true;
  client.online = true;
  client.lastSeen = new Date().toISOString();
  client.appliedGlobalEnabled = null;
  save(); broadcast();
  res.json({ desired: desiredForClient(client) });
});
function desiredForClient(client) {
  return {
    globalEnabled: state.globalEnabled,
    mods: state.mods.map(m => ({ id: m.id, enabled: state.globalEnabled && m.desiredEnabled })),
    serverTime: new Date().toISOString()
  };
}
app.get('/api/client/:clientId/config', (req, res) => {
  const c = state.clients.find(x => x.clientId === req.params.clientId);
  if (!c) return res.status(404).json({ error: 'Client not registered' });
  c.online = true; c.lastSeen = new Date().toISOString(); save();
  res.json(desiredForClient(c));
});
app.post('/api/client/:clientId/report', (req, res) => {
  const c = state.clients.find(x => x.clientId === req.params.clientId);
  if (!c) return res.status(404).json({ error: 'Client not registered' });
  c.online = true; c.lastSeen = new Date().toISOString();
  c.adapterReady = req.body?.adapterReady === true;
  c.appliedGlobalEnabled = typeof req.body?.appliedGlobalEnabled === 'boolean'
    ? req.body.appliedGlobalEnabled : null;
  c.lastResult = String(req.body?.result || 'status_report').slice(0, 120);
  save(); broadcast(); res.json({ ok: true });
});
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws') return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});
wss.on('connection', ws => {
  ws.send(JSON.stringify({ type: 'state', state: publicState() }));
});
setInterval(() => {
  const cutoff = Date.now() - 45000;
  let changed = false;
  for (const c of state.clients) {
    const online = c.lastSeen && Date.parse(c.lastSeen) > cutoff;
    if (c.online !== !!online) { c.online = !!online; changed = true; }
  }
  if (changed) { save(); broadcast(); }
}, 10000).unref();
server.listen(PORT, '0.0.0.0', () => console.log(`Aptab Mod Control listening on ${PORT}`));
