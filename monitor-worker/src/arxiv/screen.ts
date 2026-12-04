import { extractTexFromArxivPayload } from '../../../src/github/tar-tex';
import { MONITOR_USER_AGENT, type ArxivOaiRecord } from './oai';

// Ported from ANRGUSC/lean-engineering-study/src/patterns.py
export const LEAN_STRONG_PATTERNS: ReadonlyArray<{ id: string; re: RegExp }> = [
  { id: 'lean_version', re: /\bLean\s*[34](?:\.\d+)*\b/ },
  { id: 'mathlib', re: /\bMathlib4?\b/i },
  { id: 'leanprover', re: /leanprover(?:-community)?|lean-lang\.org/i },
  { id: 'lakefile', re: /\blakefile\.(?:lean|toml)\b|\blean-toolchain\b/i },
  {
    id: 'lean_blueprint',
    re: /\b(?:LeanArchitect|leanblueprint|Verso\s+Blueprints?|inputleannode|leanok)\b/i,
  },
  {
    id: 'lean_verifiers',
    re: /\b(?:lean4?checker|SafeVerify|Lean\s+Atlas|ProofBridge|LeanCopilot|sorryAx|native_decide|con-leche|con-ron)\b/,
  },
  {
    id: 'lean_prover_phrase',
    re: /\bLean\s+(?:proof\s+assistant|theorem\s+prover|formalization|formalisation|codebase|kernel|tactic|proofs?)\b/i,
  },
  {
    id: 'in_lean_phrase',
    re: /\b(?:formaliz\w*|formalis\w*|mechaniz\w*|mechanis\w*|verified|checked|proved|proven)\s+(?:in|using|with)\s+Lean\b/i,
  },
];

const LEAN_WORD_RE = /\bLean\b/g;
const LEAN_CONTEXT_POSITIVE_RE =
  /\b(?:theorem|lemma|proof|prover|formaliz\w*|formalis\w*|mechaniz\w*|verif\w*|assistant|tactic|type\s+theory|dependent\s+type|mathlib|coq|rocq|isabelle|agda|sorry|axiom|kernel|autoformaliz\w*|blueprint|soundness|certified)\b/i;
const LEAN_CONTEXT_NOISE_RE =
  /\b(?:lean\s+(?:manufacturing|startup|production|management|sigma|six\s+sigma|enterprise|software|agile|construction|supply|angle|body|mass|tissue|meat|beef|burn|mixture|combustion|forward|backward|left|right|into|on|against|toward))\b/i;

const GITHUB_URL_RE =
  /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(tree|blob)\/([^/\s)\]}'",;]+)(?:\/([^\s)\]}'",;#?]+))?)?/gi;

const MAX_EPRINT_BYTES = 25 * 1024 * 1024;

export interface ParsedGithubTarget {
  owner: string;
  repo: string;
  requestedRef?: string;
  subdir: string;
  rawUrl: string;
}

export interface MetadataScreenResult {
  isCandidate: boolean;
  strongHits: string[];
  contextualHits: number;
  githubTargets: ParsedGithubTarget[];
  needsFullTextFallback: boolean;
}

export interface ArxivFullTextFallbackResult {
  source: 'e-print' | 'html5' | 'unavailable';
  texFiles: Record<string, string>;
  githubTargets: ParsedGithubTarget[];
}

function cleanRepoSegment(raw: string): string {
  return raw
    .replace(/[.,;:!?)\]}'"]+$/g, '')
    .replace(/\.git$/i, '')
    .trim();
}

function cleanSubdir(raw: string | undefined, kind: string | undefined): string {
  if (!raw) return '';
  let cleaned = raw.replace(/[.,;:!?)\]}'"]+$/g, '').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (kind?.toLowerCase() === 'blob') {
    const idx = cleaned.lastIndexOf('/');
    cleaned = idx > 0 ? cleaned.slice(0, idx) : '';
  }
  return cleaned;
}

const HEX_COMMIT_REF_RE = /^[0-9a-f]{7,40}$/i;

function isCommitShaRef(ref: string | undefined): boolean {
  return Boolean(ref && HEX_COMMIT_REF_RE.test(ref));
}

interface ExtractedTargetCandidate extends ParsedGithubTarget {
  kind?: string;
}

