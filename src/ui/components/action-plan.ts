import type { RemediationItem } from '../../core/types';
import { copyToClipboard, flashButtonLabel, h } from '../dom';

function priorityLabel(p: RemediationItem['priority']): string {
  if (p === 'P0') return 'P0 · Blocker';
  if (p === 'P1') return 'P1 · Unlock Gold';
  return 'P2 · Polish';
}

export function renderActionPlan(items: RemediationItem[]): HTMLElement {
  if (items.length === 0) {
    return h(
      'section',
      { className: 'card', ariaLabel: 'Path to a cLEANsheet' },
      h('h2', null, 'What to Fix First'),
      h(
        'p',
        { className: 'clean-note' },
        'Clean sheet! Zero static remediation items remain across all six grading categories.',
      ),
    );
  }

  const p0Count = items.filter((i) => i.priority === 'P0').length;
  const p1Count = items.filter((i) => i.priority === 'P1').length;

  return h(
    'section',
    { className: 'card action-card', ariaLabel: 'Path to a cLEANsheet' },
    h(
      'div',
      { className: 'section-head-row' },
      h('h2', null, 'What to Fix First'),
      h(
        'div',
        { className: 'section-head-badges' },
        p0Count > 0
          ? h('span', { className: 'status-pill status-fail' }, `${p0Count} blocker${p0Count === 1 ? '' : 's'}`)
          : null,
        p1Count > 0
          ? h('span', { className: 'status-pill status-warn' }, `${p1Count} warning${p1Count === 1 ? '' : 's'}`)
          : null,
      ),
    ),
    h(
      'ol',
      { className: 'action-list' },
      ...items.map((item) => {
        let copyBtn: HTMLButtonElement | null = null;
        if (item.template) {
          const tplContent = item.template.content;
          copyBtn = h(
            'button',
            {
              className: 'btn btn-small btn-secondary',
              type: 'button',
              onClick: async () => {
                if (copyBtn && (await copyToClipboard(tplContent))) {
                  flashButtonLabel(copyBtn, 'Copied!');
                }
              },
            },
            'Copy template',
          );
        }

        return h(
          'li',
          { className: `action-item action-${item.priority.toLowerCase()}` },
          h(
            'div',
            { className: 'action-head' },
            h('strong', { className: 'action-title' }, item.title),
            h(
              'span',
              { className: `priority-pill priority-${item.priority.toLowerCase()}` },
              priorityLabel(item.priority),
            ),
          ),
          h('p', { className: 'action-summary' }, item.summary),
          item.affectedLocations && item.affectedLocations.length > 0
            ? h(
                'div',
                { className: 'affected-chips' },
                ...item.affectedLocations.map((loc) => {
                  const text = `${loc.path}${loc.line ? `:${loc.line}` : ''}`;
                  return loc.githubUrl
                    ? h(
                        'a',
                        {
                          className: 'loc-chip',
                          href: loc.githubUrl,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                        },
                        text,
                      )
                    : h('span', { className: 'loc-chip' }, text);
                }),
              )
            : null,
          item.template
            ? h(
                'div',
                { className: 'template-box' },
                h(
                  'div',
                  { className: 'template-bar' },
                  h('span', { className: 'template-file' }, item.template.filename ?? item.template.language),
                  copyBtn,
                ),
                h('pre', { className: 'template-pre' }, h('code', null, item.template.content)),
              )
            : null,
        );
      }),
    ),
  );
}
