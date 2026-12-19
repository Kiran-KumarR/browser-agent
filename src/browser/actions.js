import { config } from '../config.js';
import { humanDelay, randomInt } from './stealthBrowser.js';
import { markActiveInteractionScope } from './interactionScope.js';

async function getLocatorByAgentId(page, elementId) {
  if (!Number.isInteger(Number(elementId)) || Number(elementId) < 1) {
    throw new Error('A positive integer elementId from the latest observation is required.');
  }
  await page.evaluate(markActiveInteractionScope);
  const locator = page.locator(`[data-agent-id="${Number(elementId)}"]`).first();
  if (await locator.count() === 0) {
    throw new Error(`Element [${elementId}] is stale or blocked by the active dialog. Use a fresh observation and target the frontmost dialog.`);
  }
  return locator;
}

/**
 * Types text with randomized per-keystroke delays to avoid bot detection.
 */
async function typeHuman(page, locator, text, { clear = true } = {}) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.click({ timeout: 10_000 });
  await humanDelay(120, 280);

  if (clear) {
    await page.keyboard.press('Control+A').catch(() => {});
    await page.keyboard.press('Backspace').catch(() => {});
  }

  const str = String(text);
  for (const ch of str) {
    await page.keyboard.type(ch, {
      delay: randomInt(config.browser.typingDelayMinMs, config.browser.typingDelayMaxMs),
    });
  }
}

/**
 * Handles Workday's custom dropdowns:
 *   1. `data-automation-id="multiselectInputContainer"` (searchable pill pickers)
 *   2. Custom `[aria-haspopup="listbox"]` / `role="combobox"` buttons that render a
 *      `[role="listbox"]` popup in the document root (`document.body`)
 *   3. Native `<select>` elements as fallback
 */
export async function executeSelectDropdown(page, { elementId, value, searchText }) {
  const locator = await getLocatorByAgentId(page, elementId);
  await locator.waitFor({ state: 'attached', timeout: 10_000 });
  await locator.scrollIntoViewIfNeeded().catch(() => {});

  const meta = await locator.evaluate((el) => ({
    tag: el.tagName.toLowerCase(),
    automationId: el.getAttribute('data-automation-id') || '',
    hasInnerInput: Boolean(el.querySelector('input')),
  }));

  // Case 1: Standard HTML <select>
  if (meta.tag === 'select') {
    try {
      await locator.selectOption({ label: value });
      return { ok: true, detail: `Selected native <select> option "${value}"` };
    } catch {
      await locator.selectOption(value);
      return { ok: true, detail: `Selected native <select> value "${value}"` };
    }
  }

  // Case 2: Workday custom dropdown / multiselectInputContainer
  await locator.click({ timeout: 10_000 });
  await humanDelay(250, 500);

  const query = searchText || value;
  if (meta.automationId === 'multiselectInputContainer' || meta.hasInnerInput || meta.tag === 'input') {
    const innerInput =
      meta.tag === 'input' ? locator : locator.locator('input').first();
    const inputCount = await innerInput.count();
    if (inputCount > 0) {
      await innerInput.click().catch(() => {});
      await typeHuman(page, innerInput, query, { clear: true });
      // Workday searchable multiselect often requires pressing Enter to fetch results
      await page.keyboard.press('Enter').catch(() => {});
      await humanDelay(450, 850);
    }
  }

  // Wait for Workday's portal popup `[role="listbox"]` to appear in document root
  const listbox = page.locator('[role="listbox"]').last();
  await listbox.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});

  const options = page.locator('[role="listbox"] [role="option"]');
  const optionCount = await options.count();

  if (optionCount === 0) {
    // Some Workday dropdowns render options inside [data-automation-id="promptOption"]
    const promptOptions = page.locator('[data-automation-id="promptOption"]');
    const promptCount = await promptOptions.count();
    if (promptCount > 0) {
      const matched = await clickBestMatchingOption(promptOptions, value);
      if (matched) {
        return { ok: true, detail: `Selected Workday promptOption "${matched}"` };
      }
    }
    return {
      ok: false,
      detail: `Dropdown opened for element [${elementId}], but no [role="option"] items rendered for "${value}".`,
    };
  }

  const matchedText = await clickBestMatchingOption(options, value);
  if (!matchedText) {
    const visibleOptions = [];
    for (let i = 0; i < Math.min(optionCount, 20); i += 1) {
      const txt = ((await options.nth(i).innerText().catch(() => '')) || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (txt) visibleOptions.push(txt);
    }
    await page.keyboard.press('Escape').catch(() => {});
    return {
      ok: false,
      detail: `No dropdown option matched "${value}" among ${optionCount} visible options. Available options: ${visibleOptions.join(', ')}`,
    };
  }

  await humanDelay(200, 450);
  // Close multiselect popup if it stays open after selecting an item
  if (meta.automationId === 'multiselectInputContainer') {
    await page.keyboard.press('Escape').catch(() => {});
  }

  return { ok: true, detail: `Selected Workday dropdown option "${matchedText}"` };
}