/**
 * Extracts and normalizes GitHub targets from paper text/metadata.
 *
 * When a paper cites multiple URLs for the same `owner/repo` (for example,
 * a root repo link alongside `/blob/<sha>/...` file links, or multiple
 * historical commit-pinned `/blob/<sha1>/...` and `/blob/<sha2>/...` citations):
 * - Prefer unpinned or branch-ref URLs over commit-SHA-pinned citations.
 * - Drop `/blob/...` file deep-links when an unpinned/tree URL for the same repo exists.
 * - Collapse multiple distinct commit-SHA-pinned citations for the same `owner/repo`
 *   to a single unpinned root target (default branch HEAD) so we do not audit multiple
 *   stale historical commits of the same repository from one paper.
 */
export function extractGithubTargetsFromText(text: string): ParsedGithubTarget[] {
  const byRepo = new Map<string, ExtractedTargetCandidate[]>();
  const repoOrder: string[] = [];
  GITHUB_URL_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = GITHUB_URL_RE.exec(text)) !== null) {
    const owner = cleanRepoSegment(m[1] ?? '');
    const repo = cleanRepoSegment(m[2] ?? '');
    const kind = m[3]?.toLowerCase();
    const requestedRef = m[4] ? cleanRepoSegment(m[4]) : undefined;
    const subdir = cleanSubdir(m[5], kind);

    if (!owner || !repo) continue;
    // Ignore GitHub non-repo top-level routes
    const ownerLow = owner.toLowerCase();
    if (
      ownerLow === 'topics' ||
      ownerLow === 'orgs' ||
      ownerLow === 'sponsors' ||
      ownerLow === 'settings' ||
      ownerLow === 'marketplace' ||
      ownerLow === 'features'
    ) {
      continue;
    }

    const repoKey = `${ownerLow}/${repo.toLowerCase()}`;
    let list = byRepo.get(repoKey);
    if (!list) {
      list = [];
      byRepo.set(repoKey, list);
      repoOrder.push(repoKey);
    }
    list.push({
      owner,
      repo,
      requestedRef,
      subdir,
      rawUrl: m[0].replace(/[.,;:!?)\]}'"]+$/g, ''),
      kind,
    });
  }

  const out: ParsedGithubTarget[] = [];
  for (const repoKey of repoOrder) {
    const items = byRepo.get(repoKey)!;
    const nonBlob = items.filter((it) => it.kind !== 'blob');
    const unpinnedRoot = nonBlob.find((it) => !it.requestedRef && !it.subdir);
    const branchTreeTargets = nonBlob.filter((it) => !isCommitShaRef(it.requestedRef));

    // Distinct commit SHAs cited across all URLs for this repo
    const distinctCommitShas = new Set(
      items
        .map((it) => (isCommitShaRef(it.requestedRef) ? it.requestedRef!.toLowerCase() : null))
        .filter((s): s is string => Boolean(s)),
    );

    let chosen: ExtractedTargetCandidate[];
    if (branchTreeTargets.length > 0) {
      // Keep unique non-blob, non-commit-SHA targets (preserving distinct monorepo /tree/<branch>/<subdir> paths),
      // or collapse to the unpinned root if present alongside root-only refs.
      const seenSubdir = new Map<string, ExtractedTargetCandidate>();
      for (const it of branchTreeTargets) {
        const subKey = it.subdir.toLowerCase();
        const prev = seenSubdir.get(subKey);
        if (!prev || (!it.requestedRef && prev.requestedRef)) {
          seenSubdir.set(subKey, it);
        }
      }
      chosen = Array.from(seenSubdir.values());
      // If an unpinned root URL is present and no explicit `/tree/<branch>/<subdir>` monorepo paths exist,
      // keep just the root target.
      if (unpinnedRoot && chosen.every((c) => !c.subdir)) {
        chosen = [unpinnedRoot];
      }
    } else if (distinctCommitShas.size > 1) {
      // Multiple historical commit SHAs cited for the same repo (e.g., /blob/<sha1>/... & /blob/<sha2>/...):
      // audit the repository once at default branch HEAD rather than auditing stale historical commits.
      const first = items[0]!;
      chosen = [
        {
          owner: first.owner,
          repo: first.repo,
          requestedRef: undefined,
          subdir: '',
          rawUrl: `https://github.com/${first.owner}/${first.repo}`,
        },
      ];
    } else {
      // Single commit SHA (or blob-only link on a branch): deduplicate by subdir, preferring /tree/ over /blob/
      const seenSubdir = new Map<string, ExtractedTargetCandidate>();
      for (const it of items) {
        const subKey = it.subdir.toLowerCase();
        const prev = seenSubdir.get(subKey);
        if (!prev || (prev.kind === 'blob' && it.kind !== 'blob')) {
          seenSubdir.set(subKey, it);
        }
      }
      const deduped = Array.from(seenSubdir.values());
      // If all links are `/blob/...` file deep-links into different folders of the same repo, collapse to one repo target
      if (deduped.length > 1 && deduped.every((c) => c.kind === 'blob')) {
        const first = deduped[0]!;
        chosen = [
          {
            owner: first.owner,
            repo: first.repo,
            requestedRef: isCommitShaRef(first.requestedRef) ? undefined : first.requestedRef,
            subdir: '',
            rawUrl: `https://github.com/${first.owner}/${first.repo}`,
          },
        ];
      } else {
        chosen = deduped;
      }
    }

    for (const c of chosen) {
      out.push({
        owner: c.owner,
        repo: c.repo,
        requestedRef: c.requestedRef,
        subdir: c.subdir,
        rawUrl: c.rawUrl,
      });
    }
  }

  return out;
}

