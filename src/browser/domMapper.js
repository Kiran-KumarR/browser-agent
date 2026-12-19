/**
 * Workday-aware Accessibility Tree + Interactive DOM Mapper.
 *
 * Assigns stable ephemeral `data-agent-id` attributes to every visible interactive
 * element on the page (including Workday's custom dropdown triggers and
 * `data-automation-id="multiselectInputContainer"` widgets) and extracts a compact
 * observation combining:
 *   1. Indexed interactive elements
 *   2. Accessibility Tree snapshot (compact)
 *   3. Visible Workday validation errors / alerts
 *   4. Open `[role="listbox"]` popup options if any dropdown is currently expanded
 */

import { markActiveInteractionScope } from './interactionScope.js';

export async function mapInteractiveDom(page) {
  await page.evaluate(markActiveInteractionScope);
  const domState = await page.evaluate(() => {
    const INTERACTIVE_SELECTOR = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'textarea',
      'select',
      '[role="button"]',
      '[role="link"]',
      '[role="textbox"]',
      '[role="combobox"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="tab"]',
      '[role="option"]',
      '[data-automation-id="multiselectInputContainer"]',
      '[data-automation-id*="dropdown"]',
      '[data-automation-id*="select"]',
      '[data-automation-id*="checkbox"]',
      '[aria-haspopup="listbox"]',
    ].join(',');

    // Clear previous markers
    document.querySelectorAll('[data-agent-id]').forEach((el) => {
      el.removeAttribute('data-agent-id');
    });

    const hasActiveScope = Boolean(document.querySelector('[data-agent-active-scope]'));
    const isVisible = (el) => {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (el.closest('[inert], [aria-hidden="true"]')) return false;
      if (hasActiveScope && !el.closest('[data-agent-active-scope]')) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
      // Keep file, checkbox, and radio inputs even when Workday visually hides them with opacity:0 / 1px overlay
      if (el.tagName === 'INPUT' && (el.type === 'file' || el.type === 'checkbox' || el.type === 'radio')) {
        const parentRect = el.parentElement?.getBoundingClientRect();
        return Boolean(parentRect && parentRect.width > 0 && parentRect.height > 0);
      }
      if (style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    };

    const getLabel = (el) => {
      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel) return ariaLabel.trim();

      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.innerText?.trim() || '')
          .filter(Boolean)
          .join(' ');
        if (text) return text;
      }

      if (el.id) {
        const labelEl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (labelEl?.innerText?.trim()) return labelEl.innerText.trim();
      }

      const wrappingLabel = el.closest('label');
      if (wrappingLabel?.innerText?.trim()) return wrappingLabel.innerText.trim();

      // Workday wraps fields inside [data-automation-id="formField-..."] with a sibling <label>
      const formField = el.closest('[data-automation-id^="formField"], [role="group"]');
      if (formField) {
        const fieldLabel = formField.querySelector('label, legend');
        if (fieldLabel?.innerText?.trim()) return fieldLabel.innerText.trim();
      }

      const placeholder = el.getAttribute('placeholder');
      if (placeholder) return placeholder.trim();

      const inner = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      return inner.slice(0, 100);
    };

    const rawNodes = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
    const elements = [];
    let counter = 1;

    for (const el of rawNodes) {
      if (!isVisible(el)) continue;

      const id = counter++;
      el.setAttribute('data-agent-id', String(id));

      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? el.getAttribute('type') || 'text' : '';
      const role = el.getAttribute('role') || '';
      const automationId = el.getAttribute('data-automation-id') || '';
      const label = getLabel(el).replace(/\s+/g, ' ').slice(0, 120);
      const required =
        el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
      const disabled =
        el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
      const expanded = el.getAttribute('aria-expanded');
      const hasPopup = el.getAttribute('aria-haspopup') || '';

      let value = '';
      if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
        value = el.checked ? 'checked' : 'unchecked';
      } else if (role === 'checkbox' || role === 'switch') {
        value = el.getAttribute('aria-checked') === 'true' ? 'checked' : 'unchecked';
      } else if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        value = String(el.value || '').slice(0, 100);
      } else if (
        automationId === 'multiselectInputContainer' ||
        hasPopup === 'listbox' ||
        role === 'combobox'
      ) {
        // Capture selected pills or current button text for Workday dropdowns
        value = (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      }

      const isWorkdayDropdown =
        automationId === 'multiselectInputContainer' ||
        hasPopup === 'listbox' ||
        role === 'combobox' ||
        /dropdown|select/i.test(automationId);

      elements.push({
        id,
        tag,
        type,
        role,
        automationId,
        label,
        value,
        required,
        disabled,
        expanded,
        isWorkdayDropdown,
      });

      if (elements.length >= 160) break;
    }

    // Collect visible Workday validation errors / alerts
    const errorNodes = Array.from(
      document.querySelectorAll(
        '[data-automation-id="errorMessage"], [role="alert"], [aria-invalid="true"]'
      )
    );
    const errors = [];
    for (const errEl of errorNodes) {
      if (!isVisible(errEl)) continue;
      const txt = (errEl.innerText || errEl.getAttribute('aria-errormessage') || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (txt && !errors.includes(txt)) {
        errors.push(txt.slice(0, 200));
      }
    }

    // Collect any currently open listbox options (Workday portals popups to document.body)
    const openListboxOptions = Array.from(
      document.querySelectorAll('[role="listbox"] [role="option"]')
    )
      .filter(isVisible)
      .slice(0, 30)
      .map((opt) => (opt.innerText || opt.textContent || '').replace(/\s+/g, ' ').trim());

    // Capture progress bar / step header text (e.g. "My Information", "My Experience", "Review")
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, [data-automation-id="progressBarActiveStep"]'))
      .filter(isVisible)
      .slice(0, 8)
      .map((h) => (h.innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    return {
      url: window.location.href,
      title: document.title,
      headings,
      elements,
      errors: errors.slice(0, 15),
      openListboxOptions,
      scrollY: window.scrollY,
      scrollHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
    };
  });

  // Also grab a compact Playwright Accessibility Tree snapshot (best-effort)
  let axTreeSummary = '';
  try {
    if (page.accessibility?.snapshot) {
      const snapshot = await page.accessibility.snapshot({ interestingOnly: true });
      if (snapshot) {
        axTreeSummary = serializeAxTree(snapshot, 0, 50);
      }
    }
  } catch {
    // Non-fatal if accessibility snapshot is temporarily unavailable during navigation
  }

  return {
    ...domState,
    axTreeSummary,
  };
}

