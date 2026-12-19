# Workday AI Agent (Gemini + Stealth Playwright)

An autonomous, deployment-ready AI agent that applies for Workday (`myworkdayjobs.com`) jobs using **Google Gemini** (`@google/genai`). **The only input it asks from you is your resume** (PDF, DOCX, or TXT).

Instead of brittle hardcoded selectors, the agent runs an **Observe → Reason → Act → Verify** loop on every step:
1. **Observe**: Captures the Accessibility Tree, Workday-aware interactive DOM map (`src/browser/domMapper.js`), visible validation errors, and a viewport screenshot.
2. **Reason**: Sends the multimodal state + candidate profile + per-tenant credentials to Gemini with function calling.
3. **Act**: Executes browser tools (`click`, `type`, `selectDropdown`, `uploadFile`, `scroll`, `wait`, `navigate`, `checkVerificationEmail`).
4. **Verify**: Inspects the updated page state, catches validation errors or stuck loops, and continues until the final confirmation screen appears.

## Critical Workday Edge Cases Handled

- **Per-Company Accounts & Email Verification**: Each company hosts an isolated Workday tenant (`*.wd*.myworkdayjobs.com`). `src/services/accountStore.js` generates strong Workday-compliant passwords and persists credentials per tenant. `src/services/emailVerifier.js` supports both **IMAP (`imapflow`)** and **inbound email webhooks** (`POST /api/webhooks/email` for Mailgun / Resend) to automatically open verification links or extract 6-digit OTPs.
- **Custom Dropdowns (`data-automation-id="multiselectInputContainer"`)**: `src/browser/domMapper.js` and `src/browser/actions.js` click custom dropdown triggers, type search queries into inner inputs, wait for the portal `[role="listbox"]` popup in the document root, and click the best-matching `[role="option"]`.
- **Stacked Authentication Dialogs**: Observations expose only the frontmost dialog and visible dropdown portals. Actions reject stale field IDs behind newly opened dialogs instead of repeatedly clicking covered inputs.
- **CAPTCHA & Bot Detection**: `src/browser/stealthBrowser.js` uses `playwright-extra` + `puppeteer-extra-plugin-stealth`, randomized per-keystroke typing delays, realistic browser context settings, and Cloudflare/reCAPTCHA/hCaptcha detection.

## Repository Structure

```text
workday-ai-agent/
├── Dockerfile                  # Production container with Playwright Chromium + Yarn 4
├── docker-compose.yml          # One-command local/VPS deployment
├── package.json                # Yarn 4 (packageManager: yarn@4.9.1)
├── .yarnrc.yml                 # nodeLinker: node-modules for Playwright & ESM compatibility
├── .env.example                # Gemini API key + optional IMAP/Webhook config
├── public/
│   └── index.html              # Single-input Web UI (asks ONLY for your resume)
├── src/
│   ├── config.js               # Environment configuration
│   ├── server.js               # Express API, SSE live progress stream, & email webhook
│   ├── cli.js                  # CLI runner (resume-only or explicit Workday URLs)
│   ├── agent/
│   │   ├── prompts.js          # Autonomous Workday agent system instructions
│   │   ├── tools.js            # Gemini Function Calling tool schemas
│   │   └── workdayAgent.js     # Observe -> Reason -> Act -> Verify loop
│   ├── browser/
│   │   ├── stealthBrowser.js   # playwright-extra + stealth plugin + challenge detector
│   │   ├── domMapper.js        # Accessibility Tree + Workday interactive DOM mapper
│   │   └── actions.js          # Human-paced click/type/selectDropdown/uploadFile tools
│   └── services/
│       ├── geminiClient.js     # @google/genai client (resume parsing, agent loop, job discovery)
│       ├── resumeParser.js     # PDF/DOCX/TXT extraction + structured profile normalization
│       ├── accountStore.js     # Per-tenant Workday account & password store
│       ├── emailVerifier.js    # IMAP (imapflow) + Mailgun/Resend webhook verification
│       └── jobDiscovery.js     # Gemini Search grounding for myworkdayjobs.com postings
└── tests/
    └── agent.test.js           # Unit & integration tests (node --test)
```

## Quick Start (Yarn 4)

1. **Install dependencies and Chromium**:
   ```bash
   corepack enable
   yarn install
   yarn browsers:install
   ```

2. **Configure your Gemini API key**:
   ```bash
   cp .env.example .env
   # Set GEMINI_API_KEY=... in .env
   # Optional: set IMAP_* or EMAIL_WEBHOOK_SECRET for automatic email verification
   ```

3. **Run the Web UI (Resume-Only)**:
   ```bash
   yarn start
   ```
   Open `http://localhost:3000` and drop your resume.

   For development, use `yarn dev` instead. It serves React source through Vite:
   JSX and CSS edits update automatically, and React Fast Refresh preserves UI
   state (including the active run and event stream) for compatible component
   edits. No manual rebuild or restart is needed. Backend edits automatically
   restart Node; these reset in-memory runs, so avoid backend edits during an
   application. Production still uses `yarn build:ui` followed by `yarn start`.

4. **Or run via CLI**:
   ```bash
   # Resume-only (auto-discovers matching Workday jobs via Gemini Search)
   yarn cli --resume ./my-resume.pdf

   # Or target specific Workday job URL(s)
   yarn cli --resume ./my-resume.pdf --url https://company.wd5.myworkdayjobs.com/en-US/Careers/job/...
   ```

## Deployment (Docker / Cloud Run / Railway / Fly.io)

```bash
docker compose up --build -d
```

For cloud platforms (Cloud Run, Railway, Fly.io, Render):
- Build directly from the included `Dockerfile` (allocating at least `1 GB` RAM for headless Chromium).
- Set `GEMINI_API_KEY` (and optional `IMAP_*` or `EMAIL_WEBHOOK_SECRET`) as environment secrets.
- If using Mailgun or Resend for email verification, point your inbound email webhook to `https://<your-domain>/api/webhooks/email` with header `x-webhook-secret: <EMAIL_WEBHOOK_SECRET>`.

## Running Tests

```bash
yarn test
```
