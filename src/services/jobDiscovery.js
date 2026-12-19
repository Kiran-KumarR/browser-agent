import { config } from '../config.js';
import { discoverWorkdayJobsWithGemini } from './geminiClient.js';

/**
 * Extracts clean myworkdayjobs.com job URLs from DuckDuckGo HTML search results.
 * Used as a zero-quota fallback when Gemini Google Search Grounding is unavailable
 * or hits a free-tier 429 RESOURCE_EXHAUSTED quota limit.
 */
export function extractWorkdayUrlsFromSearchHtml(html, limit = 3) {
  const seen = new Set();
  const results = [];

  const encodedMatches = html.match(/uddg=([^&"']+)/gi) || [];
  const directMatches = html.match(/https?:\/\/[a-z0-9.-]+\.myworkdayjobs\.com[^\s"'<>)]+/gi) || [];

  const candidates = [];
  for (const m of encodedMatches) {
    try {
      const decoded = decodeURIComponent(m.slice(5));
      if (/myworkdayjobs\.com/i.test(decoded)) {
        candidates.push(decoded);
      }
    } catch {
      // ignore malformed URI component
    }
  }
  candidates.push(...directMatches);

  for (const rawUrl of candidates) {
    try {
      const parsed = new URL(rawUrl);
      if (!/myworkdayjobs\.com$/i.test(parsed.hostname)) continue;
      const cleanUrl = `${parsed.origin}${parsed.pathname}`;
      if (seen.has(cleanUrl)) continue;
      seen.add(cleanUrl);
      results.push({
        title:
          parsed.pathname.split('/').filter(Boolean).pop()?.replace(/[-_]/g, ' ') ||
          'Workday Position',
        company: parsed.hostname.split('.')[0],
        url: cleanUrl,
        location: '',
      });
      if (results.length >= limit) break;
    } catch {
      // skip invalid URL
    }
  }

  return results;
}

export async function discoverWorkdayJobsViaWebSearch(profile, limit = 3) {
  const role = (profile.targetRoles || [])[0] || 'Software Engineer';
  const city = profile.location?.city || '';
  const query = `site:myworkdayjobs.com/en-US/ "${role}" ${city}`.trim();
  const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  const resp = await fetch(searchUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  return extractWorkdayUrlsFromSearchHtml(html, limit);
}

/**
 * Resolves the target Workday job URLs for an application run.
 * 1. Uses explicit URLs if provided by the user.
 * 2. Otherwise tries Gemini Search Grounding and automatically falls back to
 *    zero-quota DuckDuckGo `site:myworkdayjobs.com` search on 429/quota errors.
 */
export async function resolveTargetJobs(
  profile,
  explicitUrls = [],
  {
    discoverFn = discoverWorkdayJobsWithGemini,
    fallbackDiscoverFn = discoverWorkdayJobsViaWebSearch,
  } = {}
) {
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

  const limit = config.browser.maxAutoDiscoverJobs;
  try {
    const geminiJobs = await discoverFn(profile, limit);
    if (geminiJobs.length > 0) return geminiJobs;
  } catch {
    // Fall through to zero-quota web search fallback on 429 / quota / network errors
  }

  return fallbackDiscoverFn(profile, limit).catch(() => []);
}
