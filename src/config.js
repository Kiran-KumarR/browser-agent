import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parseIntOr(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  rootDir: ROOT_DIR,
  port: parseIntOr(process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',

  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  },

  browser: {
    headless: parseBool(process.env.HEADLESS, true),
    maxSteps: parseIntOr(process.env.MAX_AGENT_STEPS, 45),
    maxAutoDiscoverJobs: parseIntOr(process.env.MAX_AUTO_DISCOVER_JOBS, 3),
    typingDelayMinMs: parseIntOr(process.env.TYPING_DELAY_MIN_MS, 45),
    typingDelayMaxMs: parseIntOr(process.env.TYPING_DELAY_MAX_MS, 140),
    actionDelayMinMs: parseIntOr(process.env.ACTION_DELAY_MIN_MS, 300),
    actionDelayMaxMs: parseIntOr(process.env.ACTION_DELAY_MAX_MS, 900),
    navigationTimeoutMs: parseIntOr(process.env.NAVIGATION_TIMEOUT_MS, 35000),
  },

  storage: {
    dataDir: path.resolve(ROOT_DIR, process.env.DATA_DIR || 'data'),
    uploadsDir: path.resolve(ROOT_DIR, process.env.UPLOADS_DIR || 'uploads'),
    defaultResumePath: process.env.DEFAULT_RESUME_PATH
      ? path.resolve(ROOT_DIR, process.env.DEFAULT_RESUME_PATH)
      : path.resolve(ROOT_DIR, 'kiran-resume.pdf'),
    accountStorePath: path.resolve(
      ROOT_DIR,
      process.env.ACCOUNT_STORE_PATH || path.join('data', 'accounts.json')
    ),
  },

  email: {
    applicantEmailOverride: process.env.APPLICANT_EMAIL_OVERRIDE || '',
    webhookSecret: process.env.EMAIL_WEBHOOK_SECRET || '',
    imap: {
      host: process.env.IMAP_HOST || '',
      port: parseIntOr(process.env.IMAP_PORT, 993),
      secure: parseBool(process.env.IMAP_SECURE, true),
      user: process.env.IMAP_USER || '',
      pass: process.env.IMAP_PASS || '',
      mailbox: process.env.IMAP_MAILBOX || 'INBOX',
    },
  },
};

export function assertGeminiConfigured() {
  if (!config.gemini.apiKey || config.gemini.apiKey === 'your_gemini_api_key_here') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in your environment or .env file.'
    );
  }
}
