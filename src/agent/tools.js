import { Type } from '@google/genai';

/**
 * Gemini Function Calling tool declarations for the autonomous Workday agent.
 */
export const WORKDAY_AGENT_TOOLS = [
  {
    name: 'click',
    description:
      'Click an interactive element on the page by its numeric [id] from INTERACTIVE ELEMENTS.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        elementId: {
          type: Type.INTEGER,
          description: 'Numeric [id] of the element to click.',
        },
        reason: {
          type: Type.STRING,
          description: 'Brief reason for clicking this element.',
        },
      },
      required: ['elementId'],
    },
  },
  {
    name: 'type',
    description:
      'Type text into an input or textarea element using human-like randomized keystroke delays.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        elementId: {
          type: Type.INTEGER,
          description: 'Numeric [id] of the text field.',
        },
        text: {
          type: Type.STRING,
          description: 'Exact text to enter.',
        },
        clear: {
          type: Type.BOOLEAN,
          description: 'Whether to clear existing text before typing (default true).',
        },
        pressEnter: {
          type: Type.BOOLEAN,
          description: 'Whether to press Enter after typing.',
        },
      },
      required: ['elementId', 'text'],
    },
  },
  {
    name: 'selectDropdown',
    description:
      'Select an option from a Workday custom dropdown (including data-automation-id="multiselectInputContainer", [aria-haspopup="listbox"], or native <select>). Automatically opens the popup, types searchText if searchable, waits for [role="listbox"], and clicks the matching [role="option"].',
    parameters: {
      type: Type.OBJECT,
      properties: {
        elementId: {
          type: Type.INTEGER,
          description: 'Numeric [id] of the dropdown button or multiselectInputContainer.',
        },
        value: {
          type: Type.STRING,
          description: 'Option text to match and select.',
        },
        searchText: {
          type: Type.STRING,
          description: 'Optional shorter search query to type into searchable Workday dropdowns.',
        },
      },
      required: ['elementId', 'value'],
    },
  },
  {
    name: 'uploadFile',
    description:
      'Upload the candidate resume file into a file input or Workday resume dropzone/button.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        elementId: {
          type: Type.INTEGER,
          description: 'Optional numeric [id] of the file input or "Select files" button.',
        },
      },
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the page up or down to reveal more form fields or submit buttons.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        direction: {
          type: Type.STRING,
          enum: ['down', 'up'],
          description: 'Scroll direction.',
        },
        pixels: {
          type: Type.INTEGER,
          description: 'Pixels to scroll (default 550).',
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'pressKey',
    description: 'Press a keyboard key such as Enter, Escape, Tab, or ArrowDown.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: {
          type: Type.STRING,
          description: 'Playwright keyboard key name.',
        },
      },
      required: ['key'],
    },
  },
  {
    name: 'wait',
    description: 'Wait for page transitions, spinners, or Workday resume autofill parsing to finish.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        milliseconds: {
          type: Type.INTEGER,
          description: 'Milliseconds to wait (between 500 and 15000).',
        },
      },
      required: ['milliseconds'],
    },
  },
  {
    name: 'navigate',
    description: 'Navigate the browser to a specific URL (e.g., an email verification link).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: 'Destination http(s) URL.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'checkVerificationEmail',
    description:
      'Poll the configured IMAP inbox or inbound email webhook for a Workday account verification link or 6-digit OTP code, and automatically navigate to the verification link if found.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        timeoutSeconds: {
          type: Type.INTEGER,
          description: 'How many seconds to wait for the verification email (default 45).',
        },
      },
    },
  },
  {
    name: 'done',
    description:
      'Call ONLY when the Workday job application has been successfully submitted and you see a confirmation screen ("Application Submitted", "Thank you for applying", etc.).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirmationMessage: {
          type: Type.STRING,
          description: 'Confirmation text visible on the final page.',
        },
      },
      required: ['confirmationMessage'],
    },
  },
  {
    name: 'fail',
    description:
      'Call when the application cannot proceed (e.g., job closed/expired, unsolvable CAPTCHA, missing required email verification inbox).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: {
          type: Type.STRING,
          description: 'Clear explanation of why the application stopped.',
        },
      },
      required: ['reason'],
    },
  },
];
