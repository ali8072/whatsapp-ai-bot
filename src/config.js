import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');

dotenv.config({ path: ENV_PATH });

/**
 * Returns live configuration values from process.env with defaults.
 */
export function getConfig() {
  return {
    port: parseInt(process.env.PORT || '3000', 10),
    botName: process.env.BOT_NAME || 'Maya',
    botAge: process.env.BOT_AGE || '20',
    botBio: process.env.BOT_BIO || '20-year-old American college student from Austin, Texas',
    defaultRelationshipMode: process.env.DEFAULT_RELATIONSHIP_MODE || 'auto',
    filterMode: process.env.FILTER_MODE || 'whitelist',
    replyToGroups: process.env.REPLY_TO_GROUPS === 'true',
    maxHistoryMessages: parseInt(process.env.MAX_HISTORY_MESSAGES || '20', 10),
    typingDelayMs: parseInt(process.env.TYPING_DELAY_MS || '1800', 10),
    keys: {
      gemini: process.env.GEMINI_API_KEY || '',
      geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      groq: process.env.GROQ_API_KEY || '',
      groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
      openrouter: process.env.OPENROUTER_API_KEY || '',
      openrouterModel: process.env.OPENROUTER_MODEL || 'openrouter/free',
      mistral: process.env.MISTRAL_API_KEY || '',
      mistralModel: process.env.MISTRAL_MODEL || 'mistral-small-latest',
      cerebras: process.env.CEREBRAS_API_KEY || '',
      cerebrasModel: process.env.CEREBRAS_MODEL || 'llama-3.3-70b',
      customBaseUrl: process.env.CUSTOM_API_BASE_URL || '',
      customKey: process.env.CUSTOM_API_KEY || '',
      customModel: process.env.CUSTOM_MODEL || '',
    },
  };
}

/**
 * Updates key-value pairs in both process.env and the .env file on disk.
 * @param {Record<string, string>} updates
 */
export function updateEnv(updates) {
  let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
  const lines = content.split(/\r?\n/);

  for (const [key, rawValue] of Object.entries(updates)) {
    if (rawValue === undefined || rawValue === null) continue;
    const value = String(rawValue).replace(/\r?\n/g, ' ').trim();
    process.env[key] = value;

    const idx = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (idx !== -1) {
      lines[idx] = `${key}=${value}`;
    } else {
      lines.push(`${key}=${value}`);
    }
  }

  fs.writeFileSync(ENV_PATH, lines.join('\n'), 'utf8');
}

export { ROOT_DIR };
