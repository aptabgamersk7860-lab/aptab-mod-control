'use strict';
const $ = id => document.getElementById(id);
let token = readToken();
let socket = null;
let retryTimer = null;

function readToken() {
  try { return sessionStorage.getItem('amc-session') || ''; } catch { return ''; }
}
function storeToken(value) {
  token = value;
  try { value ? sessionStorage.setItem('amc-session', value) : sessionStorage.removeItem('amc-session'); } catch { /* memory only */ }
}

/** Builds elements with textContent, so server data is never parsed as HTML. */
function el(tagName, props = {}, ...children) {
  const node = Object.assign(document.createElement(tagName), props);
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}

async function api(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && token && url !== '/api/admin/login') signedOut('Your session ended. Sign in again.');
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $('toast').hidden = true; }, 4000);
}

async function act(method, url, body) {
  try {
    await api(method, url, body);
  } catch (error) {
    toast(error.message);
  }
  await refresh();
}

const STATUS = {
  applied: ['Applied', 'ok'],
  partially_disabled: ['Modules off, mod still loaded', 'warn'],
  pending: ['Waiting for report', 'warn'],
  failed: ['Not applied', 'bad'],
  partial: ['Partly applied', 'warn'],
  no_players: ['No players online', ''],
  not_installed: ['Not installed', 'warn'],
  unsupported: ['Adapter unavailable', 'bad'],
  no_adapter: ['No adapter', 'warn']
};

const tag = (label, kind = '') => el('span', { className: `tag ${kind}`, textContent: label });

function toggle(checked, label, onChange) {
  const input = el('input', { type: 'checkbox', checked, disabled: !token });
  input.setAttribute('aria-label', label);
  input.onchange = () => { input.disabled = true; onChange(input.checked); };
  return el('label', { className: 'switch' }, input, el('span'));
}

function modRow(mod) {
  const [label, kind] = STATUS[mod.status] || [mod.status, ''];
  const c = mod.counts;
  const details = el('div', { className: 'grow' },
    el('b', { textContent: mod.name }),
    el('small', { textContent: `${mod.id} · Fabric ID ${mod.fabricModId} · ${mod.version} · MC ${mod.minecraft}` }),
    el('small', { textContent: mod.note || '' }),
    el('div', { className: 'tags' },
      tag(label, kind),
      mod.desiredEnabled && !mod.effectiveEnabled ? tag('Off by global switch', 'warn') : null,
      c.restartRequired ? tag(`Full disable: remove JAR and restart (${c.restartRequired})`, 'bad') : null,
      c.online && mod.adapter !== 'none' ? tag(`${c.applied}/${c.online} applied`) : null
    )
  );
  const controls = el('div', { className: 'controls' },
    toggle(mod.desiredEnabled, `${mod.name} switch`, on => act('POST', `/api/admin/mods/${encodeURIComponent(mod.id)}`, { enabled: on })));
  if (token && !mod.builtIn) {
    const remove = el('button', { className: 'ghost', textContent: 'Remove' });
    remove.onclick = () => confirm(`Remove ${mod.name}?`) && act('DELETE', `/api/admin/mods/${encodeURIComponent(mod.id)}`);
    controls.append(remove);
  }
  return el('div', { className: 'item' }, details, controls);
}

function clientRow(client) {
  const reports = Object.entries(client.mods || {}).map(([id, r]) =>
    el('small', { textContent: `${id}: ${r.detail || (r.present ? 'installed' : 'not installed')}` }));
  const remove = el('button', { className: 'ghost', textContent: 'Forget' });
  remove.onclick = () => act('DELETE', `/api/admin/clients/${encodeURIComponent(client.clientId)}`);
  return el('div', { className: 'item' },
    el('div', { className: 'grow' },
      el('b', { textContent: client.username }),
      el('small', { textContent: `Minecraft ${client.minecraft} · last seen ${new Date(client.lastSeen).toLocaleString()}` }),
      ...reports),
    el('div', { className: 'controls' }, tag(client.online ? 'ONLINE' : 'OFFLINE', client.online ? 'ok' : ''), remove));
}

