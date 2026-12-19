/**
 * Transforms a normalized candidate profile (parsed from a resume) into
 * the complete 5-step Workday application input payload.
 */

const INDIA_STATE_MAP = {
  KA: 'Karnataka',
  MH: 'Maharashtra',
  DL: 'Delhi',
  TN: 'Tamil Nadu',
  TS: 'Telangana',
  TG: 'Telangana',
  AP: 'Andhra Pradesh',
  WB: 'West Bengal',
  GJ: 'Gujarat',
  RJ: 'Rajasthan',
  UP: 'Uttar Pradesh',
  KL: 'Kerala',
  HR: 'Haryana',
  PB: 'Punjab',
  MP: 'Madhya Pradesh',
};

const COUNTRY_BY_PHONE_CODE = {
  '+91': 'India',
  '+1': 'United States',
  '+44': 'United Kingdom',
  '+61': 'Australia',
  '+49': 'Germany',
  '+65': 'Singapore',
  '+971': 'United Arab Emirates',
};

export function normalizeUrl(raw, kind) {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (/^https?:\/\//i.test(val)) return val;
  if (kind === 'linkedin') {
    const slug = val.replace(/^(www\.)?(linkedin\.com\/in\/|linkedin\/)/i, '').replace(/^\/+/, '');
    return slug ? `https://www.linkedin.com/in/${slug}` : '';
  }
  if (kind === 'github') {
    const slug = val.replace(/^(www\.)?(github\.com\/|github\/)/i, '').replace(/^\/+/, '');
    return slug ? `https://github.com/${slug}` : '';
  }
  return `https://${val}`;
}

export function inferCountryAndState(location = {}, phoneCountryCode = '') {
  const rawState = String(location.state || '').trim();
  const upperState = rawState.toUpperCase();
  const city = String(location.city || '').trim();

  let country = String(location.country || '').trim();
  let state = rawState;

  const looksIndian =
    phoneCountryCode === '+91' ||
    Boolean(INDIA_STATE_MAP[upperState]) ||
    /bengaluru|bangalore|mumbai|hyderabad|chennai|pune|delhi|noida|gurgaon|gurugram|kolkata/i.test(city);

  if (looksIndian) {
    country = 'India';
    if (INDIA_STATE_MAP[upperState]) {
      state = INDIA_STATE_MAP[upperState];
    }
  } else if (!country && COUNTRY_BY_PHONE_CODE[phoneCountryCode]) {
    country = COUNTRY_BY_PHONE_CODE[phoneCountryCode];
  } else if (!country) {
    country = 'United States';
  }

  return { country, state };
}

export function buildWorkdayInput(profile, { resumePath = '' } = {}) {
  const phoneCountryCode = profile.phoneCountryCode || '+1';
  const { country, state } = inferCountryAndState(profile.location, phoneCountryCode);

  const linkedin = normalizeUrl(profile.links?.linkedin, 'linkedin');
  const github = normalizeUrl(profile.links?.github, 'github');
  const portfolio = normalizeUrl(profile.links?.portfolio, 'portfolio');

  return {
    myInformation: {
      legalFirstName: profile.firstName || '',
      legalLastName: profile.lastName || '',
      email: profile.email || '',
      phoneDeviceType: 'Mobile',
      phoneCountryCode,
      phoneNumber: String(profile.phone || '').replace(/[^\d]/g, ''),
      addressLine1: profile.location?.addressLine1 || '',
      city: profile.location?.city || '',
      state,
      postalCode: profile.location?.postalCode || '',
      country,
      howDidYouHearAboutUs: 'Company Website',
      previouslyWorkedForCompany: false,
    },
    myExperience: {
      resumePath,
      workExperience: profile.workExperience || [],
      education: profile.education || [],
      skills: profile.skills || [],
      languages:
        Array.isArray(profile.languages) && profile.languages.length > 0
          ? profile.languages
          : ['English'],
      websites: [linkedin, github, portfolio].filter(Boolean),
      linkedin,
      github,
      portfolio,
    },
    applicationQuestions: {
      authorizedToWork: profile.workAuthorization?.authorizedToWork ?? true,
      requiresSponsorship: profile.workAuthorization?.requiresSponsorship ?? false,
      yearsOfExperience: profile.yearsOfExperience ?? 0,
      targetRoles: profile.targetRoles || [],
      willingToRelocate: true,
      noticePeriod: '30 days',
    },
    voluntaryDisclosures: {
      gender: 'Decline to Self-Identify',
      ethnicity: 'Decline to Self-Identify',
      veteranStatus: 'I am not a protected veteran',
      disabilityStatus: 'I do not want to answer',
      acceptTermsAndConditions: true,
    },
  };
}
