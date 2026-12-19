import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

import {
  AccountStore,
  extractTenantKey,
  generateWorkdayPassword,
} from '../src/services/accountStore.js';
import {
  clearWebhookInbox,
  extractVerificationFromEmail,
  pushWebhookEmail,
  waitForVerificationEmail,
} from '../src/services/emailVerifier.js';
import { normalizeProfile, parseResumeFile } from '../src/services/resumeParser.js';
import { buildWorkdayInput } from '../src/services/workdayProfileBuilder.js';
import {
  extractWorkdayUrlsFromSearchHtml,
  resolveTargetJobs,
} from '../src/services/jobDiscovery.js';
import { formatObservationForGemini, mapInteractiveDom } from '../src/browser/domMapper.js';
import { executeBrowserTool } from '../src/browser/actions.js';
import { runWorkdayApplication } from '../src/agent/workdayAgent.js';
import { createApp } from '../src/server.js';

test('AccountStore isolates credentials per Workday tenant and generates compliant passwords', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-agent-test-'));
  const storePath = path.join(tmpDir, 'accounts.json');
  const store = new AccountStore(storePath);

  const pw = generateWorkdayPassword();
  assert.ok(pw.length >= 12);
  assert.match(pw, /[A-Z]/);
  assert.match(pw, /[a-z]/);
  assert.match(pw, /[0-9]/);
  assert.match(pw, /[!@#$%^&*]/);

  const urlA = 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Engineer';
  const urlB = 'https://globex.wd1.myworkdayjobs.com/en-US/External/job/Engineer';

  assert.equal(extractTenantKey(urlA), 'acme.wd5.myworkdayjobs.com');

  const acctA1 = await store.getOrCreateAccount(urlA, 'jane@example.com');
  assert.equal(acctA1.isNew, true);

  const acctA2 = await store.getOrCreateAccount(urlA, 'jane@example.com');
  assert.equal(acctA2.isNew, false);
  assert.equal(acctA2.password, acctA1.password);

  const acctB = await store.getOrCreateAccount(urlB, 'jane@example.com');
  assert.equal(acctB.isNew, true);
  assert.notEqual(acctB.password, acctA1.password);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('emailVerifier extracts Workday verification links and OTPs from webhook inbox', async () => {
  clearWebhookInbox();

  const parsedLink = extractVerificationFromEmail({
    from: 'no-reply@acme.wd5.myworkdayjobs.com',
    subject: 'Verify your Workday Candidate Account',
    html: '<p>Please click <a href="https://acme.wd5.myworkdayjobs.com/en-US/Careers/verify?token=abc123&amp;lang=en">Verify</a></p>',
  });

  assert.ok(parsedLink);
  assert.equal(
    parsedLink.verificationLink,
    'https://acme.wd5.myworkdayjobs.com/en-US/Careers/verify?token=abc123&lang=en'
  );

  const parsedOtp = extractVerificationFromEmail({
    from: 'noreply@myworkdayjobs.com',
    subject: 'Workday Verification Code',
    text: 'Your verification code is 482910. It expires in 10 minutes.',
  });
  assert.equal(parsedOtp.otpCode, '482910');

  pushWebhookEmail({
    from: 'no-reply@acme.wd5.myworkdayjobs.com',
    subject: 'Confirm your account',
    text: 'Confirm here: https://acme.wd5.myworkdayjobs.com/en-US/Careers/activate?token=xyz',
  });

  const hit = await waitForVerificationEmail({
    tenantHost: 'acme.wd5.myworkdayjobs.com',
    sinceTimestamp: Date.now() - 5000,
    timeoutMs: 1000,
    pollIntervalMs: 100,
  });

  assert.ok(hit);
  assert.equal(hit.source, 'webhook');
  assert.match(hit.verificationLink, /activate\?token=xyz/);
  clearWebhookInbox();
});

test('resumeParser reads resume file and normalizes candidate profile', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-resume-test-'));
  const txtPath = path.join(tmpDir, 'resume.txt');
  await fs.writeFile(txtPath, 'Jane Doe\njane@example.com\nSenior Software Engineer\nNode.js, TypeScript');

  const { profile, rawText } = await parseResumeFile(txtPath, 'text/plain', {
    parserFn: async ({ text }) => {
      assert.match(text, /Jane Doe/);
      return {
        fullName: 'Jane Doe',
        email: 'jane@example.com',
        skills: ['Node.js', 'TypeScript'],
        targetRoles: ['Senior Software Engineer'],
      };
    },
  });

  assert.equal(profile.firstName, 'Jane');
  assert.equal(profile.lastName, 'Doe');
  assert.equal(profile.email, 'jane@example.com');
  assert.deepEqual(profile.targetRoles, ['Senior Software Engineer']);
  assert.match(rawText, /TypeScript/);

  const fallback = normalizeProfile({});
  assert.equal(fallback.firstName, 'Candidate');

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('buildWorkdayInput infers India/Karnataka and normalizes social links for Workday validation', () => {
  const normalized = normalizeProfile({
    firstName: 'Kiran',
    lastName: 'Kumar R',
    email: 'kkr1392001@gmail.com',
    phone: '9008765605',
    phoneCountryCode: '+91',
    location: { city: 'Bengaluru', state: 'KA', country: 'United States' },
    links: { linkedin: 'linkedin/kiran', github: 'github/kiran' },
    languages: [],
  });

  const wdInput = buildWorkdayInput(normalized, { resumePath: '/tmp/kiran-resume.pdf' });
  assert.equal(wdInput.myInformation.country, 'India');
  assert.equal(wdInput.myInformation.state, 'Karnataka');
  assert.equal(wdInput.myInformation.phoneDeviceType, 'Mobile');
  assert.equal(wdInput.myExperience.linkedin, 'https://www.linkedin.com/in/kiran');
  assert.equal(wdInput.myExperience.github, 'https://github.com/kiran');
  assert.deepEqual(wdInput.myExperience.languages, ['English']);
});

test('resolveTargetJobs falls back to zero-quota web search when Gemini grounding returns 429', async () => {
  const html = `
    <a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnvidia.wd5.myworkdayjobs.com%2Fen-US%2FNVIDIAExternalCareerSite%2Fjob%2FSoftware-Engineer">Nvidia</a>
  `;
  const extracted = extractWorkdayUrlsFromSearchHtml(html, 3);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].company, 'nvidia');

  const jobs = await resolveTargetJobs(
    { targetRoles: ['Software Engineer'], location: { city: 'Bengaluru' } },
    [],
    {
      discoverFn: async () => {
        const err = new Error('429 RESOURCE_EXHAUSTED');
        err.status = 429;
        throw err;
      },
      fallbackDiscoverFn: async () => extracted,
    }
  );
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].url, /nvidia\.wd5\.myworkdayjobs\.com/);
});

