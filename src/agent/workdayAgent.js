import { config } from '../config.js';
import { decideNextAction } from '../services/geminiClient.js';
import { waitForVerificationEmail } from '../services/emailVerifier.js';
import { AccountStore, extractTenantKey } from '../services/accountStore.js';
import { launchStealthBrowser, detectBotChallenge, humanDelay } from '../browser/stealthBrowser.js';
import { mapInteractiveDom, formatObservationForGemini } from '../browser/domMapper.js';
import { executeBrowserTool } from '../browser/actions.js';
import { WORKDAY_AGENT_TOOLS } from './tools.js';
import { buildSystemPrompt } from './prompts.js';

/**
 * Autonomous Observe -> Reason -> Act -> Verify Workday application agent.
 * Accepts optional dependency injections for deterministic unit/integration testing.
 */
export async function runWorkdayApplication({
  job,
  profile,
  resumePath,
  onEvent = () => {},
  maxSteps = config.browser.maxSteps,
  deps = {},
}) {
  const accountStore = deps.accountStore || new AccountStore();
  const browserLauncher = deps.launchStealthBrowser || launchStealthBrowser;
  const actionDecider = deps.decideNextAction || decideNextAction;
  const domMapper = deps.mapInteractiveDom || mapInteractiveDom;
  const toolExecutor = deps.executeBrowserTool || executeBrowserTool;
  const emailWaiter = deps.waitForVerificationEmail || waitForVerificationEmail;
  const challengeDetector = deps.detectBotChallenge || detectBotChallenge;

  const applicantEmail = profile.email || config.email.applicantEmailOverride;
  if (!applicantEmail) {
    throw new Error(
      'No email address found in resume and APPLICANT_EMAIL_OVERRIDE is not set.'
    );
  }

  const tenantKey = extractTenantKey(job.url);
  const account = await accountStore.getOrCreateAccount(job.url, applicantEmail);
  const systemInstruction = buildSystemPrompt({ profile, account, job, resumePath });

  onEvent({
    type: 'status',
    jobUrl: job.url,
    tenantKey,
    message: `Launching stealth browser for ${job.company} (${tenantKey})`,
  });

  const { browser, page } = await browserLauncher();
  const history = [];
  const runStartTime = Date.now();
  let lastActionSignature = '';
  let repeatCount = 0;

  try {
    await page.goto(job.url, { waitUntil: 'domcontentloaded' });
    await humanDelay(600, 1200);

    for (let step = 1; step <= maxSteps; step += 1) {
      // 1. OBSERVE
      const challenge = await challengeDetector(page);
      if (challenge.detected) {
        onEvent({
          type: 'warning',
          step,
          message: `Bot challenge detected (${challenge.provider}). Waiting briefly before retrying...`,
        });
        await new Promise((r) => setTimeout(r, 5000));
      }

      const observation = await domMapper(page);
      const observationText = formatObservationForGemini(observation);

      let screenshotBase64 = '';
      try {
        const buf = await page.screenshot({ type: 'jpeg', quality: 65, fullPage: false });
        screenshotBase64 = buf.toString('base64');
      } catch {
        // Non-fatal if page is mid-navigation
      }

      onEvent({
        type: 'observation',
        step,
        url: observation.url,
        title: observation.title,
        errors: observation.errors,
        screenshotBase64,
      });

      const historySummary = history
        .slice(-10)
        .map(
          (h) =>
            `Step ${h.step}: ${h.tool}(${JSON.stringify(h.args)}) -> ${h.ok ? 'OK' : 'ERR'}: ${h.detail}`
        )
        .join('\n');

      // 2. REASON (Gemini multimodal function calling)
      const { functionCalls, reasoningText } = await actionDecider({
        systemInstruction,
        observationText,
        screenshotBase64,
        historySummary,
        toolDeclarations: WORKDAY_AGENT_TOOLS,
      });

      if (!functionCalls || functionCalls.length === 0) {
        history.push({
          step,
          tool: 'none',
          args: {},
          ok: false,
          detail: reasoningText || 'Model returned no tool call',
        });
        continue;
      }

      const call = functionCalls[0];
      const toolName = call.name;
      const toolArgs = call.args || {};

      onEvent({
        type: 'action',
        step,
        tool: toolName,
        args: toolArgs,
        reasoning: reasoningText,
      });

      // Terminal tools
      if (toolName === 'done') {
        await accountStore.markAccountState(job.url, applicantEmail, { registered: true });
        const result = {
          status: 'submitted',
          job,
          steps: step,
          confirmationMessage: toolArgs.confirmationMessage || 'Application submitted.',
          history,
        };
        onEvent({ type: 'done', ...result });
        return result;
      }

      if (toolName === 'fail') {
        const result = {
          status: 'failed',
          job,
          steps: step,
          reason: toolArgs.reason || 'Agent reported failure.',
          history,
        };
        onEvent({ type: 'failed', ...result });
        return result;
      }

      // Stuck-loop guard
      const signature = `${toolName}:${JSON.stringify(toolArgs)}`;
      if (signature === lastActionSignature) {
        repeatCount += 1;
        if (repeatCount >= 4) {
          const result = {
            status: 'failed',
            job,
            steps: step,
            reason: `Agent stuck repeating ${signature} without page progress.`,
            history,
          };
          onEvent({ type: 'failed', ...result });
          return result;
        }
      } else {
        lastActionSignature = signature;
        repeatCount = 0;
      }

      // 3. ACT
      let outcome;
      if (toolName === 'checkVerificationEmail') {
        const timeoutMs = Math.min(Math.max((Number(toolArgs.timeoutSeconds) || 45) * 1000, 5000), 120_000);
        onEvent({
          type: 'status',
          step,
          message: `Checking IMAP / webhook inbox for ${tenantKey} verification email...`,
        });

        const emailHit = await emailWaiter({
          tenantHost: tenantKey,
          sinceTimestamp: runStartTime - 60_000,
          timeoutMs,
        });

        if (!emailHit) {
          outcome = {
            ok: false,
            detail:
              'No Workday verification email received within timeout. Ensure IMAP or /api/webhooks/email is configured.',
          };
        } else if (emailHit.verificationLink) {
          await page.goto(emailHit.verificationLink, { waitUntil: 'domcontentloaded' });
          await accountStore.markAccountState(job.url, applicantEmail, {
            registered: true,
            verified: true,
          });
          outcome = {
            ok: true,
            detail: `Opened verification link from ${emailHit.source}: ${emailHit.verificationLink}`,
          };
        } else if (emailHit.otpCode) {
          outcome = {
            ok: true,
            detail: `Found verification OTP code from ${emailHit.source}: ${emailHit.otpCode}`,
          };
        } else {
          outcome = { ok: false, detail: 'Verification email found but contained no link or OTP.' };
        }
      } else {
        try {
          outcome = await toolExecutor(page, toolName, toolArgs, { resumePath, profile, account });
        } catch (err) {
          outcome = { ok: false, detail: `Tool execution error: ${err.message}` };
        }
      }

      // 4. VERIFY (record outcome and detect new validation errors on next loop)
      history.push({
        step,
        tool: toolName,
        args: toolArgs,
        ok: outcome.ok,
        detail: outcome.detail,
      });

      onEvent({
        type: 'result',
        step,
        tool: toolName,
        ok: outcome.ok,
        detail: outcome.detail,
      });
    }

    const timeoutResult = {
      status: 'failed',
      job,
      steps: maxSteps,
      reason: `Reached maximum autonomous steps (${maxSteps}) without seeing final submission confirmation.`,
      history,
    };
    onEvent({ type: 'failed', ...timeoutResult });
    return timeoutResult;
  } finally {
    await browser.close().catch(() => {});
  }
}
