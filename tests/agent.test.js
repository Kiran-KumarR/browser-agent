import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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
import { formatObservationForGemini } from '../src/browser/domMapper.js';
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
