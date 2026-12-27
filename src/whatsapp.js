import fs from 'fs';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';

import { ROOT_DIR, getConfig } from './config.js';
import {
  upsertContact,
  getHistory,
  appendMessage,
  addLog,
  isBotPaused,
} from './memory.js';
import { buildSystemPrompt } from './persona.js';
import { generateReply } from './llm.js';

const AUTH_DIR = path.join(ROOT_DIR, 'auth_info');

let sock = null;
let state = {
  status: 'disconnected', // disconnected | connecting | qr | connected
  qrDataUrl: null,
  user: null,
  lastError: null,
};
let reconnectTimer = null;
const processingJids = new Set();

export function getWhatsAppStatus() {
  return { ...state };
}

function extractText(msg) {
  const m = msg.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  ).trim();
}

function shouldReplyToContact(contact, isGroup) {
  const cfg = getConfig();
  if (isGroup && !cfg.replyToGroups) return false;
  if (contact.blocked) return false;

  if (cfg.filterMode === 'whitelist') {
    return Boolean(contact.allowed);
  }
  return true;
}

export async function startWhatsApp() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  state.status = 'connecting';
  state.lastError = null;

  try {
    const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
      version,
      auth: authState,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['WhatsApp AI Companion', 'Chrome', '1.0.0'],
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        state.status = 'qr';
        state.qrDataUrl = await QRCode.toDataURL(qr);
        console.log('\n[WhatsApp] لطفاً QR کد زیر را با واتساپ گوشی اسکن کنید (یا در داشبورد وب ببینید):\n');
        qrcodeTerminal.generate(qr, { small: true });
        addLog('info', 'QR کد جدید واتساپ آماده اسکن است.');
      }

      if (connection === 'open') {
        state.status = 'connected';
        state.qrDataUrl = null;
        state.lastError = null;
        state.user = sock.user
          ? { id: sock.user.id, name: sock.user.name || sock.user.id.split(':')[0] }
          : null;
        console.log(`[WhatsApp] متصل شد: ${state.user?.id || 'unknown'}`);
        addLog('info', `واتساپ متصل شد (${state.user?.name || state.user?.id || ''})`);
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        state.status = 'disconnected';
        state.qrDataUrl = null;
        state.user = null;

        if (loggedOut) {
          state.lastError = 'از حساب واتساپ خارج شدید. برای اتصال مجدد دکمه خروج/پاکسازی را بزنید.';
          addLog('warn', 'سشن واتساپ خارج شد (Logged Out).');
        } else {
          state.lastError = `اتصال قطع شد (کد ${statusCode || 'نامشخص'})، در حال تلاش مجدد...`;
          addLog('warn', state.lastError);
          reconnectTimer = setTimeout(() => {
            startWhatsApp();
          }, 4000);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        try {
          if (!msg.message || msg.key.fromMe) continue;
          const jid = msg.key.remoteJid;
          if (!jid || jid === 'status@broadcast') continue;

          const isGroup = jid.endsWith('@g.us');
          const text = extractText(msg);
          if (!text) continue;

          const contact = upsertContact(jid, msg.pushName);
          addLog('msg_in', `${contact.name}: ${text}`, { jid });

          if (isBotPaused()) {
            continue;
          }

          if (!shouldReplyToContact(contact, isGroup)) {
            continue;
          }

          if (processingJids.has(jid)) {
            continue;
          }
          processingJids.add(jid);

          try {
            appendMessage(jid, 'user', text);
            const history = getHistory(jid);
            const systemPrompt = buildSystemPrompt(contact);

            await sock.sendPresenceUpdate('composing', jid);
            const cfg = getConfig();
            if (cfg.typingDelayMs > 0) {
              await new Promise((r) => setTimeout(r, cfg.typingDelayMs));
            }

            const { reply, provider, model } = await generateReply(systemPrompt, history);

            await sock.sendMessage(jid, { text: reply }, { quoted: msg });
            await sock.sendPresenceUpdate('paused', jid);

            appendMessage(jid, 'assistant', reply);
            addLog('msg_out', `ربات به ${contact.name} (${provider}/${model}): ${reply}`, {
              jid,
            });
          } catch (err) {
            addLog('error', `خطا در پاسخ به ${contact.name}: ${err.message}`, { jid });
          } finally {
            processingJids.delete(jid);
          }
        } catch (err) {
          addLog('error', `خطا در پردازش پیام: ${err.message}`);
        }
      }
    });
  } catch (err) {
    state.status = 'disconnected';
    state.lastError = err.message;
    addLog('error', `خطا در راه‌اندازی واتساپ: ${err.message}`);
  }
}

export async function restartWhatsApp() {
  try {
    if (sock) {
      sock.end(undefined);
      sock = null;
    }
  } catch {
    // ignore
  }
  await startWhatsApp();
}

export async function logoutWhatsApp() {
  try {
    if (sock) {
      await sock.logout();
      sock.end(undefined);
      sock = null;
    }
  } catch {
    // ignore
  }
  if (fs.existsSync(AUTH_DIR)) {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  }
  state = {
    status: 'disconnected',
    qrDataUrl: null,
    user: null,
    lastError: null,
  };
  await startWhatsApp();
}
