import { h } from '../dom';
import { buildGlossaryContent, openHelpModal } from './help-modal';

/**
 * Opens the in-place Paper Terminology & Certification Guide modal
 * from any contextual citation link on the page.
 */
export function openGlossaryPanel(): void {
  openHelpModal('glossary');
}

/**
 * Renders a collapsed-by-default expandable glossary disclosure (retained for standalone reuse).
 */
export function renderGlossaryPanel(): HTMLElement {
  return h(
    'details',
    { className: 'card quiet-details glossary-box', id: 'paper-glossary' },
    h(
      'summary',
      { className: 'quiet-summary' },
      h(
        'div',
        { className: 'glossary-summary-left' },
        h('span', { className: 'pill' }, 'Terminology & Guide'),
        h(
          'span',
          { className: 'glossary-teaser' },
          'Static vs. Verified Gold · Trust Layers A–C · Failure Modes #1–#12 · P1 / P3 / P4',
        ),
      ),
      h('span', { className: 'quiet-toggle' }, 'Expand'),
    ),
    h('div', { className: 'quiet-body' }, buildGlossaryContent()),
  );
}
