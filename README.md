# Browser AI Agent (Gemini + Stealth Playwright)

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

### Railway

1. Push the deployment changes to your GitHub repository, then in Railway choose
   **New Project -> Deploy from GitHub repo** and select this repository.
   Keep the service root at the repository root. Railway detects the `Dockerfile`;
   it installs the locked dependencies and matching Chromium, builds the React UI,
   and starts `yarn start`. Do not override it with `yarn dev`.
2. In the service's **Variables**, set:

   ```dotenv
   GEMINI_API_KEY=<your-key>
   NODE_ENV=production
   HOST=0.0.0.0
   PORT=3000
   HEADLESS=true
   DATA_DIR=/app/storage/data
   UPLOADS_DIR=/app/storage/uploads
   ACCOUNT_STORE_PATH=/app/storage/data/accounts.json
   ```

   Add `GEMINI_MODEL` if you use a particular model. Add `IMAP_*` variables if
   email verification is needed; set a strong `EMAIL_WEBHOOK_SECRET` before
   enabling inbound webhooks. Enter secrets in Railway, never in Git.
3. Attach one persistent **Volume** to the service at `/app/storage`.
   The server creates the data and uploads subdirectories at startup.
   This preserves uploaded resumes and tenant accounts across deployments.
   Do not mount over `/app`, which would hide the application files.
4. In deployment settings, set **Healthcheck Path** to `/api/health`, its
   timeout to `300` seconds, and restart policy to **On Failure**.
   Use **one replica** and keep service sleeping/serverless mode disabled:
   application runs and SSE subscribers are held in memory.
   Allocate at least 1 GB RAM for Chromium and monitor actual usage.
5. Deploy and check the build/deployment logs. A successful deployment marked
   **Unexposed service** does not yet have a public URL. Open the service's
   **Settings -> Networking -> Public Networking -> Generate Domain**, select
   target port `3000`, and copy the generated HTTPS URL. Open that URL to reach
   the UI. Verify `https://<your-domain>/api/health` returns `status: "ok"` and
   `geminiConfigured: true`, then test one application with your own resume.

#### Alternative: deploy a Docker image

Instead of connecting GitHub in step 1, publish the Docker image to GHCR or
Docker Hub, then deploy the image on Railway. Local containers are not directly
accessible to Railway; the image must be pushed to a registry first.

##### GitHub Container Registry (GHCR)

