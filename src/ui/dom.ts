export type Child = Node | string | number | boolean | null | undefined;

export interface ElementProps {
  className?: string;
  id?: string;
  href?: string;
  src?: string;
  alt?: string;
  width?: number;
  height?: number;
  target?: string;
  rel?: string;
  type?: string;
  name?: string;
  value?: string;
  placeholder?: string;
  accept?: string;
  htmlFor?: string;
  title?: string;
  ariaLabel?: string;
  ariaHidden?: string;
  ariaSelected?: string;
  ariaExpanded?: string;
  ariaPressed?: string;
  role?: string;
  disabled?: boolean;
  hidden?: boolean;
  open?: boolean;
  autocomplete?: string;
  spellcheck?: boolean;
  dataset?: Record<string, string>;
  onClick?: (event: MouseEvent) => void;
  onInput?: (event: Event) => void;
  onChange?: (event: Event) => void;
  onSubmit?: (event: SubmitEvent) => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: (event: DragEvent) => void;
  onDrop?: (event: DragEvent) => void;
}

/**
 * Validates that an external link uses https:// or a safe relative path,
 * preventing javascript: or data: URL injection.
 */
export function safeHref(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('/') || trimmed.startsWith('#')) {
    return trimmed;
  }
  return '#';
}

/**
 * Minimal, XSS-safe DOM builder using createElement + textContent exclusively.
 * Never touches innerHTML.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElementProps | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);

  if (props) {
    if (props.className) el.className = props.className;
    if (props.id) el.id = props.id;
    if (props.href !== undefined) el.setAttribute('href', safeHref(props.href));
    if (props.src !== undefined) el.setAttribute('src', safeHref(props.src));
    if (props.alt !== undefined) el.setAttribute('alt', props.alt);
    if (props.width !== undefined) el.setAttribute('width', String(props.width));
    if (props.height !== undefined) el.setAttribute('height', String(props.height));
    if (props.target) el.setAttribute('target', props.target);
    if (props.rel) el.setAttribute('rel', props.rel);
    if (props.type) el.setAttribute('type', props.type);
    if (props.name) el.setAttribute('name', props.name);
    if (props.placeholder) el.setAttribute('placeholder', props.placeholder);
    if (props.accept) el.setAttribute('accept', props.accept);
    if (props.htmlFor) el.setAttribute('for', props.htmlFor);
    if (props.title) el.title = props.title;
    if (props.ariaLabel) el.setAttribute('aria-label', props.ariaLabel);
    if (props.ariaHidden !== undefined) el.setAttribute('aria-hidden', props.ariaHidden);
    if (props.ariaSelected !== undefined) el.setAttribute('aria-selected', props.ariaSelected);
    if (props.ariaExpanded !== undefined) el.setAttribute('aria-expanded', props.ariaExpanded);
    if (props.ariaPressed !== undefined) el.setAttribute('aria-pressed', props.ariaPressed);
    if (props.role) el.setAttribute('role', props.role);
    if (props.autocomplete) el.setAttribute('autocomplete', props.autocomplete);
    if (props.spellcheck !== undefined) el.spellcheck = props.spellcheck;
    if (props.disabled) el.setAttribute('disabled', '');
    if (props.hidden) el.hidden = true;
    if (props.open) el.setAttribute('open', '');
    if (props.value !== undefined && 'value' in el) {
      (el as HTMLInputElement).value = props.value;
    }
    if (props.dataset) {
      for (const [k, v] of Object.entries(props.dataset)) {
        el.dataset[k] = v;
      }
    }
    const base = el as HTMLElement;
    if (props.onClick) base.addEventListener('click', props.onClick);
    if (props.onInput) base.addEventListener('input', props.onInput);
    if (props.onChange) base.addEventListener('change', props.onChange);
    if (props.onSubmit) base.addEventListener('submit', props.onSubmit as EventListener);
    if (props.onDragOver) base.addEventListener('dragover', props.onDragOver);
    if (props.onDragLeave) base.addEventListener('dragleave', props.onDragLeave);
    if (props.onDrop) base.addEventListener('drop', props.onDrop);
  }

  for (const child of children) {
    if (child === null || child === undefined || typeof child === 'boolean') continue;
    if (typeof child === 'string' || typeof child === 'number') {
      el.appendChild(document.createTextNode(String(child)));
    } else {
      el.appendChild(child);
    }
  }

  return el;
}

export function clearNode(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function flashButtonLabel(btn: HTMLButtonElement, tempLabel: string, ms = 1800): void {
  const original = btn.textContent ?? '';
  btn.textContent = tempLabel;
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = original;
    btn.disabled = false;
  }, ms);
}
