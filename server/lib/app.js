'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const { createStore, RENAMED } = require('./store');
const { sha256, safeEqual, randomToken, createLimiter, createSessions } = require('./security');

const MOD_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const CLIENT_ID = /^[A-Za-z0-9-]{8,128}$/;
const MAX_CLIENTS = 500;

const text = (value, max, fallback = '') =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;

function createServer(options) {
  const {
    adminToken, clientKey = '', dataFile, trustProxy = false,
    offlineAfterMs = 45000, sweepMs = 5000, webDir = path.join(__dirname, '..', '..', 'web')
  } = options;
  if (!adminToken || adminToken.length < 32) throw new Error('adminToken must be at least 32 characters');

  const store = createStore(dataFile);
  const sessions = createSessions(12 * 60 * 60 * 1000);
  const authLimit = createLimiter(10, 15 * 60 * 1000);
  const registerLimit = createLimiter(60, 60 * 1000);
  const startedAt = Date.now();
  const state = () => store.state;

  // Presence does not survive a restart.
  for (const client of state().clients) client.online = false;

  // ---------- views ----------
  const effective = mod => state().globalEnabled && mod.desiredEnabled;
  const findMod = id => state().mods.find(m => m.id === (Object.hasOwn(RENAMED, id) ? RENAMED[id] : id));

  function modStatus(mod) {
    const online = state().clients.filter(c => c.online);
    const counts = { online: online.length, applied: 0, pending: 0, notInstalled: 0, unsupported: 0, failed: 0, restartRequired: 0 };
    for (const client of online) {
      const report = client.mods?.[mod.id];
      if (!report || report.revision !== state().revision) counts.pending++;
      else if (!report.present) counts.notInstalled++;
      else if (!report.adapterReady) counts.unsupported++;
      else if (report.applied === effective(mod)) counts.applied++;
      else counts.failed++;
      if (report?.present && report.restartRequired) counts.restartRequired++;
    }
    let status = 'partial';
    if (mod.adapter === 'none') status = 'no_adapter';
    else if (!counts.online) status = 'no_players';
    else if (counts.applied === counts.online) {
      // Never present a partial disable as a complete one.
      status = !effective(mod) && counts.restartRequired ? 'partially_disabled' : 'applied';
    }
    else if (counts.failed) status = 'failed';
    else if (counts.pending) status = 'pending';
    else if (counts.notInstalled === counts.online) status = 'not_installed';
    else if (counts.unsupported === counts.online) status = 'unsupported';
    return { ...mod, effectiveEnabled: effective(mod), status, counts };
  }

  function summary() {
    return {
      globalEnabled: state().globalEnabled,
      updatedAt: state().updatedAt,
      revision: state().revision,
      connectedPlayers: state().clients.filter(c => c.online).length,
      mods: state().mods.map(modStatus)
    };
  }

  function fullState() {
    return {
      ...summary(),
      clients: state().clients.map(({ secretHash, ...client }) => client)
    };
  }

  function desired() {
    return {
      globalEnabled: state().globalEnabled,
      revision: state().revision,
      mods: state().mods.map(m => ({ id: m.id, fabricModId: m.fabricModId, enabled: effective(m) })),
      serverTime: new Date().toISOString()
    };
  }

  // ---------- app ----------
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(webDir));

  const bearer = req => (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const isAdminToken = token => !!token && (sessions.valid(token) || safeEqual(token, adminToken));

  function admin(req, res, next) {
    const token = bearer(req);
    // A valid credential is never locked out by someone else's failures.
    if (isAdminToken(token)) return next();
    if (authLimit.blocked(req.ip)) return res.status(429).json({ error: 'Too many failed attempts. Try again later.' });
    if (token) authLimit.hit(req.ip);
    res.status(401).json({ error: 'Unauthorized' });
  }

  function client(req, res, next) {
    const found = state().clients.find(c => c.clientId === req.params.clientId);
    if (!found) return res.status(404).json({ error: 'Client not registered' });
    if (!safeEqual(sha256(bearer(req)).toString('hex'), found.secretHash)) {
      return res.status(401).json({ error: 'Invalid client secret' });
    }
    req.client = found;
    next();
  }

  // ---------- real-time ----------
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  function send(ws, message) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  function viewFor(ws) {
    if (ws.role === 'client') return { type: 'config', desired: desired() };
    return { type: 'state', state: ws.role === 'admin' ? fullState() : summary() };
  }
  function broadcastState() {
    for (const ws of wss.clients) if (ws.role !== 'client') send(ws, viewFor(ws));
  }
  function changed(message) {
    state().revision++;
    state().updatedAt = new Date().toISOString();
    store.log('info', message);
    store.flush();
    for (const ws of wss.clients) send(ws, viewFor(ws));
  }
  function markSeen(found) {
    const wasOnline = found.online;
    found.online = true;
    found.lastSeen = new Date().toISOString();
    if (!wasOnline) store.log('info', `${found.username} connected.`);
    store.save();
    return !wasOnline;
  }
  function markOffline(found, reason) {
    if (!found.online) return;
    found.online = false;
    store.log('info', `${found.username} disconnected (${reason}).`);
    broadcastState();
  }

  server.on('upgrade', (req, socket, head) => {
    if ((req.url || '').split('?')[0] !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });
  wss.on('connection', (ws, req) => {
    ws.role = 'public';
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', error => store.log('warn', `WebSocket error: ${error.message}`));
    ws.on('message', data => {
      let message;
      try { message = JSON.parse(data); } catch { return ws.close(1003, 'Invalid JSON'); }
      if (message?.type !== 'auth' || ws.role !== 'public') return;
      if (message.role === 'admin' && isAdminToken(message.token)) {
        ws.role = 'admin';
        ws.token = message.token;
      } else if (message.role === 'client') {
        const found = state().clients.find(c => c.clientId === message.clientId);
        if (!found || !safeEqual(sha256(message.secret).toString('hex'), found.secretHash)) return ws.close(1008, 'Unauthorized');
        ws.role = 'client';
        ws.clientId = found.clientId;
        if (markSeen(found)) broadcastState();
      } else {
        return ws.close(1008, 'Unauthorized');
      }
      send(ws, viewFor(ws));
    });
    ws.on('close', () => {
      if (ws.role !== 'client') return;
      const another = [...wss.clients].some(o => o !== ws && o.clientId === ws.clientId && o.readyState === WebSocket.OPEN);
      const found = state().clients.find(c => c.clientId === ws.clientId);
      if (found && !another) markOffline(found, 'connection closed');
    });
    send(ws, viewFor(ws));
  });

  // ---------- routes ----------
  app.get('/api/health', (_req, res) => res.json({
    ok: true, uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    webSockets: wss.clients.size, node: process.version
  }));

  // Player names are only included for admins.
  app.get('/api/state', (req, res) => res.json(isAdminToken(bearer(req)) ? fullState() : summary()));

  app.post('/api/admin/login', (req, res) => {
    if (authLimit.blocked(req.ip)) return res.status(429).json({ error: 'Too many failed attempts. Try again later.' });
    if (!safeEqual(req.body?.token, adminToken)) {
      authLimit.hit(req.ip);
      store.log('warn', `Failed admin login from ${req.ip}.`);
      return res.status(401).json({ error: 'Unauthorized' });
    }
    store.log('info', 'Admin signed in.');
    res.json(sessions.create());
  });

  app.post('/api/admin/logout', admin, (req, res) => {
    const token = bearer(req);
    sessions.remove(token);
    for (const ws of wss.clients) if (ws.token === token) ws.close(1008, 'Signed out');
    res.json({ ok: true });
  });

  app.post('/api/admin/global', admin, (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be boolean' });
    state().globalEnabled = req.body.enabled;
    changed(`Global switch turned ${req.body.enabled ? 'ON' : 'OFF'}.`);
    res.json({ ok: true, state: fullState() });
  });

  app.post('/api/admin/mods', admin, (req, res) => {
    const { id, name } = req.body || {};
    if (typeof id !== 'string' || !MOD_ID.test(id)) return res.status(400).json({ error: 'id must be 2-64 characters: a-z, 0-9, _ or -' });
    if (!text(name, 64)) return res.status(400).json({ error: 'name is required' });
    if (findMod(id) || state().mods.some(m => m.fabricModId === id)) return res.status(409).json({ error: 'That mod is already registered' });
    const mod = {
      id,
      name: text(name, 64),
      fabricModId: id,
      version: text(req.body.version, 32, 'unknown'),
      minecraft: text(req.body.minecraft, 32, '26.2'),
      environment: 'client',
      desiredEnabled: true,
      adapter: 'none',
      builtIn: false,
      note: 'No adapter: the switch is stored but not enforced in Minecraft.'
    };
    state().mods.push(mod);
    changed(`Registered mod ${mod.name} (${mod.id}).`);
    res.status(201).json({ ok: true, mod: modStatus(mod) });
  });

  app.post('/api/admin/mods/:id', admin, (req, res) => {
    const mod = findMod(req.params.id);
    if (!mod) return res.status(404).json({ error: 'Unknown mod' });
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be boolean' });
    mod.desiredEnabled = req.body.enabled;
    changed(`${mod.name} switched ${req.body.enabled ? 'ON' : 'OFF'}.`);
    res.json({ ok: true, mod: modStatus(mod) });
  });

  app.delete('/api/admin/mods/:id', admin, (req, res) => {
    const mod = findMod(req.params.id);
    if (!mod) return res.status(404).json({ error: 'Unknown mod' });
    if (mod.builtIn) return res.status(400).json({ error: 'Built-in mods cannot be removed' });
    state().mods.splice(state().mods.indexOf(mod), 1);
    for (const c of state().clients) delete c.mods?.[mod.id];
    changed(`Removed mod ${mod.name}.`);
    res.json({ ok: true });
  });

  app.delete('/api/admin/clients/:clientId', admin, (req, res) => {
    const index = state().clients.findIndex(c => c.clientId === req.params.clientId);
    if (index < 0) return res.status(404).json({ error: 'Unknown client' });
    const [removed] = state().clients.splice(index, 1);
    for (const ws of wss.clients) if (ws.clientId === removed.clientId) ws.close(1008, 'Removed');
    store.log('info', `Removed player record ${removed.username}.`);
    broadcastState();
    res.json({ ok: true });
  });

  app.get('/api/admin/logs', admin, (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
    res.json({ logs: state().logs.slice(-limit).reverse() });
  });

  app.post('/api/client/register', (req, res) => {
    if (clientKey && !safeEqual(req.headers['x-client-key'], clientKey)) return res.status(403).json({ error: 'Invalid client key' });
    if (registerLimit.blocked(req.ip)) return res.status(429).json({ error: 'Too many registrations' });
    registerLimit.hit(req.ip);
    const { clientId, username, minecraft, adapterReady } = req.body || {};
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return res.status(400).json({ error: 'Invalid clientId' });

    let found = state().clients.find(c => c.clientId === clientId);
    let secret = bearer(req);
    if (found) {
      // Knowing an ID is not enough to take over an existing player record.
      if (!safeEqual(sha256(secret).toString('hex'), found.secretHash)) return res.status(401).json({ error: 'Invalid client secret' });
    } else {
      if (state().clients.length >= MAX_CLIENTS) {
        const stale = state().clients.filter(c => !c.online).sort((a, b) => String(a.lastSeen).localeCompare(String(b.lastSeen)))[0];
        if (!stale) return res.status(503).json({ error: 'Server is full' });
        state().clients.splice(state().clients.indexOf(stale), 1);
      }
      secret = randomToken();
      found = { clientId, secretHash: sha256(secret).toString('hex'), firstSeen: new Date().toISOString(), online: false, mods: {} };
      state().clients.push(found);
    }
    found.username = text(username, 32, 'Unknown');
    found.minecraft = text(minecraft, 32, 'Unknown');
    found.adapterReady = adapterReady === true;
    found.appliedGlobalEnabled = null;
    found.mods = {};
    markSeen(found);
    broadcastState();
    res.json({ secret, desired: desired() });
  });

  app.get('/api/client/:clientId/config', client, (req, res) => {
    if (markSeen(req.client)) broadcastState();
    res.json(desired());
  });

  app.post('/api/client/:clientId/report', client, (req, res) => {
    const c = req.client;
    const body = req.body || {};
    const before = JSON.stringify([c.online, c.adapterReady, c.appliedGlobalEnabled, c.mods]);
    markSeen(c);
    c.adapterReady = body.adapterReady === true;
    c.appliedGlobalEnabled = c.adapterReady && typeof body.appliedGlobalEnabled === 'boolean' ? body.appliedGlobalEnabled : null;
    c.lastResult = text(body.result, 120, 'status_report');
    for (const report of Array.isArray(body.mods) ? body.mods.slice(0, 100) : []) {
      const mod = findMod(String(report?.id));
      if (!mod) continue;
      const ready = report.present === true && report.adapterReady === true && mod.adapter !== 'none';
      const next = {
        present: report.present === true,
        adapterReady: ready,
        applied: ready && typeof report.applied === 'boolean' ? report.applied : null,
        restartRequired: report.restartRequired === true,
        revision: Number.isInteger(report.revision) ? report.revision : 0,
        detail: text(report.detail, 200)
      };
      if (report.error === true && c.mods[mod.id]?.detail !== next.detail) {
        store.log('error', `${c.username}: ${mod.name}: ${next.detail}`);
      }
      c.mods[mod.id] = next;
    }
    if (before !== JSON.stringify([c.online, c.adapterReady, c.appliedGlobalEnabled, c.mods])) broadcastState();
    res.json({ ok: true });
  });

  app.post('/api/client/:clientId/disconnect', client, (req, res) => {
    markOffline(req.client, 'client closed');
    res.json({ ok: true });
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((error, _req, res, _next) => {
    const status = error.status || 500;
    if (status >= 500) store.log('error', error.message);
    res.status(status).json({ error: status >= 500 ? 'Server error' : 'Invalid request' });
  });

  // ---------- timers ----------
  const sweep = setInterval(() => {
    const cutoff = Date.now() - offlineAfterMs;
    for (const c of state().clients) {
      if (c.online && !(Date.parse(c.lastSeen) > cutoff)) markOffline(c, 'timed out');
    }
  }, sweepMs);
  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive || (ws.role === 'admin' && !isAdminToken(ws.token))) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 25000);
  sweep.unref();
  ping.unref();

  function close() {
    clearInterval(sweep);
    clearInterval(ping);
    for (const ws of wss.clients) { ws.removeAllListeners('close'); ws.terminate(); }
    store.flush();
    return new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  return { app, server, store, close };
}

module.exports = { createServer };
