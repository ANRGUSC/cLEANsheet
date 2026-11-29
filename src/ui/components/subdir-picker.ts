import type { CandidateSubdir } from '../../github/budget';
import { h } from '../dom';

export interface SubdirPickerState {
  message: string;
  ownedLeanCount: number;
  ownedLeanBytes: number;
  candidateSubdirs: CandidateSubdir[];
}

export function renderSubdirPicker(
  state: SubdirPickerState,
  onPickSubdir: (subdir: string) => void,
  onScanAnyway: () => void,
): HTMLElement {
  let manualSubdir = '';
  const canForce = state.ownedLeanCount <= 1_000 && state.ownedLeanBytes <= 50 * 1024 * 1024;

  return h(
    'section',
    { className: 'card subdir-picker', ariaLabel: 'Select Repository Subdirectory' },
    h('h2', null, 'Large Monorepo Detected — Select a Subdirectory'),
    h('p', { className: 'action-summary' }, state.message),
    state.candidateSubdirs.length > 0
      ? h(
          'div',
          { className: 'subdir-list' },
          ...state.candidateSubdirs.map((cand) =>
            h(
              'button',
              {
                className: 'subdir-option',
                type: 'button',
                onClick: () => onPickSubdir(cand.subdir),
              },
              h('span', { className: 'subdir-name mono' }, cand.subdir),
              h(
                'span',
                { className: 'subdir-meta' },
                `${cand.leanFileCount} .lean files`,
                cand.hasLakefile ? ' · lakefile' : '',
                cand.hasLeanToolchain ? ' · toolchain' : '',
              ),
            ),
          ),
        )
      : null,
    h(
      'form',
      {
        className: 'manual-subdir-row',
        onSubmit: (e) => {
          e.preventDefault();
          if (manualSubdir.trim()) {
            onPickSubdir(manualSubdir.trim());
          }
        },
      },
      h('input', {
        className: 'text-input',
        type: 'text',
        placeholder: 'Or type a subdirectory path (e.g. papers/2026-foo)',
        onInput: (e) => {
          manualSubdir = (e.target as HTMLInputElement).value;
        },
      }),
      h('button', { className: 'btn btn-primary btn-small', type: 'submit' }, 'Audit Subdirectory'),
      canForce
        ? h(
            'button',
            {
              className: 'btn btn-ghost btn-small',
              type: 'button',
              onClick: onScanAnyway,
            },
            'Scan full repo anyway',
          )
        : null,
    ),
  );
}
