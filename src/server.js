import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { config } from './config.js';
import { parseResumeFile } from './services/resumeParser.js';
import { resolveTargetJobs } from './services/jobDiscovery.js';
import { pushWebhookEmail, isEmailVerificationConfigured } from './services/emailVerifier.js';
import { runWorkdayApplication } from './agent/workdayAgent.js';

// In-memory run registry with SSE subscribers
const runs = new Map();

function emitRunEvent(runId, event) {
  const run = runs.get(runId);
  if (!run) return;

  const enriched = { ...event, timestamp: new Date().toISOString() };
  // Keep lightweight event log (strip large screenshots from history array)
  const { screenshotBase64, ...logSafe } = enriched;
  run.events.push(logSafe);
  if (screenshotBase64) {
    run.latestScreenshot = screenshotBase64;
  }

  for (const res of run.subscribers) {
    res.write(`data: ${JSON.stringify(enriched)}\n\n`);
  }
}

export function createApp({ frontendMiddleware } = {}) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  const upload = multer({
    dest: config.storage.uploadsDir,
    limits: { fileSize: 15 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const allowed = /\.(pdf|docx|txt|md)$/i;
      if (allowed.test(file.originalname)) {
        cb(null, true);
      } else {
        cb(new Error('Only PDF, DOCX, TXT, or MD resume files are supported.'));
      }
    },
  });

  // Serve the resume-only frontend
  if (frontendMiddleware) {
    app.use(frontendMiddleware);
  } else {
    app.use(express.static(path.join(config.rootDir, 'public')));
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      geminiConfigured: Boolean(
        config.gemini.apiKey && config.gemini.apiKey !== 'your_gemini_api_key_here'
      ),
      model: config.gemini.model,
      emailVerification: isEmailVerificationConfigured(),
    });
  });

  /**
   * Primary endpoint: requires ONLY a `resume` file upload.
   * Optionally accepts `jobUrls` (JSON array or newline-separated string) for API/CLI callers;
   * when omitted, Gemini auto-discovers matching Workday jobs from the parsed resume.
   */
  app.post('/api/apply', upload.single('resume'), async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload your resume file (PDF, DOCX, or TXT).' });
    }

    const runId = crypto.randomUUID();
    // Sanitize filename (strip special characters/spaces) so Workday upload never rejects it
    const safeExt = (path.extname(req.file.originalname) || '.pdf').toLowerCase().replace(/[^.a-z0-9]/g, '');
    const safeBase = path
      .basename(req.file.originalname, path.extname(req.file.originalname))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'resume';
    const finalResumePath = path.join(
      config.storage.uploadsDir,
      `${safeBase}-${runId.slice(0, 8)}${safeExt || '.pdf'}`
    );
    await fs.rename(req.file.path, finalResumePath);

    let explicitUrls = [];
    if (req.body?.jobUrls) {
      try {
        const parsed = JSON.parse(req.body.jobUrls);
        explicitUrls = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        explicitUrls = String(req.body.jobUrls)
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const runRecord = {
      id: runId,
      status: 'running',
      resumeName: req.file.originalname,
      profile: null,
      jobs: [],
      results: [],
      events: [],
      latestScreenshot: null,
      subscribers: new Set(),
      createdAt: new Date().toISOString(),
    };
    runs.set(runId, runRecord);

    res.status(202).json({
      runId,
      streamUrl: `/api/runs/${runId}/stream`,
      statusUrl: `/api/runs/${runId}`,
    });

    // Run autonomous pipeline asynchronously
    (async () => {
      try {
        emitRunEvent(runId, {
          type: 'status',
          stage: 'parsing',
          message: `Parsing ${req.file.originalname} with Gemini (${config.gemini.model})...`,
        });

        const { profile, resumePath } = await parseResumeFile(finalResumePath, req.file.mimetype);
        runRecord.profile = profile;

        emitRunEvent(runId, {
          type: 'profile',
          profile,
          message: `Extracted profile for ${profile.fullName} (${profile.email || 'no email found'})`,
        });

        emitRunEvent(runId, {
          type: 'status',
          stage: 'discovering',
          message:
            explicitUrls.length > 0
              ? `Preparing ${explicitUrls.length} Workday job URL(s)...`
              : 'Discovering matching Workday (myworkdayjobs.com) openings from your resume...',
        });

        const jobs = await resolveTargetJobs(profile, explicitUrls);
        runRecord.jobs = jobs;

        if (!jobs.length) {
          runRecord.status = 'completed';
          emitRunEvent(runId, {
            type: 'completed',
            status: 'completed',
            results: [],
            message: 'No matching Workday job openings were found for this run.',
          });
          return;
        }

        emitRunEvent(runId, {
          type: 'jobs',
          jobs,
          message: `Queued ${jobs.length} Workday job(s) for autonomous application.`,
        });

        for (const job of jobs) {
          const result = await runWorkdayApplication({
            job,
            profile,
            resumePath,
            onEvent: (evt) => emitRunEvent(runId, evt),
          });
          runRecord.results.push(result);
        }

        runRecord.status = 'completed';
        emitRunEvent(runId, {
          type: 'completed',
          status: 'completed',
          results: runRecord.results,
          message: `Finished processing ${jobs.length} Workday application(s).`,
        });
      } catch (err) {
        runRecord.status = 'error';
        emitRunEvent(runId, {
          type: 'error',
          message: err.message || 'Unexpected error during application run.',
        });
      }
    })();
  });

  app.get('/api/runs/:id', (req, res) => {
    const run = runs.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const { subscribers, ...publicRun } = run;
    res.json(publicRun);
  });

  app.get('/api/runs/:id/stream', (req, res) => {
    const run = runs.get(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    // Replay past events to late-joining clients
    for (const evt of run.events) {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }

    run.subscribers.add(res);
    req.on('close', () => {
      run.subscribers.delete(res);
    });
  });

  /**
   * Inbound email webhook for Mailgun, Resend, or custom SMTP-to-HTTP forwarders
   * so Workday per-tenant email verification links are captured automatically.
   */
  app.post('/api/webhooks/email', (req, res) => {
    if (config.email.webhookSecret) {
      const provided =
        req.headers['x-webhook-secret'] ||
        req.query.secret ||
        req.body?.secret ||
        '';
      if (provided !== config.email.webhookSecret) {
        return res.status(401).json({ error: 'Invalid webhook secret' });
      }
    }

    // Resend wraps email payload in req.body.data; Mailgun posts top-level fields
    const payload = req.body?.data && typeof req.body.data === 'object' ? req.body.data : req.body;
    const saved = pushWebhookEmail(payload || {});
    res.status(200).json({ received: true, id: saved.id });
  });

  // Error handler for multer / validation errors
  app.use((err, _req, res, _next) => {
    res.status(400).json({ error: err.message || 'Bad request' });
  });

  return app;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isMain) {
  await fs.mkdir(config.storage.uploadsDir, { recursive: true });
  await fs.mkdir(config.storage.dataDir, { recursive: true });

  const app = createApp();
  app.listen(config.port, config.host, () => {
    console.log(`Workday AI Agent running at http://${config.host}:${config.port}`);
  });
}
