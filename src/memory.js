import fs from 'fs';
import path from 'path';
import { ROOT_DIR, getConfig } from './config.js';

const DATA_DIR = path.join(ROOT_DIR, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const PHOTO_PATH = path.join(DATA_DIR, 'maya-photo.json');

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
      sessionMessageCount: 0,
      cooldownUntil: null,
      needsFollowUp: false,
      recentDelays: [],
      randomModeRemaining: 0,
      photoSent: false,
      lastSeen: new Date().toISOString(),
    };
  } else {
    if (pushName && pushName !== phone) {
      store.contacts[jid].name = pushName;
    }
    if (store.contacts[jid].sessionMessageCount === undefined) {
      store.contacts[jid].sessionMessageCount = 0;
    }
    if (!Array.isArray(store.contacts[jid].recentDelays)) {
      store.contacts[jid].recentDelays = [];
    }
    if (store.contacts[jid].randomModeRemaining === undefined) {
      store.contacts[jid].randomModeRemaining = 0;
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

export function setContactRuntime(jid, patch) {
  if (!store.contacts[jid]) return null;
  Object.assign(store.contacts[jid], patch);
  save();
  return store.contacts[jid];
}

export function getFollowUpDueContacts() {
  const now = Date.now();
  return Object.values(store.contacts).filter(
    (c) =>
      c.needsFollowUp &&
      c.cooldownUntil &&
      now >= new Date(c.cooldownUntil).getTime() &&
      !c.blocked
  );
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
    store.contacts[jid].sessionMessageCount = (store.contacts[jid].sessionMessageCount || 0) + 1;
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

export function saveMayaPhoto(dataUrl, fileName = 'maya.jpg') {
  const match = String(dataUrl || '').match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
  if (!match) {
    throw new Error('فرمت عکس نامعتبر است. فقط JPG، PNG یا WEBP مجاز است.');
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const payload = {
    mimeType: match[1].toLowerCase(),
    base64: match[2],
    fileName,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(PHOTO_PATH, JSON.stringify(payload), 'utf8');
  return { mimeType: payload.mimeType, fileName: payload.fileName, updatedAt: payload.updatedAt };
}

export function getMayaPhoto() {
  if (!fs.existsSync(PHOTO_PATH)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(PHOTO_PATH, 'utf8'));
    if (!parsed?.base64 || !parsed?.mimeType) return null;
    return {
      mimeType: parsed.mimeType,
      buffer: Buffer.from(parsed.base64, 'base64'),
      fileName: parsed.fileName || 'maya.jpg',
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

export function deleteMayaPhoto() {
  if (fs.existsSync(PHOTO_PATH)) {
    fs.unlinkSync(PHOTO_PATH);
  }
}
