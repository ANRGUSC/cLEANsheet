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
  title?: string;
  ariaLabel?: string;
  role?: string;
  dataset?: Record<string, string>;
  onClick?: (event: MouseEvent) => void;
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
    if (props.title) el.title = props.title;
    if (props.ariaLabel) el.setAttribute('aria-label', props.ariaLabel);
    if (props.role) el.setAttribute('role', props.role);
    if (props.dataset) {
      for (const [k, v] of Object.entries(props.dataset)) {
        el.dataset[k] = v;
      }
    }
    if (props.onClick) {
      (el as HTMLElement).addEventListener('click', props.onClick);
    }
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
