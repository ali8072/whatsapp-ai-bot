import express from 'express';
import path from 'path';
import { ROOT_DIR, getConfig, updateEnv } from './config.js';
import {
  getAllContacts,
  updateContact,
  clearHistory,
  getLogs,
  isBotPaused,
  setBotPaused,
  saveMayaPhoto,
  getMayaPhoto,
  deleteMayaPhoto,
} from './memory.js';
import { getConfiguredProviders, testProvider } from './llm.js';
import {
  getWhatsAppStatus,
  restartWhatsApp,
  logoutWhatsApp,
} from './whatsapp.js';

function maskKey(val) {
  if (!val) return '';
  if (val.length <= 8) return '****';
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

export function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  app.get('/api/status', (req, res) => {
    const cfg = getConfig();
    const providers = getConfiguredProviders().map((p) => ({
      id: p.id,
      name: p.name,
      model: p.model,
    }));

    res.json({
      whatsapp: getWhatsAppStatus(),
      paused: isBotPaused(),
      config: {
        botName: cfg.botName,
        botAge: cfg.botAge,
        botBio: cfg.botBio,
        defaultRelationshipMode: cfg.defaultRelationshipMode,
        filterMode: cfg.filterMode,
        replyToGroups: cfg.replyToGroups,
        typingDelayMs: cfg.typingDelayMs,
      },
      providers: {
        active: providers,
        keysStatus: {
          gemini: { configured: Boolean(cfg.keys.gemini), masked: maskKey(cfg.keys.gemini), model: cfg.keys.geminiModel },
          groq: { configured: Boolean(cfg.keys.groq), masked: maskKey(cfg.keys.groq), model: cfg.keys.groqModel },
          openrouter: { configured: Boolean(cfg.keys.openrouter), masked: maskKey(cfg.keys.openrouter), model: cfg.keys.openrouterModel },
          mistral: { configured: Boolean(cfg.keys.mistral), masked: maskKey(cfg.keys.mistral), model: cfg.keys.mistralModel },
          cerebras: { configured: Boolean(cfg.keys.cerebras), masked: maskKey(cfg.keys.cerebras), model: cfg.keys.cerebrasModel },
          custom: {
            configured: Boolean(cfg.keys.customBaseUrl && cfg.keys.customModel),
            baseUrl: cfg.keys.customBaseUrl,
            model: cfg.keys.customModel,
          },
        },
      },
      contacts: getAllContacts(),
      logs: getLogs().slice(0, 40),
      hasPhoto: Boolean(getMayaPhoto()),
    });
  });

  app.get('/api/photo', (req, res) => {
    const photo = getMayaPhoto();
    if (!photo) return res.status(404).end();
    res.setHeader('Content-Type', photo.mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.send(photo.buffer);
  });

  app.post('/api/photo', (req, res) => {
    try {
      const meta = saveMayaPhoto(req.body?.dataUrl, req.body?.fileName);
      res.json({ ok: true, ...meta });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.delete('/api/photo', (req, res) => {
    deleteMayaPhoto();
    res.json({ ok: true });
  });

  app.post('/api/pause', (req, res) => {
    setBotPaused(Boolean(req.body?.paused));
    res.json({ ok: true, paused: isBotPaused() });
  });

  app.post('/api/settings', (req, res) => {
    const body = req.body || {};
    const updates = {};
    if (body.botName !== undefined) updates.BOT_NAME = body.botName;
    if (body.botAge !== undefined) updates.BOT_AGE = body.botAge;
    if (body.botBio !== undefined) updates.BOT_BIO = body.botBio;
    if (body.defaultRelationshipMode !== undefined) updates.DEFAULT_RELATIONSHIP_MODE = body.defaultRelationshipMode;
    if (body.filterMode !== undefined) updates.FILTER_MODE = body.filterMode;
    if (body.replyToGroups !== undefined) updates.REPLY_TO_GROUPS = String(Boolean(body.replyToGroups));
    if (body.typingDelayMs !== undefined) updates.TYPING_DELAY_MS = String(body.typingDelayMs);

    updateEnv(updates);
    res.json({ ok: true });
  });

  app.post('/api/keys', (req, res) => {
    const body = req.body || {};
    const map = {
      GEMINI_API_KEY: body.gemini,
      GEMINI_MODEL: body.geminiModel,
      GROQ_API_KEY: body.groq,
      GROQ_MODEL: body.groqModel,
      OPENROUTER_API_KEY: body.openrouter,
      OPENROUTER_MODEL: body.openrouterModel,
      MISTRAL_API_KEY: body.mistral,
      MISTRAL_MODEL: body.mistralModel,
      CEREBRAS_API_KEY: body.cerebras,
      CEREBRAS_MODEL: body.cerebrasModel,
      CUSTOM_API_BASE_URL: body.customBaseUrl,
      CUSTOM_API_KEY: body.customKey,
      CUSTOM_MODEL: body.customModel,
    };

    const updates = {};
    for (const [envKey, val] of Object.entries(map)) {
      if (val !== undefined && val !== '') {
        updates[envKey] = val;
      }
    }
    updateEnv(updates);
    res.json({ ok: true, activeProviders: getConfiguredProviders().map((p) => p.name) });
  });

  app.post('/api/test-llm', async (req, res) => {
    try {
      const result = await testProvider(req.body?.providerId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/contacts/:jid', (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    const updated = updateContact(jid, req.body || {});
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Contact not found' });
    }
    res.json({ ok: true, contact: updated });
  });

  app.delete('/api/contacts/:jid/memory', (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    clearHistory(jid);
    res.json({ ok: true });
  });

  app.post('/api/whatsapp/restart', async (req, res) => {
    await restartWhatsApp();
    res.json({ ok: true });
  });

  app.post('/api/whatsapp/logout', async (req, res) => {
    await logoutWhatsApp();
    res.json({ ok: true });
  });

  const cfg = getConfig();
  app.listen(cfg.port, '0.0.0.0', () => {
    console.log(`[Dashboard] پنل کنترل آماده است: http://localhost:${cfg.port}`);
  });
}
