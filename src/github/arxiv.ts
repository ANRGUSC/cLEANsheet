import { readZip } from './bounded-archive';
import { normalizePosixPath } from '../core/scope';
import { extractTexFromArxivPayload } from './tar-tex';

/**
 * Matches modern arXiv IDs (`2611.18455`, `2611.18455v2`) and legacy IDs (`cs/0102003`).
 */
export const ARXIV_ID_RE = /^(?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?$/i;

/**
 * Extracts and validates a clean arXiv identifier from raw IDs, `arXiv:...` prefixes,
 * or full `https://arxiv.org/abs/...` / `/pdf/...` / `/html/...` URLs.
 */
export function normalizeArxivId(input: string): string {
  let s = input.trim();
  s = s.replace(/^arxiv:\s*/i, '');
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.hostname.toLowerCase().endsWith('arxiv.org')) {
        const m = u.pathname.match(/^\/(?:abs|pdf|html|e-print|src)\/(.+?)(?:\.pdf)?\/?$/i);
        if (m?.[1]) s = m[1];
      }
    } catch {
      // Fall through to regex check
    }
  }
  if (!ARXIV_ID_RE.test(s)) {
    throw new Error(`Invalid arXiv identifier "${input}". Expected format like "2611.18455".`);
  }
  return s;
}

export interface ArxivWorkerResponse {
  arxivId: string;
  source: 'e-print' | 'html5' | 'pdf-only';
  texFiles: Record<string, string>;
  note?: string;
}

/**
 * Fetches companion LaTeX source for an arXiv ID through the stateless Cloudflare Worker
 * (`e-print` raw `.tex` first with figures stripped in Worker; HTML5 fallback; 24h cached).
 */
export async function fetchCompanionArxiv(
  arxivInput: string,
  options: {
    workerUrl?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<ArxivWorkerResponse> {
  const arxivId = normalizeArxivId(arxivInput);
  if (!options.workerUrl) {
    throw new Error(
      'One-click arXiv ID fetching requires VITE_WORKER_URL. Drop a local .tex or arXiv .tar.gz file instead.',
    );
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const base = options.workerUrl.replace(/\/+$/, '');
  const res = await fetchFn(`${base}/arxiv/${encodeURIComponent(arxivId)}`, {
    signal: options.signal,
  });

  if (!res.ok) {
    throw new Error(`arXiv lookup failed (HTTP ${res.status}) for ${arxivId}.`);
  }
  return (await res.json()) as ArxivWorkerResponse;
}

/**
 * Client-side extractor for locally dropped companion manuscript files
 * (`.tex`, `.tar.gz`, `.tgz`, `.gz`, or `.zip`).
 */
export function extractCompanionTexUpload(
  bytes: Uint8Array,
  filename: string,
): Record<string, string> {
  const low = filename.toLowerCase();

  if (low.endsWith('.zip')) {
    const entries = readZip(bytes, name => /\.tex$/i.test(name) && !name.includes('__MACOSX/'), 2 << 20, 8 << 20);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const out: Record<string, string> = {};
    for (const [name, data] of Object.entries(entries)) {
      const norm = normalizePosixPath(name);
      if (norm.toLowerCase().endsWith('.tex') && !norm.includes('__MACOSX/')) {
        out[norm] = decoder.decode(data);
      }
    }
    return out;
  }

  if (low.endsWith('.tex')) {
    if (bytes.length > 2 * 1024 * 1024) throw new Error('Manuscript exceeds 2 MiB.');
    return { [normalizePosixPath(filename)]: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
  }

  const res = extractTexFromArxivPayload(bytes, filename.replace(/\.(tar\.gz|tgz|gz)$/i, '.tex'));
  return res.texFiles;
}
