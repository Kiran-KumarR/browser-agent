import { config } from '../config.js';
import { discoverWorkdayJobsWithGemini } from './geminiClient.js';

/**
 * Resolves the target Workday job URLs for an application run.
 * If the caller only provided a resume (no explicit URLs), uses Gemini with
 * Google Search grounding to discover matching myworkdayjobs.com postings.
 */
export async function resolveTargetJobs(profile, explicitUrls = [], { discoverFn = discoverWorkdayJobsWithGemini } = {}) {
  const cleanedExplicit = (Array.isArray(explicitUrls) ? explicitUrls : [explicitUrls])
    .map((u) => String(u || '').trim())
    .filter((u) => /^https?:\/\//i.test(u));

  if (cleanedExplicit.length > 0) {
    return cleanedExplicit.map((url) => {
      let company = 'Workday';
      try {
        company = new URL(url).hostname.split('.')[0];
      } catch {
        // keep default
      }
      return {
        title: 'Provided Workday Job',
        company,
        url,
        location: profile.location?.city || '',
      };
    });
  }

  return discoverFn(profile, config.browser.maxAutoDiscoverJobs);
}
