import { GoogleGenAI } from '@google/genai';
import { config, assertGeminiConfigured } from '../config.js';

let cachedClient = null;

export function getGeminiClient() {
  assertGeminiConfigured();
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({ apiKey: config.gemini.apiKey });
  }
  return cachedClient;
}

async function withRateLimitRetry(fn, { maxAttempts = 3, baseDelayMs = 2000 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.status || err?.code;
      const retryable = status === 429 || status === 503 || /429|RESOURCE_EXHAUSTED|UNAVAILABLE/i.test(String(err?.message || ''));
      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      const delay = baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

/**
 * Ask Gemini to parse resume content (either raw text or inline binary PDF)
 * into a structured JSON candidate profile.
 */
export async function parseResumeWithGemini({ text, fileBuffer, mimeType }) {
  const ai = getGeminiClient();

  const schemaPrompt = `Extract a complete, structured JSON candidate profile from this resume.
Return ONLY valid JSON matching this exact schema (use null or empty arrays when information is genuinely absent; infer reasonable targetRoles from job history/skills):
{
  "firstName": "string",
  "lastName": "string",
  "fullName": "string",
  "email": "string",
  "phone": "string",
  "phoneCountryCode": "+1",
  "location": {
    "addressLine1": "string or null",
    "city": "string or null",
    "state": "string or null",
    "postalCode": "string or null",
    "country": "string or null"
  },
  "links": {
    "linkedin": "string or null",
    "github": "string or null",
    "portfolio": "string or null"
  },
  "summary": "string",
  "yearsOfExperience": 0,
  "targetRoles": ["string"],
  "skills": ["string"],
  "workExperience": [
    {
      "company": "string",
      "title": "string",
      "location": "string or null",
      "startDate": "MM/YYYY",
      "endDate": "MM/YYYY or Present",
      "current": false,
      "description": "string"
    }
  ],
  "education": [
    {
      "school": "string",
      "degree": "string",
      "fieldOfStudy": "string",
      "startDate": "YYYY",
      "endDate": "YYYY",
      "gpa": "string or null"
    }
  ],
  "certifications": ["string"],
  "languages": ["string"],
  "workAuthorization": {
    "authorizedToWork": true,
    "requiresSponsorship": false
  }
}`;

  const parts = [];
  if (fileBuffer && mimeType === 'application/pdf') {
    parts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: fileBuffer.toString('base64'),
      },
    });
    parts.push({ text: schemaPrompt });
  } else {
    parts.push({ text: `${schemaPrompt}\n\n--- RESUME CONTENT ---\n${text}` });
  }

  const response = await withRateLimitRetry(() =>
    ai.models.generateContent({
      model: config.gemini.model,
      contents: [{ role: 'user', parts }],
      config: {
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    })
  );

  const rawText = response.text?.trim() || '{}';
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  return JSON.parse(cleaned);
}

/**
 * Single autonomous agent reasoning turn using Gemini multimodal input
 * (screenshot + accessibility tree + DOM map) and function calling.
 */
export async function decideNextAction({
  systemInstruction,
  observationText,
  screenshotBase64,
  historySummary,
  toolDeclarations,
}) {
  const ai = getGeminiClient();

  const userParts = [];
  if (screenshotBase64) {
    userParts.push({
      inlineData: {
        mimeType: 'image/jpeg',
        data: screenshotBase64,
      },
    });
  }

  userParts.push({
    text: `${historySummary ? `## Recent Action History\n${historySummary}\n\n` : ''}## Current Page Observation\n${observationText}\n\nDecide the single best next browser tool call to progress toward submitting this Workday job application.`,
  });

  const response = await withRateLimitRetry(() =>
    ai.models.generateContent({
      model: config.gemini.model,
      contents: [{ role: 'user', parts: userParts }],
      config: {
        systemInstruction,
        temperature: 0.2,
        tools: [{ functionDeclarations: toolDeclarations }],
        toolConfig: {
          functionCallingConfig: {
            mode: 'ANY',
          },
        },
      },
    })
  );

  const functionCalls = response.functionCalls || [];
  const parts = response.candidates?.[0]?.content?.parts || [];
  const reasoningText = parts
    .filter((p) => typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim();

  return {
    functionCalls,
    reasoningText,
  };
}

/**
 * Discover live Workday job URLs (myworkdayjobs.com) matching a parsed resume
 * using Gemini with Google Search grounding.
 */
export async function discoverWorkdayJobsWithGemini(profile, limit = 3) {
  const ai = getGeminiClient();
  const roles = (profile.targetRoles || []).slice(0, 3).join(', ') || 'Software Engineer';
  const skills = (profile.skills || []).slice(0, 8).join(', ');
  const location = [profile.location?.city, profile.location?.state, profile.location?.country]
    .filter(Boolean)
    .join(', ') || 'Remote';

  const prompt = `Search for currently open job postings hosted on Workday (myworkdayjobs.com) that match this candidate:
- Target roles: ${roles}
- Top skills: ${skills}
- Preferred location: ${location}

Find up to ${limit} real, direct Workday job posting URLs on *.myworkdayjobs.com (for example https://company.wd5.myworkdayjobs.com/en-US/External/job/...).
Return ONLY a JSON array of objects with fields: title, company, url, location. Do not invent URLs.`;

  const response = await ai.models.generateContent({
    model: config.gemini.model,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    config: {
      tools: [{ googleSearch: {} }],
      temperature: 0.1,
    },
  });

  const rawText = response.text || '[]';
  const jsonMatch = rawText.match(/\[[\s\S]*\]/);
  let parsed = [];
  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      parsed = [];
    }
  }

  // Also inspect grounding metadata chunks for verified myworkdayjobs.com URLs
  const groundingChunks =
    response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const groundedUrls = groundingChunks
    .map((c) => ({
      url: c.web?.uri || '',
      title: c.web?.title || 'Workday Job',
    }))
    .filter((item) => /myworkdayjobs\.com/i.test(item.url));

  const seen = new Set();
  const results = [];

  for (const item of parsed) {
    if (item?.url && /myworkdayjobs\.com/i.test(item.url) && !seen.has(item.url)) {
      seen.add(item.url);
      results.push({
        title: item.title || 'Workday Position',
        company: item.company || new URL(item.url).hostname.split('.')[0],
        url: item.url,
        location: item.location || location,
      });
    }
  }

  for (const item of groundedUrls) {
    if (!seen.has(item.url)) {
      seen.add(item.url);
      results.push({
        title: item.title,
        company: new URL(item.url).hostname.split('.')[0],
        url: item.url,
        location,
      });
    }
  }

  return results.slice(0, limit);
}
