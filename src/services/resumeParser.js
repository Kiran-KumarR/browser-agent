import fs from 'node:fs/promises';
import path from 'node:path';
import mammoth from 'mammoth';
import { config } from '../config.js';
import { parseResumeWithGemini } from './geminiClient.js';
import { inferCountryAndState, normalizeUrl } from './workdayProfileBuilder.js';

/**
 * Extracts raw text from PDF, DOCX, or TXT/MD resume files.
 */
export async function extractRawResumeText(filePath, mimeType = '') {
  const ext = path.extname(filePath).toLowerCase();
  const buffer = await fs.readFile(filePath);

  if (ext === '.pdf' || mimeType === 'application/pdf') {
    // Dynamic import avoids pdf-parse's debug self-test behavior in some Node builds
    const { default: pdfParse } = await import('pdf-parse/lib/pdf-parse.js');
    const parsed = await pdfParse(buffer);
    return {
      text: parsed.text || '',
      fileBuffer: buffer,
      mimeType: 'application/pdf',
    };
  }

  if (
    ext === '.docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: result.value || '',
      fileBuffer: buffer,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  return {
    text: buffer.toString('utf8'),
    fileBuffer: buffer,
    mimeType: 'text/plain',
  };
}

/**
 * Parses a resume file into a normalized candidate profile using Gemini.
 */
export async function parseResumeFile(filePath, mimeType = '', { parserFn = parseResumeWithGemini } = {}) {
  const extracted = await extractRawResumeText(filePath, mimeType);
  const profile = await parserFn(extracted);

  const normalized = normalizeProfile(profile);
  return {
    profile: normalized,
    rawText: extracted.text,
    resumePath: path.resolve(filePath),
  };
}

export function normalizeProfile(raw = {}) {
  const fullName =
    raw.fullName || [raw.firstName, raw.lastName].filter(Boolean).join(' ').trim() || 'Candidate';
  const nameParts = fullName.split(/\s+/);
  const firstName = raw.firstName || nameParts[0] || 'Candidate';
  const lastName = raw.lastName || nameParts.slice(1).join(' ') || 'Applicant';

  const email = config.email.applicantEmailOverride || raw.email || '';
  const phoneCountryCode = raw.phoneCountryCode || '+1';
  const { country, state } = inferCountryAndState(raw.location || {}, phoneCountryCode);

  return {
    firstName,
    lastName,
    fullName,
    email,
    phone: raw.phone || '',
    phoneCountryCode,
    location: {
      addressLine1: raw.location?.addressLine1 || '',
      city: raw.location?.city || '',
      state,
      postalCode: raw.location?.postalCode || '',
      country,
    },
    links: {
      linkedin: normalizeUrl(raw.links?.linkedin, 'linkedin'),
      github: normalizeUrl(raw.links?.github, 'github'),
      portfolio: normalizeUrl(raw.links?.portfolio, 'portfolio'),
    },
    summary: raw.summary || '',
    yearsOfExperience: Number.isFinite(Number(raw.yearsOfExperience))
      ? Number(raw.yearsOfExperience)
      : 0,
    targetRoles: Array.isArray(raw.targetRoles) ? raw.targetRoles : [],
    skills: Array.isArray(raw.skills) ? raw.skills : [],
    workExperience: Array.isArray(raw.workExperience) ? raw.workExperience : [],
    education: Array.isArray(raw.education) ? raw.education : [],
    certifications: Array.isArray(raw.certifications) ? raw.certifications : [],
    languages:
      Array.isArray(raw.languages) && raw.languages.length > 0 ? raw.languages : ['English'],
    workAuthorization: {
      authorizedToWork: raw.workAuthorization?.authorizedToWork ?? true,
      requiresSponsorship: raw.workAuthorization?.requiresSponsorship ?? false,
    },
  };
}
