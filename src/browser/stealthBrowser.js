import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { config } from '../config.js';

let stealthRegistered = false;

function ensureStealthRegistered() {
  if (!stealthRegistered) {
    chromium.use(StealthPlugin());
    stealthRegistered = true;
  }
}

export function randomInt(min, max) {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

export async function humanDelay(
  minMs = config.browser.actionDelayMinMs,
  maxMs = config.browser.actionDelayMaxMs
) {
  const ms = randomInt(minMs, maxMs);
  await new Promise((resolve) => setTimeout(resolve, ms));
  return ms;
}

/**
 * Launches a stealth-hardened Chromium browser using playwright-extra
 * with realistic viewport, user-agent, locale, and anti-automation flags.
 */
export async function launchStealthBrowser({ headless = config.browser.headless } = {}) {
  ensureStealthRegistered();

  const browser = await chromium.launch({
    headless,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1366,900',
    ],
  });

  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    locale: 'en-US',
    timezoneId: 'America/New_York',
    hasTouch: false,
    javaScriptEnabled: true,
  });

  // Extra stealth hardening on top of puppeteer-extra-plugin-stealth
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const page = await context.newPage();
  page.setDefaultTimeout(config.browser.navigationTimeoutMs);

  return { browser, context, page };
}

/**
 * Detects Cloudflare Turnstile, reCAPTCHA, or hCaptcha challenges on the current page.
 */
export async function detectBotChallenge(page) {
  try {
    return await page.evaluate(() => {
      const title = (document.title || '').toLowerCase();
      const bodyText = (document.body?.innerText || '').slice(0, 2000).toLowerCase();

      const hasCloudflare =
        title.includes('just a moment') ||
        bodyText.includes('checking your browser') ||
        bodyText.includes('verify you are human') ||
        Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"], #cf-turnstile'));

      const hasRecaptcha = Boolean(
        document.querySelector(
          'iframe[src*="google.com/recaptcha"], .g-recaptcha, [data-sitekey]'
        )
      );

      const hasHcaptcha = Boolean(
        document.querySelector('iframe[src*="hcaptcha.com"], .h-captcha')
      );

      if (hasCloudflare) return { detected: true, provider: 'cloudflare' };
      if (hasRecaptcha) return { detected: true, provider: 'recaptcha' };
      if (hasHcaptcha) return { detected: true, provider: 'hcaptcha' };
      return { detected: false, provider: null };
    });
  } catch {
    return { detected: false, provider: null };
  }
}
