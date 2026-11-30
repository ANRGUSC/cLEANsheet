import { h } from '../dom';

export interface FormValues {
  repoInput: string;
  ref: string;
  subdir: string;
  companionTexPath: string;
  arxivId: string;
  pat: string;
  companionTexFileName?: string;
}

export interface InputFormCallbacks {
  onSubmitGithub: (values: FormValues) => void;
  onSelectLocalZip: (file: File, values: FormValues) => void;
  onSelectCompanionTex: (file: File | null) => void;
  onChangeValues: (patch: Partial<FormValues>) => void;
  onToggleAdvanced: () => void;
}

export function countActiveOptions(values: FormValues): number {
  let count = 0;
  if (values.ref.trim()) count++;
  if (values.subdir.trim()) count++;
  if (values.companionTexPath.trim()) count++;
  if (values.arxivId.trim()) count++;
  if (values.companionTexFileName) count++;
  if (values.pat.trim()) count++;
  return count;
}

export function renderInputForm(
  values: FormValues,
  options: {
    busy: boolean;
    compact: boolean;
    workerConfigured: boolean;
    advancedOpen: boolean;
  },
  cb: InputFormCallbacks,
): HTMLElement {
  const activeCount = countActiveOptions(values);
  const optionsLabel = activeCount > 0 ? `Options (${activeCount})` : 'Options';

  const zipInput = h('input', {
    className: 'sr-only',
    id: 'local-zip-input',
    type: 'file',
    accept: '.zip',
    disabled: options.busy,
    onChange: (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (file) {
        cb.onSelectLocalZip(file, values);
        input.value = '';
      }
    },
  });

  const texUploadInput = h('input', {
    className: 'sr-only',
    id: 'companion-tex-input',
    type: 'file',
    accept: '.tex,.tar.gz,.tgz,.gz,.zip',
    disabled: options.busy,
    onChange: (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0] ?? null;
      cb.onSelectCompanionTex(file);
    },
  });

  const advancedPanel = options.advancedOpen
    ? h(
        'div',
        { className: 'advanced-box', id: 'advanced-options-panel' },
        h(
          'div',
          { className: 'advanced-grid' },
          h(
            'div',
            { className: 'field-group' },
            h('label', { className: 'field-label', htmlFor: 'ref-input' }, 'Branch, Tag, or Commit SHA'),
            h('input', {
              className: 'text-input',
              id: 'ref-input',
              type: 'text',
              value: values.ref,
              placeholder: 'default branch HEAD',
              autocomplete: 'off',
              spellcheck: false,
              disabled: options.busy,
              onInput: (e) => cb.onChangeValues({ ref: (e.target as HTMLInputElement).value }),
            }),
          ),
          h(
            'div',
            { className: 'field-group' },
            h('label', { className: 'field-label', htmlFor: 'subdir-input' }, 'Subdirectory Scope (Monorepos)'),
            h('input', {
              className: 'text-input',
              id: 'subdir-input',
              type: 'text',
              value: values.subdir,
              placeholder: 'e.g. papers/2026-foo/lean',
              autocomplete: 'off',
              spellcheck: false,
              disabled: options.busy,
              onInput: (e) => cb.onChangeValues({ subdir: (e.target as HTMLInputElement).value }),
            }),
          ),
          h(
            'div',
            { className: 'field-group' },
            h('label', { className: 'field-label', htmlFor: 'tex-path-input' }, 'In-Repo LaTeX Path'),
            h('input', {
              className: 'text-input',
              id: 'tex-path-input',
              type: 'text',
              value: values.companionTexPath,
              placeholder: 'e.g. paper/ or blueprint/src/',
              autocomplete: 'off',
              spellcheck: false,
              disabled: options.busy,
              onInput: (e) =>
                cb.onChangeValues({ companionTexPath: (e.target as HTMLInputElement).value }),
            }),
          ),
          h(
            'div',
            { className: 'field-group' },
            h('label', { className: 'field-label', htmlFor: 'arxiv-input' }, 'Companion arXiv ID'),
            h('input', {
              className: 'text-input',
              id: 'arxiv-input',
              type: 'text',
              value: values.arxivId,
              placeholder: options.workerConfigured
                ? 'e.g. 2611.18455'
                : 'Use local .tex/.tar.gz upload (Worker not configured)',
              autocomplete: 'off',
              spellcheck: false,
              disabled: options.busy,
              onInput: (e) => cb.onChangeValues({ arxivId: (e.target as HTMLInputElement).value }),
            }),
          ),
          h(
            'div',
            { className: 'field-group' },
            h(
              'label',
              { className: 'field-label', htmlFor: 'companion-tex-input' },
              'Local Companion Manuscript (.tex / .tar.gz)',
            ),
            h(
              'div',
              { className: 'inline-actions' },
              h(
                'label',
                { className: 'btn btn-small btn-secondary', htmlFor: 'companion-tex-input' },
                values.companionTexFileName
                  ? `Loaded: ${values.companionTexFileName}`
                  : 'Choose .tex / .tar.gz',
              ),
              values.companionTexFileName
                ? h(
                    'button',
                    {
                      className: 'btn btn-small btn-ghost',
                      type: 'button',
                      onClick: () => cb.onSelectCompanionTex(null),
                    },
                    'Clear',
                  )
                : null,
              texUploadInput,
            ),
          ),
          h(
            'div',
            { className: 'field-group' },
            h(
              'div',
              { className: 'label-with-link' },
              h('label', { className: 'field-label', htmlFor: 'pat-input' }, 'Optional GitHub PAT (Memory-Only)'),
              h(
                'a',
                {
                  className: 'tiny-link',
                  href: 'https://github.com/settings/personal-access-tokens/new',
                  target: '_blank',
                  rel: 'noopener noreferrer',
                },
                'Create read-only token',
              ),
            ),
            h(
              'div',
              { className: 'inline-actions' },
              h('input', {
                className: 'text-input',
                id: 'pat-input',
                type: 'password',
                value: values.pat,
                placeholder: 'Never stored; lifts 60 → 5,000 req/hr',
                autocomplete: 'off',
                disabled: options.busy,
                onInput: (e) => cb.onChangeValues({ pat: (e.target as HTMLInputElement).value }),
              }),
              values.pat
                ? h(
                    'button',
                    {
                      className: 'btn btn-small btn-ghost',
                      type: 'button',
                      onClick: () => cb.onChangeValues({ pat: '' }),
                    },
                    'Clear',
                  )
                : null,
            ),
          ),
        ),
      )
    : null;

  const form = h(
    'form',
    {
      className: 'input-form',
      onSubmit: (e) => {
        e.preventDefault();
        if (!options.busy) {
          cb.onSubmitGithub(values);
        }
      },
    },
    h(
      'div',
      { className: 'primary-row' },
      h(
        'div',
        { className: 'url-field' },
        h('label', { className: 'sr-only', htmlFor: 'repo-url-input' }, 'GitHub Repository URL'),
        h('input', {
          className: `text-input${options.compact ? '' : ' text-input-lg'}`,
          id: 'repo-url-input',
          name: 'repo',
          type: 'text',
          value: values.repoInput,
          placeholder: 'https://github.com/owner/repo  (or owner/repo, or .../tree/main/subdir)',
          autocomplete: 'off',
          spellcheck: false,
          disabled: options.busy,
          onInput: (e) => cb.onChangeValues({ repoInput: (e.target as HTMLInputElement).value }),
        }),
      ),
      h(
        'button',
        {
          className: 'btn btn-primary',
          type: 'submit',
          disabled: options.busy,
        },
        options.busy ? 'Scanning…' : 'Audit Repository',
      ),
      h(
        'label',
        {
          className: `btn btn-secondary${options.busy ? ' is-disabled' : ''}`,
          htmlFor: 'local-zip-input',
          title: 'Audit a local or double-blind OpenReview .zip archive strictly in your browser (zero uploads)',
        },
        'Audit Local .zip',
      ),
      h(
        'button',
        {
          className: `btn btn-ghost options-toggle-btn${options.advancedOpen ? ' is-active' : ''}`,
          id: 'options-toggle-btn',
          type: 'button',
          onClick: cb.onToggleAdvanced,
        },
        optionsLabel,
      ),
      zipInput,
    ),
    !options.compact
      ? h(
          'div',
          { className: 'input-hints' },
          h(
            'span',
            null,
            '100% client-side deterministic audit · ≤3 GitHub API calls · Local / double-blind ',
            h('code', null, '.zip'),
            ' files never leave your browser.',
          ),
        )
      : null,
    advancedPanel,
  );

  // Drag-and-drop .zip or .tex onto the form card
  const wrapper = h(
    'section',
    {
      className: `card input-card${options.compact ? ' input-card-compact' : ''}`,
      ariaLabel: 'Repository Audit Input',
      onDragOver: (e) => {
        e.preventDefault();
        wrapper.classList.add('is-dragover');
      },
      onDragLeave: () => {
        wrapper.classList.remove('is-dragover');
      },
      onDrop: (e) => {
        e.preventDefault();
        wrapper.classList.remove('is-dragover');
        if (options.busy) return;
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        const low = file.name.toLowerCase();
        if (low.endsWith('.zip')) {
          cb.onSelectLocalZip(file, values);
        } else if (
          low.endsWith('.tex') ||
          low.endsWith('.tar.gz') ||
          low.endsWith('.tgz') ||
          low.endsWith('.gz')
        ) {
          cb.onSelectCompanionTex(file);
        }
      },
    },
    form,
  );

  return wrapper;
}