test('formatObservationForGemini includes Workday dropdowns, listbox options, and validation errors', () => {
  const text = formatObservationForGemini({
    url: 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/123/apply',
    title: 'My Information - Workday',
    scrollY: 0,
    scrollHeight: 1600,
    viewportHeight: 900,
    headings: ['My Information'],
    errors: ['Field "How Did You Hear About Us?" is required.'],
    openListboxOptions: ['LinkedIn', 'Company Website'],
    elements: [
      {
        id: 7,
        tag: 'div',
        type: '',
        role: 'combobox',
        automationId: 'multiselectInputContainer',
        label: 'How Did You Hear About Us?',
        value: '',
        required: true,
        disabled: false,
        expanded: 'true',
        isWorkdayDropdown: true,
      },
    ],
    axTreeSummary: '- WebArea "My Information"',
  });

  assert.match(text, /WORKDAY_DROPDOWN/);
  assert.match(text, /multiselectInputContainer/);
  assert.match(text, /VISIBLE ERRORS \/ ALERTS/);
  assert.match(text, /OPEN DROPDOWN OPTIONS/);
  assert.match(text, /LinkedIn/);
});

test('DOM mapper and typing target only the frontmost Workday dialog', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <h1>Background form</h1>
      <label>Email <input id="background" type="email"></label>
      <div role="alert">Background error</div>
      <div data-behavior-click-outside-close="topmost"
           style="position:fixed;inset:0;background:white;z-index:10">
        <h2>Create account</h2>
        <label>Email <input id="active" type="email"></label>
        <label><input type="checkbox" style="opacity:0">Terms</label>
        <label>Resume <input type="file" style="opacity:0"></label>
        <div role="alert">Active error</div>
      </div>
    `);
    let observation = await mapInteractiveDom(page);
    assert.equal(observation.elements.length, 3);
    assert.deepEqual(observation.headings, ['Create account']);
    assert.deepEqual(observation.errors, ['Active error']);
    const email = observation.elements.find((el) => el.type === 'email');
    const result = await executeBrowserTool(page, 'type', {
      elementId: email.id, text: 'test@example.com', clear: true,
    });
    assert.equal(result.ok, true);
    assert.equal(await page.locator('#active').inputValue(), 'test@example.com');
    assert.equal(await page.locator('#background').inputValue(), '');

    await page.evaluate(() => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.style.cssText = 'position:fixed;inset:0;background:white;z-index:20';
      dialog.innerHTML = '<h2>Sign in</h2><label>Email <input id="front" type="email"></label>';
      document.body.append(dialog);
    });
    await assert.rejects(
      executeBrowserTool(page, 'type', { elementId: email.id, text: 'wrong@example.com' }),
      /stale or blocked by the active dialog/
    );
    observation = await mapInteractiveDom(page);
    assert.equal(observation.elements.length, 1);
    assert.deepEqual(observation.headings, ['Sign in']);
    await executeBrowserTool(page, 'type', {
      elementId: observation.elements[0].id, text: 'front@example.com',
    });
    assert.equal(await page.locator('#front').inputValue(), 'front@example.com');
    assert.equal(await page.locator('#active').inputValue(), 'test@example.com');

    await page.locator('[role="dialog"]').evaluate((el) => el.remove());
    await page.locator('[data-behavior-click-outside-close]').evaluate((el) => el.remove());
    observation = await mapInteractiveDom(page);
    assert.equal(observation.elements.length, 1);
    assert.deepEqual(observation.headings, ['Background form']);
  } finally {
    await browser.close();
  }
});

test('DOM mapper preserves offscreen fields and exposed listbox portals while ignoring inert content', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div inert><input type="text"></div>
      <div aria-hidden="true"><input type="text"></div>
      <input id="offscreen" style="position:absolute;top:2000px" type="text">
    `);
    let observation = await mapInteractiveDom(page);
    assert.equal(observation.elements.length, 1);
    await page.setContent(`
      <input id="background" type="text">
      <div role="dialog" style="position:fixed;inset:0;background:white;z-index:10">
        <input type="text">
      </div>
      <div role="listbox" style="position:fixed;top:100px;left:100px;z-index:20;background:white">
        <div role="option">Company Website</div>
      </div>
    `);
    observation = await mapInteractiveDom(page);
    assert.equal(observation.elements.length, 2);
    assert.deepEqual(observation.openListboxOptions, ['Company Website']);
    assert.equal(await page.locator('#background').getAttribute('data-agent-id'), null);
  } finally {
    await browser.close();
  }
});

