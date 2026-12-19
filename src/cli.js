import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { parseResumeFile } from './services/resumeParser.js';
import { resolveTargetJobs } from './services/jobDiscovery.js';
import { runWorkdayApplication } from './agent/workdayAgent.js';

function parseArgs(argv) {
  const args = { resume: '', urls: [] };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if ((token === '--resume' || token === '-r') && argv[i + 1]) {
      args.resume = argv[++i];
    } else if ((token === '--url' || token === '-u') && argv[i + 1]) {
      args.urls.push(argv[++i]);
    }
  }
  return args;
}

async function main() {
  const { resume, urls } = parseArgs(process.argv);
  const selectedResume =
    resume || (fs.existsSync(config.storage.defaultResumePath) ? config.storage.defaultResumePath : '');
  if (!selectedResume) {
    console.error('Usage: yarn cli --resume <path-to-resume.pdf|docx|txt> [--url <workday-job-url>]');
    process.exit(1);
  }

  const resolvedPath = path.resolve(selectedResume);
  console.log(`[1/3] Parsing resume: ${resolvedPath}`);
  const { profile, resumePath } = await parseResumeFile(resolvedPath);
  console.log(`      Candidate: ${profile.fullName} <${profile.email}>`);
  console.log(`      Target Roles: ${(profile.targetRoles || []).join(', ') || 'Auto'}`);

  console.log('[2/3] Resolving Workday job URL(s)...');
  const jobs = await resolveTargetJobs(profile, urls);
  if (!jobs.length) {
    console.error('No Workday jobs found. Try passing --url https://<company>.wd5.myworkdayjobs.com/...');
    process.exit(1);
  }

  console.log(`[3/3] Starting autonomous Workday agent for ${jobs.length} job(s)...`);
  for (const job of jobs) {
    console.log(`\n--- Applying: ${job.title} @ ${job.company} (${job.url}) ---`);
    const result = await runWorkdayApplication({
      job,
      profile,
      resumePath,
      onEvent: (evt) => {
        if (evt.type === 'action') {
          console.log(`  [Step ${evt.step}] ${evt.tool}(${JSON.stringify(evt.args)})`);
        } else if (evt.type === 'result') {
          console.log(`           -> ${evt.ok ? 'OK' : 'ERR'}: ${evt.detail}`);
        } else if (evt.type === 'status' || evt.type === 'warning') {
          console.log(`  [Info] ${evt.message}`);
        }
      },
    });
    console.log(`Result: ${result.status.toUpperCase()} (${result.confirmationMessage || result.reason || ''})`);
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
