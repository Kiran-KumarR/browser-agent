import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from '../config.js';

/**
 * In-memory inbox populated by Mailgun / Resend / custom webhook POSTs
 * to /api/webhooks/email so webhook-based verification works out of the box.
 */
const webhookInbox = [];
const MAX_WEBHOOK_MESSAGES = 100;

export function pushWebhookEmail(payload) {
  const normalized = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    receivedAt: Date.now(),
    from: String(payload.from || payload.sender || ''),
    to: String(payload.to || payload.recipient || ''),
    subject: String(payload.subject || ''),
    text: String(payload.text || payload['body-plain'] || payload['stripped-text'] || ''),
    html: String(payload.html || payload['body-html'] || ''),
  };

  webhookInbox.unshift(normalized);
  if (webhookInbox.length > MAX_WEBHOOK_MESSAGES) {
    webhookInbox.length = MAX_WEBHOOK_MESSAGES;
  }
  return normalized;
}

export function clearWebhookInbox() {
  webhookInbox.length = 0;
}

/**
 * Extracts a Workday verification link and/or numeric OTP code from email text/HTML.
 */
export function extractVerificationFromEmail({ subject = '', text = '', html = '', from = '' }) {
  const combined = `${subject}\n${text}\n${html}`;
  const isLikelyWorkday =
    /workday|myworkdayjobs|verify|verification|confirm your account|activate/i.test(
      `${from} ${subject} ${combined}`
    );

  if (!isLikelyWorkday) {
    return null;
  }

  // Decode basic HTML entities in URLs
  const decodedHtml = html.replace(/&amp;/g, '&');
  const urlCandidates = [
    ...(decodedHtml.match(/https?:\/\/[^\s"'<>()]+/gi) || []),
    ...(text.match(/https?:\/\/[^\s"'<>()]+/gi) || []),
  ];

  // Prioritize explicit Workday verification / activation links
  const verificationLink =
    urlCandidates.find((u) =>
      /myworkdayjobs\.com|workday\.com/i.test(u) &&
      /verify|confirm|activate|token|email|register|auth/i.test(u)
    ) ||
    urlCandidates.find((u) => /verify|confirm|activate|token/i.test(u)) ||
    urlCandidates.find((u) => /myworkdayjobs\.com/i.test(u)) ||
    null;

  // Also check for 6-digit verification codes (some tenants use email OTPs)
  const otpMatch =
    text.match(/(?:code|pin|otp|verification)[^\d]{0,25}(\d{6})\b/i) ||
    combined.match(/\b(\d{6})\b/);
  const otpCode = otpMatch ? otpMatch[1] : null;

  if (!verificationLink && !otpCode) {
    return null;
  }

  return {
    verificationLink,
    otpCode,
    subject,
    from,
  };
}

/**
 * Searches the webhook inbox for a matching Workday verification email.
 */
function findInWebhookInbox({ tenantHost = '', sinceTimestamp = 0 }) {
  const tenantSlug = tenantHost ? tenantHost.split('.')[0].toLowerCase() : '';

  for (const msg of webhookInbox) {
    if (msg.receivedAt < sinceTimestamp) continue;
    const haystack = `${msg.from} ${msg.subject} ${msg.text} ${msg.html}`.toLowerCase();
    if (tenantSlug && !haystack.includes(tenantSlug) && !haystack.includes('workday')) {
      continue;
    }
    const extracted = extractVerificationFromEmail(msg);
    if (extracted) {
      return { source: 'webhook', ...extracted };
    }
  }
  return null;
}

/**
 * Connects via imapflow to poll for a recent Workday verification email.
 */
async function findInImap({ tenantHost = '', sinceTimestamp = Date.now() - 10 * 60 * 1000 }) {
  const imapCfg = config.email.imap;
  if (!imapCfg.host || !imapCfg.user || !imapCfg.pass) {
    return null;
  }

  const client = new ImapFlow({
    host: imapCfg.host,
    port: imapCfg.port,
    secure: imapCfg.secure,
    auth: {
      user: imapCfg.user,
      pass: imapCfg.pass,
    },
    logger: false,
  });

  const tenantSlug = tenantHost ? tenantHost.split('.')[0].toLowerCase() : '';

  try {
    await client.connect();
    const lock = await client.getMailboxLock(imapCfg.mailbox || 'INBOX');
    try {
      const sinceDate = new Date(sinceTimestamp - 60_000);
      const uids = await client.search({ since: sinceDate });
      const recentUids = uids.slice(-15).reverse();

      for (const uid of recentUids) {
        const message = await client.fetchOne(uid, { source: true, internalDate: true });
        if (!message?.source) continue;
        const parsed = await simpleParser(message.source);
        const msgTime = parsed.date ? parsed.date.getTime() : Date.now();
        if (msgTime < sinceTimestamp - 60_000) continue;

        const from = parsed.from?.text || '';
        const subject = parsed.subject || '';
        const text = parsed.text || '';
        const html = typeof parsed.html === 'string' ? parsed.html : '';
        const haystack = `${from} ${subject} ${text} ${html}`.toLowerCase();

        if (tenantSlug && !haystack.includes(tenantSlug) && !haystack.includes('workday')) {
          continue;
        }

        const extracted = extractVerificationFromEmail({ from, subject, text, html });
        if (extracted) {
          return { source: 'imap', ...extracted };
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  return null;
}

/**
 * Polls both the webhook inbox and IMAP (if configured) until a Workday
 * verification link or OTP code arrives or timeout expires.
 */
export async function waitForVerificationEmail({
  tenantHost = '',
  sinceTimestamp = Date.now() - 5 * 60 * 1000,
  timeoutMs = 45_000,
  pollIntervalMs = 5_000,
} = {}) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const webhookHit = findInWebhookInbox({ tenantHost, sinceTimestamp });
    if (webhookHit) return webhookHit;

    const imapHit = await findInImap({ tenantHost, sinceTimestamp }).catch(() => null);
    if (imapHit) return imapHit;

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remaining)));
  }

  return null;
}

export function isEmailVerificationConfigured() {
  const imap = config.email.imap;
  const hasImap = Boolean(imap.host && imap.user && imap.pass);
  const hasWebhook = Boolean(config.email.webhookSecret) || webhookInbox.length > 0;
  return { hasImap, hasWebhook };
}
