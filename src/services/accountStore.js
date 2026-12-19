import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * Generates a Workday-compliant strong password:
 * >= 12 chars, includes uppercase, lowercase, digit, and special character.
 */
export function generateWorkdayPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%^&*';
  const all = upper + lower + digits + special;

  const pick = (charset) => charset[crypto.randomInt(0, charset.length)];
  const chars = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(special),
    pick(special),
  ];

  while (chars.length < 14) {
    chars.push(pick(all));
  }

  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

/**
 * Extracts a stable tenant identifier from a Workday URL.
 * Example: https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/...
 *       -> nvidia.wd5.myworkdayjobs.com
 */
export function extractTenantKey(jobUrl) {
  const url = new URL(jobUrl);
  return url.hostname.toLowerCase();
}

export class AccountStore {
  constructor(storePath = config.storage.accountStorePath) {
    this.storePath = storePath;
  }

  async _readAll() {
    try {
      const raw = await fs.readFile(this.storePath, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      if (err.code === 'ENOENT') return {};
      throw err;
    }
  }

  async _writeAll(data) {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true });
    await fs.writeFile(this.storePath, JSON.stringify(data, null, 2), 'utf8');
  }

  /**
   * Returns existing credentials for a Workday tenant, or creates and persists
   * new credentials for first-time account registration on that tenant.
   */
  async getOrCreateAccount(jobUrl, email) {
    const tenantKey = extractTenantKey(jobUrl);
    const store = await this._readAll();
    const compositeKey = `${tenantKey}::${email.toLowerCase()}`;

    if (store[compositeKey]) {
      return {
        tenantKey,
        ...store[compositeKey],
        isNew: false,
      };
    }

    const account = {
      tenantKey,
      email,
      password: generateWorkdayPassword(),
      registered: false,
      verified: false,
      createdAt: new Date().toISOString(),
    };

    store[compositeKey] = account;
    await this._writeAll(store);

    return {
      ...account,
      isNew: true,
    };
  }

  async markAccountState(jobUrl, email, patch) {
    const tenantKey = extractTenantKey(jobUrl);
    const compositeKey = `${tenantKey}::${email.toLowerCase()}`;
    const store = await this._readAll();
    if (!store[compositeKey]) return null;

    store[compositeKey] = {
      ...store[compositeKey],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await this._writeAll(store);
    return store[compositeKey];
  }
}
