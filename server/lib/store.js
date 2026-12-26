'use strict';
const fs = require('fs');
const path = require('path');

const MAX_LOGS = 500;
const RENAMED = { stablefps: 'aptabgamer' };

/** The mod keeps its real Fabric ID (`stablefps`); `aptabgamer` is the dashboard identity. */
function defaultMod() {
  return {
    id: 'aptabgamer',
    name: 'Aptabgamer',
    fabricModId: 'stablefps',
    version: '26.2-22',
    minecraft: '26.2',
    environment: 'client',
    desiredEnabled: true,
    adapter: 'aptabgamer-modules',
    builtIn: true,
    note: 'OFF disables the active modules live. Always-on patches stay until the JAR is removed and Minecraft is restarted.'
  };
}

function freshState() {
  return {
    schema: 2,
    globalEnabled: true,
    updatedAt: new Date().toISOString(),
    revision: 1,
    mods: [defaultMod()],
    clients: [],
    logs: []
  };
}

/** Upgrades the version 1 data.json (mod ID `stablefps`) without losing the switches. */
function migrate(data) {
  if (data.schema === 2) return data;
  const state = freshState();
  state.globalEnabled = data.globalEnabled !== false;
  for (const old of Array.isArray(data.mods) ? data.mods : []) {
    if (RENAMED[old.id]) state.mods[0].desiredEnabled = old.desiredEnabled !== false;
    else state.mods.push({ adapter: 'none', fabricModId: old.id, ...old });
  }
  // Version 1 clients have no secret, so they register again on next start.
  state.logs.push({ time: new Date().toISOString(), level: 'info', message: 'Migrated data to schema 2 (stablefps -> aptabgamer).' });
  return state;
}

function createStore(file) {
  let state;
  let timer = null;

  function write() {
    clearTimeout(timer);
    timer = null;
    const tmp = `${file}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  }

  let raw = null;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (raw === null) {
    state = freshState();
  } else {
    try {
      const data = JSON.parse(raw);
      if (data.schema !== 2) fs.writeFileSync(`${file}.v1-backup`, raw);
      state = migrate(data);
    } catch (error) {
      // Keep the unreadable file for recovery instead of overwriting it.
      const backup = `${file}.corrupt-${Date.now()}`;
      fs.writeFileSync(backup, raw);
      state = freshState();
      state.logs.push({ time: new Date().toISOString(), level: 'error', message: `data.json was unreadable and was saved as ${path.basename(backup)}.` });
    }
  }
  write();

  return {
    get state() { return state; },
    save() {
      if (!timer) {
        timer = setTimeout(() => {
          try { write(); } catch (error) { console.error('Could not save data:', error.message); }
        }, 250);
      }
    },
    flush: write,
    log(level, message) {
      state.logs.push({ time: new Date().toISOString(), level, message: String(message).slice(0, 300) });
      if (state.logs.length > MAX_LOGS) state.logs.splice(0, state.logs.length - MAX_LOGS);
      this.save();
    }
  };
}

module.exports = { createStore, migrate, RENAMED };
