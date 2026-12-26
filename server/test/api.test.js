'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');
const { createServer } = require('../lib/app');

const TOKEN = 'a'.repeat(40);
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'amc-')), 'data.json');

async function start(extra = {}) {
  const control = createServer({ adminToken: TOKEN, dataFile: tmp(), ...extra });
  await new Promise(r => control.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${control.server.address().port}`;
  const call = async (method, url, { token, body, headers = {}, raw } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: raw ?? (body && JSON.stringify(body))
    });
    const textBody = await res.text();
    let json = null;
    try { json = JSON.parse(textBody); } catch { /* static file */ }
    return { status: res.status, body: json, text: textBody };
  };
  return { control, base, call };
}

function socket(base, auth) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  const queue = [];
  const waiting = [];
  ws.on('message', d => {
    const message = JSON.parse(d);
    const i = waiting.findIndex(w => w.match(message));
    if (i >= 0) waiting.splice(i, 1)[0].resolve(message);
    else queue.push(message);
  });
  ws.on('open', () => auth && ws.send(JSON.stringify({ type: 'auth', ...auth })));
  const next = match => new Promise((resolve, reject) => {
    const i = queue.findIndex(match);
    if (i >= 0) return resolve(queue.splice(i, 1)[0]);
    const timer = setTimeout(() => reject(new Error('WebSocket timeout')), 3000);
    waiting.push({ match, resolve: m => { clearTimeout(timer); resolve(m); } });
  });
  return { ws, next };
}

const register = (call, clientId = 'client-0001', extra = {}) =>
  call('POST', '/api/client/register', { body: { clientId, username: 'Arthur', minecraft: '26.2', adapterReady: true }, ...extra });

test('serves the dashboard and health check', async t => {
  const { control, call } = await start();
  t.after(() => control.close());
  for (const url of ['/', '/app.js', '/style.css']) assert.strictEqual((await call('GET', url)).status, 200, url);
  assert.strictEqual((await call('GET', '/api/health')).body.ok, true);
  assert.strictEqual((await call('GET', '/api/nope')).status, 404);
});

test('admin endpoints need a credential; login issues a session; logout revokes it', async t => {
  const { control, call } = await start();
  t.after(() => control.close());
  assert.strictEqual((await call('POST', '/api/admin/global', { body: { enabled: false } })).status, 401);
  assert.strictEqual((await call('POST', '/api/admin/login', { body: { token: 'wrong' } })).status, 401);
  const login = await call('POST', '/api/admin/login', { body: { token: TOKEN } });
  const session = login.body.token;
  assert.strictEqual((await call('GET', '/api/admin/logs', { token: session })).status, 200);
  assert.strictEqual((await call('POST', '/api/admin/logout', { token: session })).status, 200);
  assert.strictEqual((await call('GET', '/api/admin/logs', { token: session })).status, 401);
});

test('failed logins are rate limited without locking out a valid token', async t => {
  const { control, call } = await start();
  t.after(() => control.close());
  for (let i = 0; i < 10; i++) await call('POST', '/api/admin/login', { body: { token: 'x' } });
  assert.strictEqual((await call('POST', '/api/admin/login', { body: { token: 'x' } })).status, 429);
  assert.strictEqual((await call('GET', '/api/admin/logs', { token: TOKEN })).status, 200);
});

test('registry: aptabgamer, legacy stablefps alias, add, toggle, delete', async t => {
  const { control, call } = await start();
  t.after(() => control.close());
  const first = (await call('GET', '/api/state')).body.mods[0];
  assert.deepStrictEqual([first.id, first.name, first.fabricModId], ['aptabgamer', 'Aptabgamer', 'stablefps']);
  assert.strictEqual((await call('POST', '/api/admin/mods/stablefps', { token: TOKEN, body: { enabled: false } })).body.mod.id, 'aptabgamer');
  const add = body => call('POST', '/api/admin/mods', { token: TOKEN, body });
  assert.strictEqual((await add({ id: 'sodium', name: 'Sodium' })).body.mod.status, 'no_adapter');
  assert.strictEqual((await add({ id: 'sodium', name: 'Sodium' })).status, 409);
  assert.strictEqual((await add({ id: 'stablefps', name: 'dup' })).status, 409);
  assert.strictEqual((await add({ id: 'Bad Id', name: 'x' })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/mods/sodium', { token: TOKEN, body: { enabled: 'no' } })).status, 400);
  assert.strictEqual((await call('POST', '/api/admin/mods/nothing', { token: TOKEN, body: { enabled: true } })).status, 404);
  assert.strictEqual((await call('POST', '/api/admin/mods/__proto__', { token: TOKEN, body: { enabled: true } })).status, 404);
  assert.strictEqual((await call('DELETE', '/api/admin/mods/aptabgamer', { token: TOKEN })).status, 400);
  assert.strictEqual((await call('DELETE', '/api/admin/mods/sodium', { token: TOKEN })).status, 200);
  assert.strictEqual((await call('POST', '/api/admin/global', { token: TOKEN, raw: '{bad' })).status, 400);
});

test('players: register, secret protection, status only "applied" after a matching report', async t => {
  const { control, call } = await start();
  t.after(() => control.close());
  const reg = await register(call);
  const secret = reg.body.secret;
  assert.strictEqual(secret.length, 64);
  assert.strictEqual((await register(call)).status, 401, 'cannot take over an ID without its secret');
  assert.strictEqual((await register(call, 'client-0001', { token: secret })).status, 200);
  assert.strictEqual((await call('GET', '/api/client/client-0001/config')).status, 401);
  assert.strictEqual((await call('GET', '/api/client/unknown-1/config', { token: secret })).status, 404);

  const anonymous = (await call('GET', '/api/state')).body;
  assert.strictEqual(anonymous.connectedPlayers, 1);
  assert.strictEqual(anonymous.clients, undefined);
  const full = (await call('GET', '/api/state', { token: TOKEN })).body;
  assert.strictEqual(full.clients[0].username, 'Arthur');
  assert.strictEqual(full.clients[0].secretHash, undefined);

  await call('POST', '/api/admin/mods/aptabgamer', { token: TOKEN, body: { enabled: false } });
  const status = async () => (await call('GET', '/api/state')).body.mods[0].status;
  assert.strictEqual(await status(), 'pending');
  const desired = (await call('GET', '/api/client/client-0001/config', { token: secret })).body;
  assert.deepStrictEqual(desired.mods[0], { id: 'aptabgamer', fabricModId: 'stablefps', enabled: false });
  const report = mods => call('POST', '/api/client/client-0001/report', { token: secret, body: { adapterReady: true, mods } });
  await report([{ id: 'aptabgamer', present: true, adapterReady: false, applied: false, revision: desired.revision }]);
  assert.strictEqual(await status(), 'unsupported');
  await report([{ id: 'aptabgamer', present: true, adapterReady: true, applied: true, revision: desired.revision }]);
  assert.strictEqual(await status(), 'failed');
  await report([{ id: 'aptabgamer', present: true, adapterReady: true, applied: false, restartRequired: true, revision: desired.revision }]);
  const mod = (await call('GET', '/api/state')).body.mods[0];
  assert.strictEqual(mod.status, 'partially_disabled');
  assert.strictEqual(mod.counts.restartRequired, 1);

  await call('POST', '/api/client/client-0001/disconnect', { token: secret });
  assert.strictEqual((await call('GET', '/api/state')).body.connectedPlayers, 0);
});

test('client key protects registration', async t => {
  const { control, call } = await start({ clientKey: 'k'.repeat(20) });
  t.after(() => control.close());
  assert.strictEqual((await register(call)).status, 403);
  assert.strictEqual((await register(call, 'client-0001', { headers: { 'X-Client-Key': 'k'.repeat(20) } })).status, 200);
});

test('silent players time out', async t => {
  const { control, call } = await start({ offlineAfterMs: 100, sweepMs: 30 });
  t.after(() => control.close());
  await register(call);
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual((await call('GET', '/api/state')).body.connectedPlayers, 0);
});

test('WebSocket pushes config to players and state to admins', async t => {
  const { control, base, call } = await start();
  const sockets = [];
  t.after(async () => { sockets.forEach(s => s.ws.terminate()); await control.close(); });
  const { secret } = (await register(call)).body;
  const anon = socket(base);
  const adminSocket = socket(base, { role: 'admin', token: TOKEN });
  const player = socket(base, { role: 'client', clientId: 'client-0001', secret });
  sockets.push(anon, adminSocket, player);
  assert.strictEqual((await anon.next(m => m.type === 'state')).state.clients, undefined);
  await adminSocket.next(m => m.state?.clients);
  await player.next(m => m.type === 'config');
  await call('POST', '/api/admin/global', { token: TOKEN, body: { enabled: false } });
  const pushed = await player.next(m => m.desired?.globalEnabled === false);
  assert.strictEqual(pushed.desired.mods[0].enabled, false);
  await adminSocket.next(m => m.state?.globalEnabled === false);
  player.ws.close();
  await adminSocket.next(m => m.state?.connectedPlayers === 0);
  const bad = socket(base, { role: 'admin', token: 'nope' });
  sockets.push(bad);
  assert.strictEqual(await new Promise(r => bad.ws.on('close', r)), 1008);
});

test('migrates version 1 data and keeps a corrupt file', async t => {
  const file = tmp();
  fs.writeFileSync(file, JSON.stringify({ globalEnabled: false, mods: [{ id: 'stablefps', desiredEnabled: false }], clients: [] }));
  const a = await start({ dataFile: file });
  const migrated = (await a.call('GET', '/api/state')).body;
  assert.strictEqual(migrated.globalEnabled, false);
  assert.deepStrictEqual(migrated.mods.map(m => [m.id, m.desiredEnabled]), [['aptabgamer', false]]);
  assert.ok(fs.existsSync(`${file}.v1-backup`));
  await a.control.close();

  fs.writeFileSync(file, '{broken');
  const b = await start({ dataFile: file });
  t.after(() => b.control.close());
  assert.ok(fs.readdirSync(path.dirname(file)).some(f => f.includes('.corrupt-')));
});
