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
  setContactRuntime,
  getFollowUpDueContacts,
  getMayaPhoto,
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
let followUpInterval = null;
const processingJids = new Set();
const pendingBuffers = new Map(); // jid -> { texts: string[], lastMsg, timer, isNewContact }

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function detectMediaRequest(text) {
  const t = String(text || '').toLowerCase();
  const asksForVoice =
    /\b(voice|voice\s*note|voicenote|voice\s*message|audio|vn|hear\s+your\s+voice|hear\s+ur\s+voice|record\s+a)\b/i.test(t) ||
    /(ویس|صداتو|صدات|صدا\s*بفرست)/.test(t);
  const asksForPhoto =
    /\b(pic|pics|picture|pictures|photo|photos|selfie|selfies|snap|snaps|show\s+me\s+you|what\s+do\s+you\s+look\s+like|your\s+face|ur\s+face)\b/i.test(t) ||
    /(عکس|سلفی|تصویر)/.test(t);
  return { asksForVoice, asksForPhoto };
}

/**
 * Computes human-like response delay (ms) and updates anti-pattern state:
 * - New contact (first message): 20,000 ms (20s)
 * - Normal messages: 30,000–50,000 ms (30–50s) based on reply length
 * - If 5 consecutive delays are within 1.5s (1,500 ms) of each other,
 *   the next 5 messages use completely random delays in [30000, 50000] ms.
 */
function computeHumanDelay(contact, replyText, isNewContact) {
  if (isNewContact) {
    return { delayMs: 20000, modeLabel: 'اولین پیام مخاطب جدید (۲۰ ثانیه)' };
  }

  let delayMs;
  let randomModeRemaining = contact.randomModeRemaining || 0;
  let recentDelays = Array.isArray(contact.recentDelays) ? [...contact.recentDelays] : [];
  let modeLabel;

  if (randomModeRemaining > 0) {
    delayMs = Math.round(30000 + Math.random() * 20000);
    randomModeRemaining -= 1;
    modeLabel = `تصادفی ضدالگو (${(delayMs / 1000).toFixed(1)}s)`;
  } else {
    const len = (replyText || '').length;
    const base = 30000 + Math.min(20000, Math.round(len * 130));
    const jitter = Math.round((Math.random() - 0.5) * 2000);
    delayMs = Math.max(30000, Math.min(50000, base + jitter));
    modeLabel = `بر اساس طول پیام (${(delayMs / 1000).toFixed(1)}s)`;

    recentDelays.push(delayMs);
    if (recentDelays.length > 5) {
      recentDelays = recentDelays.slice(-5);
    }

    if (recentDelays.length === 5) {
      const spread = Math.max(...recentDelays) - Math.min(...recentDelays);
      if (spread <= 1500) {
        randomModeRemaining = 5;
        recentDelays = [];
        addLog('info', `تشخیص ۵ تاخیر نزدیک به هم برای ${contact.name}؛ ۵ پیام بعدی کاملاً رندوم می‌شوند.`, {
          jid: contact.jid,
        });
      }
    }
  }

  setContactRuntime(contact.jid, {
    recentDelays,
    randomModeRemaining,
  });

  return { delayMs, modeLabel };
}

async function waitWithHumanTyping(jid, totalDelayMs) {
  const typingDuration = Math.min(totalDelayMs, Math.round(2500 + Math.random() * 1500));
  const readPause = Math.max(0, totalDelayMs - typingDuration);

  if (readPause > 0) {
    await sleep(readPause);
  }
  await sock.sendPresenceUpdate('composing', jid);
  await sleep(typingDuration);
}

async function checkFollowUps() {
  if (!sock || state.status !== 'connected' || isBotPaused()) return;
  const dueContacts = getFollowUpDueContacts();

  for (const contact of dueContacts) {
    if (processingJids.has(contact.jid)) continue;
    processingJids.add(contact.jid);

    try {
      const history = getHistory(contact.jid);
      const systemPrompt = buildSystemPrompt(contact, { isFollowUp: true });
      const { reply, provider, model } = await generateReply(systemPrompt, [
        ...history,
        { role: 'user', content: '[System: 8-12 hours have passed since you said goodbye. Text them first to say you are back.]' },
      ]);

      const delayMs = Math.round(3000 + Math.random() * 4000);
      await waitWithHumanTyping(contact.jid, delayMs);
      await sock.sendMessage(contact.jid, { text: reply });
      await sock.sendPresenceUpdate('paused', contact.jid);

      appendMessage(contact.jid, 'assistant', reply);
      setContactRuntime(contact.jid, {
        cooldownUntil: null,
        needsFollowUp: false,
        sessionMessageCount: 0,
      });

      addLog('msg_out', `بازگشت مایا به ${contact.name} بعد از استراحت (${provider}/${model}): ${reply}`, {
        jid: contact.jid,
      });
    } catch (err) {
      addLog('error', `خطا در پیام بازگشت به ${contact.name}: ${err.message}`, {
        jid: contact.jid,
      });
    } finally {
      processingJids.delete(contact.jid);
    }
  }
}

