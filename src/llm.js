import { getConfig } from './config.js';
import { addLog } from './memory.js';

async function callGemini({ apiKey, model, systemPrompt, messages }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.85,
        maxOutputTokens: 400,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!text) {
    throw new Error('Gemini returned empty response');
  }
  return text;
}

async function callOpenAICompatible({
  name,
  url,
  apiKey,
  model,
  systemPrompt,
  messages,
  extraHeaders = {},
}) {
  const headers = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.map((m) => ({ role: m.role, content: m.content })),
      ],
      temperature: 0.85,
      max_tokens: 400,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${name} HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error(`${name} returned empty response`);
  }
  return text;
}

/**
 * Returns list of configured providers in fallback priority order.
 */
export function getConfiguredProviders() {
  const { keys } = getConfig();
  const providers = [];

  if (keys.gemini) {
    const geminiModels = Array.from(
      new Set([keys.geminiModel, 'gemini-2.5-flash-lite', 'gemma-3-27b-it'].filter(Boolean))
    );
    for (const gm of geminiModels) {
      providers.push({
        id: gm === keys.geminiModel ? 'gemini' : `gemini-${gm}`,
        name: `Google Gemini (${gm})`,
        model: gm,
        run: (systemPrompt, messages) =>
          callGemini({
            apiKey: keys.gemini,
            model: gm,
            systemPrompt,
            messages,
          }),
      });
    }
  }

  if (keys.groq) {
    providers.push({
      id: 'groq',
      name: 'Groq',
      model: keys.groqModel,
      run: (systemPrompt, messages) =>
        callOpenAICompatible({
          name: 'Groq',
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: keys.groq,
          model: keys.groqModel,
          systemPrompt,
          messages,
        }),
    });
  }

  if (keys.openrouter) {
    providers.push({
      id: 'openrouter',
      name: 'OpenRouter',
      model: keys.openrouterModel,
      run: (systemPrompt, messages) =>
        callOpenAICompatible({
          name: 'OpenRouter',
          url: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: keys.openrouter,
          model: keys.openrouterModel,
          systemPrompt,
          messages,
          extraHeaders: {
            'HTTP-Referer': 'http://localhost:3000',
            'X-Title': 'WhatsApp AI Companion',
          },
        }),
    });
  }

  if (keys.mistral) {
    providers.push({
      id: 'mistral',
      name: 'Mistral AI',
      model: keys.mistralModel,
      run: (systemPrompt, messages) =>
        callOpenAICompatible({
          name: 'Mistral',
          url: 'https://api.mistral.ai/v1/chat/completions',
          apiKey: keys.mistral,
          model: keys.mistralModel,
          systemPrompt,
          messages,
        }),
    });
  }

  if (keys.cerebras) {
    providers.push({
      id: 'cerebras',
      name: 'Cerebras',
      model: keys.cerebrasModel,
      run: (systemPrompt, messages) =>
        callOpenAICompatible({
          name: 'Cerebras',
          url: 'https://api.cerebras.ai/v1/chat/completions',
          apiKey: keys.cerebras,
          model: keys.cerebrasModel,
          systemPrompt,
          messages,
        }),
    });
  }

  if (keys.customBaseUrl && keys.customModel) {
    providers.push({
      id: 'custom',
      name: 'Custom / Ollama',
      model: keys.customModel,
      run: (systemPrompt, messages) =>
        callOpenAICompatible({
          name: 'Custom',
          url: `${keys.customBaseUrl.replace(/\/+$/, '')}/chat/completions`,
          apiKey: keys.customKey,
          model: keys.customModel,
          systemPrompt,
          messages,
        }),
    });
  }

  // Zero-key free fallback so the bot never stops if keyed providers hit 429
  providers.push({
    id: 'pollinations',
    name: 'Pollinations Free Fallback',
    model: 'openai',
    run: (systemPrompt, messages) =>
      callOpenAICompatible({
        name: 'Pollinations',
        url: 'https://text.pollinations.ai/openai',
        apiKey: '',
        model: 'openai',
        systemPrompt,
        messages,
      }),
  });

  return providers;
}

/**
 * Generates a reply using the configured free LLM providers with automatic fallback.
 * @param {string} systemPrompt
 * @param {Array<{role: string, content: string}>} messages
 */
export async function generateReply(systemPrompt, messages) {
  const providers = getConfiguredProviders();
  if (providers.length === 0) {
    throw new Error('هیچ API Key فعالی تنظیم نشده است. لطفاً از پنل یا فایل .env حداقل یک کلید وارد کنید.');
  }

  const errors = [];
  for (const provider of providers) {
    try {
      const reply = await provider.run(systemPrompt, messages);
      return { reply, provider: provider.name, model: provider.model };
    } catch (err) {
      errors.push(`${provider.name}: ${err.message}`);
      addLog('warn', `خطا در ${provider.name}، سوئیچ به سرویس بعدی...`, {
        error: err.message,
      });
    }
  }

  throw new Error(`همه سرویس‌های هوش مصنوعی با خطا مواجه شدند:\n${errors.join('\n')}`);
}

/**
 * Tests a specific provider (or the first configured one).
 */
export async function testProvider(providerId) {
  const providers = getConfiguredProviders();
  const target = providerId ? providers.find((p) => p.id === providerId) : providers[0];
  if (!target) {
    throw new Error('سرویس مورد نظر پیکربندی نشده یا کلید API ندارد.');
  }
  const reply = await target.run('You are a helpful assistant. Reply in 3 words.', [
    { role: 'user', content: 'سلام، خوبی؟' },
  ]);
  return { provider: target.name, model: target.model, reply };
}
