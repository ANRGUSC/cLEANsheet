import { h } from '../dom';
import { buildLimitationsContent, openHelpModal } from './help-modal';

export function openLimitationsPanel(): void {
  openHelpModal('limitations');
}

/**
 * Renders a collapsed-by-default "Scope Boundaries & Limitations" disclosure panel
 * (retained for standalone reuse; the main app opens this in-place via the Help modal).
 */
export function renderLimitationsPanel(): HTMLElement {
  return h(
    'details',
    { className: 'card limitations-box', id: 'scope-limitations' },
    h(
      'summary',
      { className: 'limitations-summary' },
      h(
        'div',
        { className: 'limitations-summary-left' },
        h('span', { className: 'pill limitations-pill' }, 'Scope & Limitations'),
        h(
          'span',
          { className: 'limitations-teaser' },
          'Static hygiene ≠ compiling proof or prose equivalence',
        ),
      ),
      h('span', { className: 'limitations-toggle' }, 'Read limitations'),
    ),
    buildLimitationsContent(),
  );
}