export async function startWhatsApp() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (!followUpInterval) {
    followUpInterval = setInterval(checkFollowUps, 60000);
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
          const isNewContact = (contact.messageCount || 0) === 0;
          addLog('msg_in', `${contact.name}: ${text}`, { jid });

          if (isBotPaused()) {
            continue;
          }

          if (!shouldReplyToContact(contact, isGroup)) {
            continue;
          }

          // Check 8-12 hour cooldown after 100+ message goodbye
          if (contact.cooldownUntil && Date.now() < new Date(contact.cooldownUntil).getTime()) {
            addLog('info', `مایا در حال استراحت/کار است و فعلاً به ${contact.name} جواب نمی‌دهد.`, { jid });
            continue;
          }

          if (processingJids.has(jid)) {
            continue;
          }

          // Debounce rapid bursts (6s) so consecutive messages are answered in 1 API call
          const existing = pendingBuffers.get(jid);
          if (existing) {
            clearTimeout(existing.timer);
            existing.texts.push(text);
            existing.lastMsg = msg;
          } else {
            pendingBuffers.set(jid, {
              texts: [text],
              lastMsg: msg,
              isNewContact,
              timer: null,
            });
          }

          const entry = pendingBuffers.get(jid);
          entry.timer = setTimeout(async () => {
            pendingBuffers.delete(jid);
            if (processingJids.has(jid)) return;
            processingJids.add(jid);

            const combinedText = entry.texts.join('\n');
            const latestContact = upsertContact(jid, entry.lastMsg.pushName);

            try {
              appendMessage(jid, 'user', combinedText);
              const history = getHistory(jid);
              const isGoodbyeTurn = (latestContact.sessionMessageCount || 0) >= 100;
              const { asksForVoice, asksForPhoto } = detectMediaRequest(combinedText);
              const mayaPhoto = asksForPhoto ? getMayaPhoto() : null;
              const isSendingPhoto = Boolean(asksForPhoto && mayaPhoto && !latestContact.photoSent);
              const alreadySentPhoto = Boolean(asksForPhoto && latestContact.photoSent);
              const noPhotoConfigured = Boolean(asksForPhoto && !mayaPhoto && !latestContact.photoSent);

              const systemPrompt = buildSystemPrompt(latestContact, {
                isGoodbyeTurn,
                asksForVoice,
                isSendingPhoto,
                alreadySentPhoto,
                noPhotoConfigured,
              });

              const { reply, provider, model } = await generateReply(systemPrompt, history);
              const { delayMs, modeLabel } = computeHumanDelay(latestContact, reply, entry.isNewContact);
              const adjustedDelay = Math.max(3000, delayMs - 6000);

              await waitWithHumanTyping(jid, adjustedDelay);

              if (isSendingPhoto) {
                await sock.sendMessage(
                  jid,
                  { image: mayaPhoto.buffer, mimetype: mayaPhoto.mimeType, caption: reply },
                  { quoted: entry.lastMsg }
                );
                setContactRuntime(jid, { photoSent: true });
                addLog('info', `عکس مایا برای اولین و آخرین بار برای ${latestContact.name} ارسال شد.`, { jid });
              } else {
                await sock.sendMessage(jid, { text: reply }, { quoted: entry.lastMsg });
              }
              await sock.sendPresenceUpdate('paused', jid);

              appendMessage(jid, 'assistant', reply);

              if (isGoodbyeTurn) {
                const cooldownHours = 8 + Math.random() * 4;
                const cooldownUntil = new Date(Date.now() + cooldownHours * 3600 * 1000).toISOString();
                setContactRuntime(jid, {
                  sessionMessageCount: 0,
                  cooldownUntil,
                  needsFollowUp: true,
                });
                addLog(
                  'info',
                  `مایا بعد از ۱۰۰+ پیام با ${latestContact.name} خداحافظی کرد و تا ${cooldownHours.toFixed(1)} ساعت دیگر برمی‌گردد.`,
                  { jid }
                );
              }

              addLog('msg_out', `مایا به ${latestContact.name} [${modeLabel}] (${provider}/${model}): ${reply}`, {
                jid,
              });
            } catch (err) {
              addLog('error', `خطا در پاسخ به ${latestContact.name}: ${err.message}`, { jid });
            } finally {
              processingJids.delete(jid);
            }
          }, 6000);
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
