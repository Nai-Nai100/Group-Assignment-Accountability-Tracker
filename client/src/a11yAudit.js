import { expect } from 'vitest';

// Issue #32 (RC-09): checks on a rendered screen, used by each screen's tests once it has loaded. Test-only; the
// app never imports it. It lists every problem it finds, then fails once:
// - every form control, button and link has an accessible name (WCAG 1.3.1, 4.1.2);
// - aria-labelledby, aria-describedby, aria-controls and label[for] point at ids that exist;
// - no id is used twice (labels and descriptions would point at the wrong element);
// - no positive tabindex (it breaks the reading and keyboard order, WCAG 2.4.3);
// - every image has alt text, and every symbol hidden from assistive technology sits next to visible text.
const CONTROLS = 'input:not([type=hidden]), select, textarea, button, a[href], [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab]';
const short = (el) => el.outerHTML.slice(0, 120);

export function expectAccessible(root = document.body) {
  const problems = [];
  for (const el of root.querySelectorAll(CONTROLS)) {
    try {
      expect(el).toHaveAccessibleName();
    } catch {
      problems.push(`no accessible name: ${short(el)}`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
    for (const el of root.querySelectorAll(`[${attr}]`)) {
      // A collapsed disclosure may control a panel that isn't rendered yet (allowed by ARIA, and by axe).
      if (attr === 'aria-controls' && el.getAttribute('aria-expanded') === 'false') continue;
      for (const id of el.getAttribute(attr).split(/\s+/).filter(Boolean)) {
        if (!document.getElementById(id)) problems.push(`${attr} points at missing #${id}: ${short(el)}`);
      }
    }
  }
  for (const label of root.querySelectorAll('label[for]')) {
    if (!document.getElementById(label.htmlFor)) problems.push(`label for missing #${label.htmlFor}: ${short(label)}`);
  }
  const seen = new Set();
  for (const el of root.querySelectorAll('[id]')) {
    if (seen.has(el.id)) problems.push(`duplicate id #${el.id}`);
    seen.add(el.id);
  }
  for (const el of root.querySelectorAll('[tabindex]')) {
    if (Number(el.getAttribute('tabindex')) > 0) problems.push(`positive tabindex: ${short(el)}`);
  }
  for (const img of root.querySelectorAll('img:not([alt])')) problems.push(`image without alt: ${short(img)}`);
  // Status by symbol and text (RC-09): a symbol hidden from assistive technology must not be the only content.
  for (const el of root.querySelectorAll('[aria-hidden="true"]')) {
    const parent = el.parentElement;
    const control = el.closest(CONTROLS);
    if (control && (control.getAttribute('aria-label') || control.getAttribute('aria-labelledby'))) continue; // named icon button
    if (parent && !parent.textContent.replace(el.textContent, '').trim()) {
      problems.push(`hidden symbol with no visible text beside it: ${short(parent)}`);
    }
  }
  expect(problems, `accessibility problems on this screen:\n${problems.join('\n')}`).toEqual([]);
}