function serializeAxTree(node, depth = 0, maxLines = 50, lines = []) {
  if (!node || lines.length >= maxLines) return lines.join('\n');
  const indent = '  '.repeat(Math.min(depth, 5));
  const parts = [node.role];
  if (node.name) parts.push(`"${String(node.name).slice(0, 80)}"`);
  if (node.value !== undefined && node.value !== '') {
    parts.push(`val="${String(node.value).slice(0, 50)}"`);
  }
  if (node.checked !== undefined) parts.push(`checked=${node.checked}`);
  if (node.required) parts.push('required');
  lines.push(`${indent}- ${parts.join(' ')}`);

  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (lines.length >= maxLines) break;
      serializeAxTree(child, depth + 1, maxLines, lines);
    }
  }
  return lines.join('\n');
}

/**
 * Formats the mapped DOM + Accessibility Tree into a concise prompt block for Gemini.
 */
export function formatObservationForGemini(observation) {
  const lines = [
    `URL: ${observation.url}`,
    `Title: ${observation.title}`,
    `Scroll: ${observation.scrollY}px / ${observation.scrollHeight}px (viewport ${observation.viewportHeight}px)`,
  ];

  if (observation.headings?.length) {
    lines.push(`Headings / Active Step: ${observation.headings.join(' | ')}`);
  }

  if (observation.errors?.length) {
    lines.push(`VISIBLE ERRORS / ALERTS:\n${observation.errors.map((e) => `  ! ${e}`).join('\n')}`);
  }

  if (observation.openListboxOptions?.length) {
    lines.push(
      `OPEN DROPDOWN OPTIONS:\n${observation.openListboxOptions.map((o) => `  * ${o}`).join('\n')}`
    );
  }

  lines.push('\nINTERACTIVE ELEMENTS (use the [id] number with browser tools):');
  for (const el of observation.elements || []) {
    const flags = [];
    if (el.isWorkdayDropdown) flags.push('WORKDAY_DROPDOWN');
    if (el.required) flags.push('required');
    if (el.disabled) flags.push('disabled');
    if (el.expanded === 'true') flags.push('expanded');

    const desc = [
      `[${el.id}]`,
      el.type ? `${el.tag}[type=${el.type}]` : el.tag,
      el.role ? `role=${el.role}` : '',
      el.automationId ? `autoId=${el.automationId}` : '',
      el.label ? `label="${el.label}"` : '',
      el.value ? `val="${el.value}"` : '',
      flags.length ? `(${flags.join(', ')})` : '',
    ]
      .filter(Boolean)
      .join(' ');
    lines.push(desc);
  }

  if (observation.axTreeSummary) {
    lines.push(`\nACCESSIBILITY TREE SUMMARY:\n${observation.axTreeSummary}`);
  }

  return lines.join('\n');
}
