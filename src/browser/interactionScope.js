/**
 * Runs in the page to mark the frontmost dialog and any exposed portal listboxes.
 * Removes stale element IDs behind a newly opened dialog before actions execute.
 */
export function markActiveInteractionScope() {
  document.querySelectorAll('[data-agent-active-scope]').forEach((el) => {
    el.removeAttribute('data-agent-active-scope');
  });

  const isExposed = (el) => {
    if (el.closest('[inert], [aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' ||
        rect.width <= 0 || rect.height <= 0) return false;
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(window.innerWidth, rect.right);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return false;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return Boolean(hit && el.contains(hit));
  };

  const dialogs = Array.from(document.querySelectorAll(
    '[role="dialog"], [aria-modal="true"], dialog[open], [data-behavior-click-outside-close="topmost"]'
  ));
  const activeDialog = dialogs.reverse().find(isExposed);
  if (!activeDialog) return;

  activeDialog.setAttribute('data-agent-active-scope', '');
  document.querySelectorAll('[role="listbox"]').forEach((el) => {
    if (isExposed(el)) el.setAttribute('data-agent-active-scope', '');
  });
  document.querySelectorAll('[data-agent-id]').forEach((el) => {
    if (!el.closest('[data-agent-active-scope]')) el.removeAttribute('data-agent-id');
  });
}