1. Create a [GitHub personal access token (classic)](https://github.com/settings/tokens)
   with an expiration and `write:packages` scope. Use the token, not your GitHub
   password, at Docker's password prompt. Never paste tokens into chat, source
   files, or commands that save them in shell history.

   ```sh
   docker login ghcr.io -u YOUR_GITHUB_USERNAME
   ```

   Pasted passwords are not displayed in the terminal; this is normal.
2. Build and push the image. Replace `your-github-username` with your lowercase
   GitHub username; GHCR image names must be lowercase.

   ```sh
   docker build --platform linux/amd64 -t ghcr.io/your-github-username/jobify-ai-agent:railway-v1 .
   docker push ghcr.io/your-github-username/jobify-ai-agent:railway-v1
   ```

   If you already built the image with `docker compose up --build -d`, use
   `docker images` to find its name and tag it instead of rebuilding. With the
   default project directory name, the commands are:

   ```sh
   docker tag workday-ai-agent-jobify-ai-agent ghcr.io/your-github-username/jobify-ai-agent:railway-v1
   docker push ghcr.io/your-github-username/jobify-ai-agent:railway-v1
   ```

   The running container name (`jobify-ai-agent`) is not the image name.
   A completed push prints the image tag and a `sha256` digest.
3. Choose the package visibility before deploying:
   - **Private:** Railway private-registry pulls require a **Pro plan**.
     Create a separate classic token with `read:packages` whose owner can access
     the package. In the Railway service's Docker image/source settings, select
     GHCR under **Registry Credentials** and enter that token. Railway handles
     the GHCR username automatically. Local Docker login does not authenticate
     Railway.
   - **Public:** only use this if the bundled source may be public and the image
     contains no secrets or personal data. On the GitHub package page, open
     **Package settings -> Danger Zone -> Change package visibility**, select
     **Public**, and confirm. GitHub does not allow a public package to become
     private again. Public pulls do not need registry credentials.
   - If your package must stay private and you do not have Railway Pro, use the
     GitHub-repository deployment option above rather than publishing the image.
4. In Railway choose **New Project -> Deploy Docker Image** and enter:

   ```text
   ghcr.io/your-github-username/jobify-ai-agent:railway-v1
   ```

   Then follow steps 2-5 in the Railway section for environment variables,
   the persistent volume, health checks, and generating the deployed URL.
   Leave the start-command override empty: the image already runs `yarn start`.

##### Docker Hub

Create a Docker Hub repository, replace `YOUR_USERNAME` with your Docker ID,
and build/push:

```sh
docker build --platform linux/amd64 -t YOUR_USERNAME/jobify-ai-agent:railway-v1 .
docker login
docker push YOUR_USERNAME/jobify-ai-agent:railway-v1
```

In Railway choose **New Project -> Deploy Docker Image** and enter
`YOUR_USERNAME/jobify-ai-agent:railway-v1`. For private pulls on Railway Pro,
configure Registry Credentials with your Docker ID and a read-enabled Docker Hub
access token. Follow steps 2-5 above for the remaining service configuration.

##### Troubleshooting and updates

- **`docker-credential-desktop` not found:** on Windows, open PowerShell and
  make Docker Desktop's credential helper available to that shell:

  ```powershell
  $env:Path += ';C:\Program Files\Docker\Docker\resources\bin'
  docker login ghcr.io -u YOUR_GITHUB_USERNAME
  ```

  If the helper is missing from that directory, repair Docker Desktop.
  Do not remove credential storage or save tokens as plaintext to bypass it.
- **GHCR push denied: token does not match expected scopes:** login can succeed
  without push permissions. Use a classic token with `write:packages`, run
  `docker logout ghcr.io`, log in again, and retry the push. Confirm the token
  belongs to the image namespace's owner and authorize organization SSO if
  required.
- **Railway cannot pull the image:** confirm the exact registry path and tag,
  then check package visibility. For private GHCR images, confirm Railway Pro
  and the service's valid `read:packages` registry token, save, and redeploy.
  Application variables such as `GEMINI_API_KEY` are not registry credentials.
- **Actions reports Unauthorized while linking Railway:** adding a secret only
  establishes that a value is present, not that Railway accepts it. For this
  workspace-token workflow, use `RAILWAY_API_TOKEN` under GitHub repository
  **Secrets**, not Variables. Create the token for the workspace that actually
  owns the target project, and confirm your account can access that project.
  Copy the complete token without surrounding quotes or whitespace; do not use
  a project token, GitHub PAT, Gemini key, or token name as its value.
  Replace a revoked or incorrectly copied token, then start a fresh workflow
  run. Check the printed Railway CLI version when investigating compatibility.
- **Deployment successful but no URL:** the service may still be unexposed.
  Generate a domain in Public Networking with target port `3000`.
- **Health check fails:** check deployment logs, `HOST=0.0.0.0`, and `PORT=3000`.
  Keep the domain target port consistent with the application port.
- **Credential exposed in chat or screenshots:** revoke/rotate it at its
  provider and update the relevant Railway variable or registry credential.
  Do not reuse the exposed value.

Use a new image tag for each update and update the service's image reference.
Do not publish the image publicly unless its bundled source code may be public;
secrets, resumes, and account data must never be included in an image.

##### Automatic deployment after pushing to main

The [GitHub Actions workflow](.github/workflows/deploy-railway.yml) currently
supports manual **Actions -> Build and deploy to Railway -> Run workflow** runs
on `main`. Uncomment its `push` trigger to deploy automatically after pushes to
`main`. Other branches cannot deploy production. It tests the app, builds and
pushes a Linux image, then requests
a Railway redeployment. Railway does not automatically detect GHCR pushes;
the workflow explicitly calls `railway redeploy`.

One-time setup:

1. In Railway's **Workspace settings -> Tokens**, create a **workspace token**
   for the workspace containing this project. In **GitHub repository -> Settings
   -> Secrets and variables -> Actions -> Secrets**, add it as
   `RAILWAY_API_TOKEN`. Workspace/account tokens use `RAILWAY_API_TOKEN`;
   production-scoped project tokens instead use `RAILWAY_TOKEN` and are not the
   authentication mode configured by this workflow.
   Never store tokens under GitHub Variables or include them in screenshots.
   Delete any old plaintext token variable, revoke exposed tokens, and remove
   the obsolete `RAILWAY_TOKEN` secret when switching to this setup.
2. Copy the Railway-provided `RAILWAY_PROJECT_ID`, `RAILWAY_ENVIRONMENT_ID`, and
   `RAILWAY_SERVICE_ID` for the deployed production service. Add each full ID as
   a GitHub Actions repository **Variable** with the same name.
   Railway injects these into its own builds/containers, not GitHub runners;
   copying them is a one-time setup. Use complete IDs, not shortened suffixes.
   The workflow authenticates and links the specified project/environment/service
   before building, so invalid credentials or an inaccessible target fail early.
3. Keep the Railway service's Docker image source set to
   `ghcr.io/<lowercase-github-owner>/jobify-ai-agent:railway-v1`.
   For this repository, that is
   `ghcr.io/kiran-kumarr/jobify-ai-agent:railway-v1`.
   With automation, **`railway-v1` is a rolling tag**, updated on every successful
   build. Each build also publishes an immutable `sha-<full-commit-sha>` tag
   for rollback. Do not switch Railway to a SHA tag if you want subsequent
   automated rolling-tag redeployments to pick up new images.
4. In the GitHub package's **Package settings -> Manage Actions access**, grant
   this repository **Write** access if it is not already allowed. The workflow
   uses GitHub's automatic `GITHUB_TOKEN` with `packages: write`; no personal
   GitHub push token needs to be stored as an Actions secret.
5. Preserve the package visibility and Railway pull credentials configured
   above. A workflow push does not make a private package public or remove the
   Railway Pro requirement for private pulls.
6. Commit and push the workflow and your changes to `main`. Check the Actions
   run, then the Railway deployment logs and your domain's `/api/health`.
   A green workflow confirms the redeploy request was accepted, not that the
   application finished rolling out successfully.

Deployments are serialized to avoid overlapping image pushes/redeploy requests.
Changes still restart the service and interrupt active in-memory applications;
avoid pushing to `main` during a live application. To roll back, set the Railway
image source to a previous build's `sha-<full-commit-sha>` tag and deploy it;
restore `railway-v1` when resuming automatic updates.

**Access protection is required before public use:** this app currently has no
user authentication. Do not expose an unprotected deployment containing resumes
or account credentials; put it behind an authenticated HTTPS gateway.
The health endpoint confirms startup, not Gemini availability or Chromium launch.
Active applications do not survive restarts/redeployments even with a volume;
wait for them to finish before deploying updates. Back up the volume and restrict
access to the project and its credentials.

Official references: [Dockerfiles](https://docs.railway.com/builds/dockerfiles),
[Private registries](https://docs.railway.com/builds/private-registries),
[Volumes](https://docs.railway.com/volumes),
[Railway redeploy CLI](https://docs.railway.com/cli/redeploy), and
[Railway documentation](https://docs.railway.com/).

## Running Tests

```bash
yarn test
```