function countContextualLeanHits(text: string): number {
  let hits = 0;
  LEAN_WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LEAN_WORD_RE.exec(text)) !== null) {
    const start = Math.max(0, m.index - 140);
    const end = Math.min(text.length, m.index + m[0].length + 140);
    const window = text.slice(start, end);
    const localPhrase = text.slice(Math.max(0, m.index - 10), Math.min(text.length, m.index + 32));
    if (LEAN_CONTEXT_NOISE_RE.test(localPhrase)) continue;
    if (LEAN_CONTEXT_POSITIVE_RE.test(window)) {
      hits += 1;
    }
  }
  return hits;
}

/**
 * Deterministic metadata-first screen for arXiv OAI-PMH records.
 * Avoids bulk full-text scraping by reserving `/e-print/:id` fallback strictly
 * for records with strong Lean signals that lack a GitHub URL in abstract/comments.
 */
export function screenArxivMetadata(record: ArxivOaiRecord): MetadataScreenResult {
  const combined = [record.title, record.abstract, record.comments ?? ''].join('\n');
  const strongHits = LEAN_STRONG_PATTERNS.filter((p) => p.re.test(combined)).map((p) => p.id);
  const contextualHits = countContextualLeanHits(combined);
  const githubTargets = extractGithubTargetsFromText(combined);

  const isCandidate = strongHits.length > 0 || contextualHits > 0;
  const needsFullTextFallback = strongHits.length > 0 && githubTargets.length === 0;

  return {
    isCandidate,
    strongHits,
    contextualHits,
    githubTargets,
    needsFullTextFallback,
  };
}

/**
 * Polite single-paper companion fetch (`e-print` `.tex` first, HTML5 fallback) used
 * for bounded GitHub link recovery and optional manuscript `.tex` alignment.
 */
export async function fetchArxivCompanionAndLinks(
  arxivId: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<ArxivFullTextFallbackResult> {
  const fetchFn = options.fetchImpl ?? fetch;

  try {
    const eprintRes = await fetchFn(`https://arxiv.org/e-print/${encodeURIComponent(arxivId)}`, {
      headers: { 'User-Agent': MONITOR_USER_AGENT },
      redirect: 'follow',
    });
    if (eprintRes.ok) {
      const contentLength = Number(eprintRes.headers.get('content-length') ?? '0');
      if (!contentLength || contentLength <= MAX_EPRINT_BYTES) {
        const bytes = new Uint8Array(await eprintRes.arrayBuffer());
        if (bytes.byteLength <= MAX_EPRINT_BYTES) {
          const extracted = extractTexFromArxivPayload(bytes, `${arxivId}.tex`);
          const texFiles = extracted.texFiles;
          if (Object.keys(texFiles).length > 0) {
            const joined = Object.values(texFiles).join('\n');
            return {
              source: 'e-print',
              texFiles,
              githubTargets: extractGithubTargetsFromText(joined),
            };
          }
        }
      }
    }
  } catch {
    // Fall through to HTML5 fallback
  }

  try {
    const htmlRes = await fetchFn(`https://arxiv.org/html/${encodeURIComponent(arxivId)}`, {
      headers: { 'User-Agent': MONITOR_USER_AGENT },
      redirect: 'follow',
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      return {
        source: 'html5',
        texFiles: {},
        githubTargets: extractGithubTargetsFromText(html),
      };
    }
  } catch {
    // Unavailable
  }

  return {
    source: 'unavailable',
    texFiles: {},
    githubTargets: [],
  };
}