function render(state) {
  $('globalText').textContent = state.globalEnabled ? 'GLOBAL ON' : 'GLOBAL OFF';
  $('globalText').className = state.globalEnabled ? 'on' : 'off';
  $('globalSwitch').checked = state.globalEnabled;
  $('globalSwitch').disabled = !token;
  $('updated').textContent = `Last change: ${new Date(state.updatedAt).toLocaleString()}`;
  $('players').textContent = state.connectedPlayers;
  $('modsCount').textContent = state.mods.length;
  const enforced = state.mods.filter(m => m.adapter !== 'none');
  $('synced').textContent = `${enforced.filter(m => ['applied', 'partially_disabled'].includes(m.status)).length}/${enforced.length}`;
  $('modList').replaceChildren(...state.mods.map(modRow));
  if (state.clients) {
    const sorted = [...state.clients].sort((a, b) => b.online - a.online);
    $('clientList').replaceChildren(...(sorted.length ? sorted.map(clientRow) : [el('p', { className: 'muted', textContent: 'No clients have connected yet.' })]));
  } else {
    $('clientList').textContent = 'Sign in to see players.';
  }
  $('login').hidden = !!token;
  $('logout').hidden = !token;
  $('addPanel').hidden = !token;
}

async function loadLogs() {
  if (!token) { $('logList').textContent = 'Sign in to see logs.'; return; }
  try {
    const { logs } = await api('GET', '/api/admin/logs?limit=200');
    const rows = logs.filter(l => !$('errorsOnly').checked || l.level !== 'info');
    $('logList').replaceChildren(...(rows.length ? rows.map(l => el('div', { className: `log ${l.level}` },
      el('time', { textContent: new Date(l.time).toLocaleString() }),
      el('b', { textContent: l.level.toUpperCase() }),
      el('span', { textContent: l.message }))) : [el('p', { className: 'muted', textContent: 'Nothing to show.' })]));
  } catch (error) {
    $('logList').textContent = error.message;
  }
}

async function refresh() {
  try {
    render(await api('GET', '/api/state'));
    const health = await api('GET', '/api/health');
    $('health').textContent = 'Online';
    const minutes = Math.floor(health.uptimeSeconds / 60);
    $('uptime').textContent = `Up ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
    if (!socket || socket.readyState !== WebSocket.OPEN) $('connection').textContent = 'Server connected';
  } catch {
    $('health').textContent = 'Offline';
    $('uptime').textContent = '';
    $('connection').textContent = 'Server unavailable';
    $('globalSwitch').disabled = true;
  }
  if ($('view-logs').classList.contains('active')) await loadLogs();
}

function connect() {
  clearTimeout(retryTimer);
  if (socket) { socket.onclose = null; socket.close(); }
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.onopen = () => {
    $('connection').textContent = 'Live';
    if (token) socket.send(JSON.stringify({ type: 'auth', role: 'admin', token }));
  };
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    // Ignore the anonymous snapshot while signed in, so the player list does not flicker.
    if (message.type !== 'state' || (token && !message.state.clients)) return;
    render(message.state);
    if ($('view-logs').classList.contains('active')) loadLogs();
  };
  socket.onclose = event => {
    // 1008: the server rejected the session (expired or restarted).
    if (event.code === 1008 && token) return signedOut('Your session ended. Sign in again.');
    $('connection').textContent = 'Reconnecting…';
    retryTimer = setTimeout(connect, 3000);
  };
}

function signedOut(message = '') {
  storeToken('');
  $('authMsg').textContent = message;
  $('logList').textContent = 'Sign in to see logs.';
  connect();
  refresh();
}

$('loginForm').onsubmit = async event => {
  event.preventDefault();
  try {
    const session = await api('POST', '/api/admin/login', { token: $('token').value.trim() });
    storeToken(session.token);
    $('token').value = '';
    $('authMsg').textContent = '';
    connect();
    refresh();
  } catch (error) {
    $('authMsg').textContent = error.message === 'Unauthorized' ? 'Wrong admin token.' : error.message;
  }
};

$('logout').onclick = async () => {
  try { await api('POST', '/api/admin/logout'); } catch { /* already signed out */ }
  signedOut();
};

$('globalSwitch').onchange = () => {
  const enabled = $('globalSwitch').checked;
  $('globalSwitch').disabled = true;
  act('POST', '/api/admin/global', { enabled });
};

$('addForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  try {
    await api('POST', '/api/admin/mods', Object.fromEntries(new FormData(form)));
    form.reset();
  } catch (error) {
    toast(error.message);
  }
  refresh();
};

for (const button of $('tabs').querySelectorAll('button')) {
  button.onclick = () => {
    for (const b of $('tabs').querySelectorAll('button')) b.classList.toggle('active', b === button);
    for (const v of document.querySelectorAll('.view')) v.classList.toggle('active', v.id === `view-${button.dataset.tab}`);
    if (button.dataset.tab === 'logs') loadLogs();
  };
}
$('errorsOnly').onchange = loadLogs;

refresh();
connect();
// WebSocket pushes changes; this covers health, uptime and dropped sockets.
setInterval(() => { if (!document.hidden) refresh(); }, 15000);