async function clickBestMatchingOption(optionsLocator, desiredValue) {
  const target = String(desiredValue || '').trim().toLowerCase();
  const count = await optionsLocator.count();
  let bestIdx = -1;
  let bestScore = -1;
  let bestText = '';

  for (let i = 0; i < Math.min(count, 60); i += 1) {
    const opt = optionsLocator.nth(i);
    const txt = ((await opt.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    const lower = txt.toLowerCase();
    if (!lower) continue;

    let score = 0;
    if (lower === target) score = 100;
    else if (lower.startsWith(target)) score = 80;
    else if (lower.includes(target)) score = 60;
    else if (target.includes(lower) && lower.length > 2) score = 40;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
      bestText = txt;
    }
  }

  if (bestIdx >= 0 && bestScore > 0) {
    const chosen = optionsLocator.nth(bestIdx);
    await chosen.scrollIntoViewIfNeeded().catch(() => {});
    await chosen.click({ timeout: 8_000 });
    return bestText;
  }

  return null;
}

/**
 * Executes a browser tool action requested by Gemini and returns a structured result.
 */
export async function executeBrowserTool(page, toolName, args = {}, context = {}) {
  await humanDelay();

  switch (toolName) {
    case 'click': {
      const locator = await getLocatorByAgentId(page, args.elementId);
      await locator.waitFor({ state: 'attached', timeout: 10_000 });
      await locator.scrollIntoViewIfNeeded().catch(() => {});

      const elInfo = await locator.evaluate((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || '',
        role: el.getAttribute('role') || '',
        id: el.id || '',
      }));

      // Workday often visually hides <input type="checkbox"> with opacity:0 under a styled label/box
      if (
        (elInfo.tag === 'input' && (elInfo.type === 'checkbox' || elInfo.type === 'radio')) ||
        elInfo.role === 'checkbox'
      ) {
        try {
          if (elInfo.tag === 'input') {
            await locator.check({ force: true, timeout: 8_000 });
          } else {
            await locator.click({ force: true, timeout: 8_000 });
          }
        } catch {
          if (elInfo.id) {
            const label = page.locator(`label[for="${elInfo.id}"]`).first();
            if ((await label.count()) > 0) {
              await label.click({ force: true, timeout: 8_000 });
            } else {
              await locator.click({ force: true, timeout: 8_000 });
            }
          } else {
            await locator.click({ force: true, timeout: 8_000 });
          }
        }
        const nowChecked = await locator
          .evaluate((el) =>
            el.tagName.toLowerCase() === 'input'
              ? Boolean(el.checked)
              : el.getAttribute('aria-checked') === 'true'
          )
          .catch(() => true);
        return {
          ok: true,
          detail: `Toggled checkbox/radio [${args.elementId}] (checked=${nowChecked})`,
        };
      }

      await locator.waitFor({ state: 'visible', timeout: 10_000 });
      await locator.click({ timeout: 10_000 });
      await page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => {});
      return { ok: true, detail: `Clicked element [${args.elementId}]` };
    }

    case 'type': {
      const locator = await getLocatorByAgentId(page, args.elementId);
      await locator.waitFor({ state: 'visible', timeout: 10_000 });
      await typeHuman(page, locator, args.text ?? '', {
        clear: args.clear !== false,
      });
      if (args.pressEnter) {
        await page.keyboard.press('Enter');
      }
      return {
        ok: true,
        detail: `Typed into element [${args.elementId}]${args.pressEnter ? ' and pressed Enter' : ''}`,
      };
    }

    case 'selectDropdown': {
      return executeSelectDropdown(page, args);
    }

    case 'uploadFile': {
      const filePath = context.resumePath;
      if (!filePath) {
        return { ok: false, detail: 'No resume file path available in agent context.' };
      }

      if (args.elementId) {
        const locator = await getLocatorByAgentId(page, args.elementId);
        const tag = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
        if (tag === 'input') {
          await locator.setInputFiles(filePath);
          return { ok: true, detail: `Uploaded resume to input [${args.elementId}]` };
        }
        // Workday often triggers a file chooser when clicking "Select files" button
        const [fileChooser] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 6_000 }).catch(() => null),
          locator.click({ timeout: 8_000 }),
        ]);
        if (fileChooser) {
          await fileChooser.setFiles(filePath);
          return { ok: true, detail: `Uploaded resume via file chooser on [${args.elementId}]` };
        }
      }

      // Fallback: find any <input type="file"> on the page
      const fileInput = page.locator('input[type="file"]').first();
      if ((await fileInput.count()) > 0) {
        await fileInput.setInputFiles(filePath);
        return { ok: true, detail: 'Uploaded resume to page <input type="file">' };
      }

      return { ok: false, detail: 'Could not locate a file upload input on the current page.' };
    }

    case 'scroll': {
      const amount = Number(args.pixels) || 550;
      const delta = args.direction === 'up' ? -Math.abs(amount) : Math.abs(amount);
      await page.mouse.wheel(0, delta);
      await humanDelay(250, 500);
      return { ok: true, detail: `Scrolled ${args.direction || 'down'} by ${Math.abs(delta)}px` };
    }

    case 'pressKey': {
      const key = args.key || 'Enter';
      await page.keyboard.press(key);
      return { ok: true, detail: `Pressed key "${key}"` };
    }

    case 'wait': {
      const ms = Math.min(Math.max(Number(args.milliseconds) || 2500, 500), 15_000);
      await new Promise((r) => setTimeout(r, ms));
      return { ok: true, detail: `Waited ${ms}ms` };
    }

    case 'navigate': {
      if (!args.url || !/^https?:\/\//i.test(args.url)) {
        return { ok: false, detail: `Invalid URL: ${args.url}` };
      }
      await page.goto(args.url, { waitUntil: 'domcontentloaded' });
      return { ok: true, detail: `Navigated to ${args.url}` };
    }

    default:
      return { ok: false, detail: `Unknown browser tool: ${toolName}` };
  }
}