test('workdayAgent completes Observe -> Reason -> Act -> Verify loop with email verification and done()', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-loop-test-'));
  const accountStore = new AccountStore(path.join(tmpDir, 'accounts.json'));

  const visitedUrls = [];
  const fakePage = {
    async goto(url) {
      visitedUrls.push(url);
    },
    async screenshot() {
      return Buffer.from('fakejpeg');
    },
  };
  const fakeBrowser = {
    closed: false,
    async close() {
      this.closed = true;
    },
  };

  const script = [
    { name: 'checkVerificationEmail', args: { timeoutSeconds: 10 } },
    { name: 'selectDropdown', args: { elementId: 7, value: 'LinkedIn' } },
    { name: 'uploadFile', args: { elementId: 9 } },
    { name: 'done', args: { confirmationMessage: 'Thank you for applying to Acme!' } },
  ];
  let turn = 0;

  const result = await runWorkdayApplication({
    job: {
      company: 'Acme',
      title: 'Staff Engineer',
      url: 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Staff-Engineer',
    },
    profile: normalizeProfile({
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
    }),
    resumePath: path.join(tmpDir, 'resume.pdf'),
    deps: {
      accountStore,
      launchStealthBrowser: async () => ({ browser: fakeBrowser, page: fakePage }),
      detectBotChallenge: async () => ({ detected: false, provider: null }),
      mapInteractiveDom: async () => ({
        url: visitedUrls[visitedUrls.length - 1],
        title: 'Workday Apply',
        headings: ['Apply'],
        elements: [],
        errors: [],
        openListboxOptions: [],
        scrollY: 0,
        scrollHeight: 900,
        viewportHeight: 900,
        axTreeSummary: '',
      }),
      decideNextAction: async () => ({
        functionCalls: [script[turn++]],
        reasoningText: 'Proceeding with next step',
      }),
      executeBrowserTool: async (_page, toolName) => ({
        ok: true,
        detail: `Executed ${toolName}`,
      }),
      waitForVerificationEmail: async () => ({
        source: 'webhook',
        verificationLink: 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/verify?token=ok',
      }),
    },
  });

  assert.equal(result.status, 'submitted');
  assert.equal(result.steps, 4);
  assert.equal(result.confirmationMessage, 'Thank you for applying to Acme!');
  assert.equal(fakeBrowser.closed, true);
  assert.equal(visitedUrls.length, 2);
  assert.match(visitedUrls[1], /verify\?token=ok/);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('Express server serves /api/health, /api/webhooks/email, and validates /api/apply', async () => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const healthResp = await fetch(`${base}/api/health`);
    assert.equal(healthResp.status, 200);
    const health = await healthResp.json();
    assert.equal(health.status, 'ok');

    const webhookResp = await fetch(`${base}/api/webhooks/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'no-reply@acme.wd5.myworkdayjobs.com',
        subject: 'Verify your account',
        text: 'https://acme.wd5.myworkdayjobs.com/verify?token=123',
      }),
    });
    assert.equal(webhookResp.status, 200);
    const webhookData = await webhookResp.json();
    assert.equal(webhookData.received, true);

    const applyResp = await fetch(`${base}/api/apply`, { method: 'POST' });
    assert.equal(applyResp.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    clearWebhookInbox();
  }
});
