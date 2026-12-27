import fs from 'fs';
import path from 'path';
import { ROOT_DIR, getConfig } from './config.js';

const DATA_DIR = path.join(ROOT_DIR, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

let store = {
  contacts: {},
  history: {},
  logs: [],
  paused: false,
};

function ensureLoaded() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      store = {
        contacts: parsed.contacts || {},
        history: parsed.history || {},
        logs: parsed.logs || [],
        paused: Boolean(parsed.paused),
      };
    } catch {
      // Keep default store if file is corrupted
    }
  }
}

function save() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
}

ensureLoaded();

export function isBotPaused() {
  return store.paused;
}

export function setBotPaused(paused) {
  store.paused = Boolean(paused);
  save();
}

export function upsertContact(jid, pushName) {
  const cfg = getConfig();
  const phone = jid.split('@')[0];
  if (!store.contacts[jid]) {
    store.contacts[jid] = {
      jid,
      phone,
      name: pushName || phone,
      allowed: false,
      blocked: false,
      relationshipMode: cfg.defaultRelationshipMode,
      customPrompt: '',
      messageCount: 0,
      lastSeen: new Date().toISOString(),
    };
  } else {
    if (pushName && pushName !== phone) {
      store.contacts[jid].name = pushName;
    }
    store.contacts[jid].lastSeen = new Date().toISOString();
  }
  save();
  return store.contacts[jid];
}

export function getContact(jid) {
  return store.contacts[jid] || null;
}

export function getAllContacts() {
  return Object.values(store.contacts).sort(
    (a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime()
  );
}

export function updateContact(jid, patch) {
  if (!store.contacts[jid]) return null;
  const allowedFields = ['name', 'allowed', 'blocked', 'relationshipMode', 'customPrompt'];
  for (const field of allowedFields) {
    if (patch[field] !== undefined) {
      store.contacts[jid][field] = patch[field];
    }
  }
  save();
  return store.contacts[jid];
}

export function getHistory(jid) {
  return store.history[jid] || [];
}

export function appendMessage(jid, role, content) {
  const cfg = getConfig();
  if (!store.history[jid]) {
    store.history[jid] = [];
  }
  store.history[jid].push({
    role,
    content,
    timestamp: new Date().toISOString(),
  });

  if (role === 'user' && store.contacts[jid]) {
    store.contacts[jid].messageCount = (store.contacts[jid].messageCount || 0) + 1;
  }

  const maxMsgs = Math.max(4, cfg.maxHistoryMessages);
  if (store.history[jid].length > maxMsgs) {
    store.history[jid] = store.history[jid].slice(-maxMsgs);
  }
  save();
}

export function clearHistory(jid) {
  delete store.history[jid];
  save();
}

export function addLog(level, message, meta = {}) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message,
    ...meta,
  };
  store.logs.unshift(entry);
  if (store.logs.length > 100) {
    store.logs = store.logs.slice(0, 100);
  }
  save();
  return entry;
}

export function getLogs() {
  return store.logs;
}
