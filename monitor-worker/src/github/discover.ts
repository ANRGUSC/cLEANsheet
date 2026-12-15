import { classifyExcludedPath } from '../../../src/core';
import { resolveReadOnlyGitHubToken } from '../../../cloudflare-worker/src/github-app';
import { MONITOR_USER_AGENT, type ArxivOaiRecord } from '../arxiv/oai';
import type { ParsedGithubTarget } from '../arxiv/screen';
import type { MonitorEnv } from '../types';

const UPSTREAM_BLOCKLIST_OWNERS = new Set([
  'leanprover',
  'leanprover-community',
  'lean-dojo',
  'google-deepmind',
  'openai',
  'anthropics',
  'math-comp',
  'coq',
  'rocq-prover',
  'isabelle-prover',
]);

const UPSTREAM_BLOCKLIST_REPOS = new Set([
  'anrgusc/cleansheet',
  'anrgusc/lean-engineering-study',
]);

const PREFERRED_LEAN_SUBDIRS = ['lean', 'lean4', 'formalization', 'formal', 'proofs', 'verified', 'src'];

const TITLE_STOPWORDS = new Set([
  'with',
  'from',
  'that',
  'this',
  'their',
  'using',
  'lean',
  'lean4',
  'formal',
  'formalization',
  'formalized',
  'verified',
  'verification',
  'proof',
  'proofs',
  'theorem',
  'theorems',
  'mathlib',
  'paper',
  'study',
  'analysis',
  'based',
  'via',
  'for',
  'and',
  'the',
  'into',
  'over',
  'under',
  'toward',
  'towards',
]);

const SHA40_RE = /^[0-9a-f]{40}$/i;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,120}$/;

export interface GitHubTreeBlob {
  path: string;
  size: number;
}

export interface GitHubRepoMeta {
  owner: string;
  repo: string;
  defaultBranch: string;
  description: string;
  createdAt: string | null;
  pushedAt: string | null;
  licenseSpdx: string | null;
  isPrivate: boolean;
  isFork: boolean;
}

export interface AttributionResult {
  score: number;
  passed: boolean;
  signals: {
    arxivIdMatch: boolean;
    titleOverlapCount: number;
    titleOverlapRatio: number;
    authorLastNameMatch: boolean;
    staleBaselinePenalty: boolean;
    foreignArxivIdPenalty: boolean;
  };
}

export interface DiscoveredLeanRepo {
  ok: true;
  meta: GitHubRepoMeta;
  commitSha: string;
  defaultBranchHeadSha: string;
  subdir: string;
  allPaths: string[];
  blobs: GitHubTreeBlob[];
  readmeText: string;
  attribution: AttributionResult;
}

export interface DiscoveryRejection {
  ok: false;
  code:
    | 'BLOCKLISTED_UPSTREAM'
    | 'INVALID_TARGET'
    | 'GITHUB_NOT_FOUND'
    | 'GITHUB_PRIVATE'
    | 'NO_LEAN_PROJECT'
    | 'LOW_ATTRIBUTION'
    | 'GITHUB_API_ERROR';
  reason: string;
  attribution?: AttributionResult;
}

export type DiscoveryOutcome = DiscoveredLeanRepo | DiscoveryRejection;

export function isBlockedUpstreamRepo(owner: string, repo: string): boolean {
  const o = owner.toLowerCase();
  const full = `${o}/${repo.toLowerCase()}`;
  return UPSTREAM_BLOCKLIST_OWNERS.has(o) || UPSTREAM_BLOCKLIST_REPOS.has(full);
}

function isLeanManifestFile(filename: string): boolean {
  const low = filename.toLowerCase();
  return low === 'lean-toolchain' || low === 'lakefile.toml' || low === 'lakefile.lean';
}

/**
 * Resolves the Lean 4 project root directory within a repository tree.
 * Returns `''` for root projects, a relative posix subdir for nested monorepos, or `null` if no Lean 4 project exists.
 */
export function detectLeanSubdir(allPaths: readonly string[], requestedSubdir = ''): string | null {
  const normReq = requestedSubdir.trim().replace(/^\/+|\/+$/g, '');
  const dirMarkers = new Map<string, { hasManifest: boolean; hasLean: boolean }>();

  for (const rawPath of allPaths) {
    const p = rawPath.replace(/^\/+/, '');
    if (classifyExcludedPath(p)) continue;
    const slash = p.lastIndexOf('/');
    const dir = slash >= 0 ? p.slice(0, slash) : '';
    const base = slash >= 0 ? p.slice(slash + 1) : p;

    if (isLeanManifestFile(base)) {
      const entry = dirMarkers.get(dir) ?? { hasManifest: false, hasLean: false };
      entry.hasManifest = true;
      dirMarkers.set(dir, entry);
    } else if (base.toLowerCase().endsWith('.lean')) {
      // Attribute `.lean` presence up to the directory and its ancestors so `Main/Foo.lean` counts for root or `lean/`
      let cur = dir;
      while (true) {
        const entry = dirMarkers.get(cur) ?? { hasManifest: false, hasLean: false };
        entry.hasLean = true;
        dirMarkers.set(cur, entry);
        if (!cur) break;
        const parentSlash = cur.lastIndexOf('/');
        cur = parentSlash >= 0 ? cur.slice(0, parentSlash) : '';
      }
    }
  }

  const isValidDir = (dir: string): boolean => {
    const m = dirMarkers.get(dir);
    return Boolean(m?.hasManifest && m.hasLean);
  };

  if (normReq && isValidDir(normReq)) {
    return normReq;
  }
  if (isValidDir('')) {
    return '';
  }

  // Collect nested candidates (depth <= 2) with both a Lean manifest and at least one `.lean` file
  const candidates = Array.from(dirMarkers.entries())
    .filter(([dir, m]) => dir !== '' && m.hasManifest && m.hasLean && dir.split('/').length <= 2)
    .map(([dir]) => dir);

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  // Prefer conventional subdirectory names (`lean`, `formalization`, etc.)
  candidates.sort((a, b) => {
    const aSeg = a.split('/')[0]?.toLowerCase() ?? a.toLowerCase();
    const bSeg = b.split('/')[0]?.toLowerCase() ?? b.toLowerCase();
    const aIdx = PREFERRED_LEAN_SUBDIRS.indexOf(aSeg);
    const bIdx = PREFERRED_LEAN_SUBDIRS.indexOf(bSeg);
    const aRank = aIdx >= 0 ? aIdx : 99;
    const bRank = bIdx >= 0 ? bIdx : 99;
    if (aRank !== bRank) return aRank - bRank;
    return a.length - b.length || a.localeCompare(b);
  });

  return candidates[0]!;
}

function tokenizeSignificantWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !TITLE_STOPWORDS.has(w));
  return Array.from(new Set(words));
}

const ARXIV_ID_REF_RE =
  /(?:arxiv:\s*|arxiv\.org\/(?:abs|pdf|html|src)\/)(\d{4}\.\d{4,5})(?:v\d+)?\b/gi;

function decodeLatexAndDiacritics(raw: string, expandGermanUmlauts: boolean): string {
  let s = raw;
  // Umlaut LaTeX commands: `\"a`, `{\"a}`, `\"{a}`
  s = s.replace(/\{\s*\\"(?:\{([A-Za-z])\}|([A-Za-z]))\s*\}/g, (_m, a: string | undefined, b: string | undefined) => {
    const ch = a ?? b ?? '';
    return expandGermanUmlauts && /[aouAOU]/.test(ch) ? `${ch}e` : ch;
  });
  s = s.replace(/\\"(?:\{([A-Za-z])\}|([A-Za-z]))/g, (_m, a: string | undefined, b: string | undefined) => {
    const ch = a ?? b ?? '';
    return expandGermanUmlauts && /[aouAOU]/.test(ch) ? `${ch}e` : ch;
  });
  // Other LaTeX diacritic accents: `\'e`, `\`e`, `\^o`, `\~n`, `\=a`, `\.z`, `\c{c}`, `\v{s}`, `\u{a}`, `\H{o}`, `\r{a}`, `\k{a}`, `\d{a}`
  s = s.replace(/\\['`^~=.](?:\{([A-Za-z])\}|([A-Za-z]))/g, (_m, a: string | undefined, b: string | undefined) => a ?? b ?? '');
  s = s.replace(/\\[cvuHrkdb]\{([A-Za-z])\}/g, '$1');
  s = s.replace(/\\[cvuHrkdb]\s+([A-Za-z])/g, '$1');
  // Special LaTeX letters: `{\l}`, `\l`, `{\o}`, `\o`, `\ss`, `\ae`, `\oe`, `\aa`
  s = s.replace(/\{\\([lLoO])\}/g, '$1');
  s = s.replace(/\\([lLoO])(?![A-Za-z])/g, '$1');
  s = s.replace(/\{\\ss\}|\\ss(?![A-Za-z])/g, 'ss');
  s = s.replace(/\{\\([aAoO][eE])\}|\\([aAoO][eE])(?![A-Za-z])/g, (_m, a: string | undefined, b: string | undefined) => a ?? b ?? '');
  s = s.replace(/\{\\[aA][aA]\}|\\[aA][aA](?![A-Za-z])/g, 'a');
  // Remove remaining LaTeX grouping braces around letters
  s = s.replace(/[{}]/g, '');

  // Unicode German umlaut digraph expansion (before NFD strips diacritics)
  if (expandGermanUmlauts) {
    s = s
      .replace(/ä/g, 'ae')
      .replace(/Ä/g, 'Ae')
      .replace(/ö/g, 'oe')
      .replace(/Ö/g, 'Oe')
      .replace(/ü/g, 'ue')
      .replace(/Ü/g, 'Ue');
  }

  // Non-decomposing Latin characters + NFD combining mark stripping
  return s
    .replace(/[łŁ]/g, 'l')
    .replace(/[øØ]/g, 'o')
    .replace(/ß/g, 'ss')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe')
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function extractArxivIdsFromText(text: string): string[] {
  const ids = new Set<string>();
  ARXIV_ID_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ARXIV_ID_REF_RE.exec(text)) !== null) {
    if (m[1]) ids.add(m[1].toLowerCase());
  }
  return Array.from(ids);
}

function extractLastNames(authors: readonly string[]): string[] {
  const out: string[] = [];
  for (const author of authors) {
    for (const expandUmlauts of [false, true]) {
      const normalized = decodeLatexAndDiacritics(author, expandUmlauts);
      const parts = normalized
        .replace(/[^A-Za-z\s-]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const last = parts[parts.length - 1]?.toLowerCase();
      if (last && last.length >= 3) {
        out.push(last);
      }
    }
  }
  return Array.from(new Set(out));
}

/**
 * Computes a transparent deterministic attribution score checking whether a linked GitHub
 * repository plausibly belongs to the arXiv paper (rather than a cited library or baseline).
 */
export function computeRepoAttribution(
  record: ArxivOaiRecord,
  meta: GitHubRepoMeta,
  readmeText: string,
  minScore = 0.25,
): AttributionResult {
  const rawCorpus = `${meta.owner} ${meta.repo} ${meta.description} ${readmeText.slice(0, 12_000)}`;
  const corpus = decodeLatexAndDiacritics(rawCorpus, false).toLowerCase();
  const baseId = record.arxivId.replace(/v\d+$/i, '').toLowerCase();
  const arxivIdMatch = corpus.includes(baseId);

  const titleTokens = tokenizeSignificantWords(decodeLatexAndDiacritics(record.title, false));
  const matchedTitleTokens = titleTokens.filter((tok) => corpus.includes(tok));
  const titleOverlapCount = matchedTitleTokens.length;
  const titleOverlapRatio = titleTokens.length > 0 ? titleOverlapCount / titleTokens.length : 0;

  const lastNames = extractLastNames(record.authors);
  const authorLastNameMatch = lastNames.some((ln) => corpus.includes(ln));

  const leadCorpus = `${meta.description} ${readmeText.slice(0, 4_000)}`;
  const foreignArxivIds = extractArxivIdsFromText(leadCorpus).filter((id) => id !== baseId);
  const foreignArxivIdPenalty =
    !arxivIdMatch && !authorLastNameMatch && titleOverlapRatio < 0.75 && foreignArxivIds.length > 0;

  let staleBaselinePenalty = false;
  if (meta.pushedAt && record.v1SubmittedAt) {
    const pushedMs = Date.parse(meta.pushedAt);
    const submittedMs = Date.parse(record.v1SubmittedAt);
    const monthsBefore = (submittedMs - pushedMs) / (1000 * 60 * 60 * 24 * 30.4);
    if (Number.isFinite(monthsBefore) && monthsBefore > 18 && !arxivIdMatch && !authorLastNameMatch) {
      staleBaselinePenalty = true;
    }
  }

  let score = 0;
  if (arxivIdMatch) score += 0.7;
  if (titleOverlapCount >= 3 || titleOverlapRatio >= 0.45) {
    score += 0.45;
  } else if (titleOverlapCount >= 2 || titleOverlapRatio >= 0.25) {
    score += 0.3;
  } else if (titleOverlapCount === 1) {
    score += 0.12;
  }
  if (authorLastNameMatch) score += 0.25;
  if (staleBaselinePenalty) score -= 0.4;
  if (foreignArxivIdPenalty) score -= 0.3;

  const clamped = Math.max(0, Math.min(1, Number(score.toFixed(3))));
  return {
    score: clamped,
    passed: clamped >= minScore,
    signals: {
      arxivIdMatch,
      titleOverlapCount,
      titleOverlapRatio: Number(titleOverlapRatio.toFixed(3)),
      authorLastNameMatch,
      staleBaselinePenalty,
      foreignArxivIdPenalty,
    },
  };
}

function buildGitHubHeaders(token: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': MONITOR_USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export interface PublicGitHubContactHint {
  profileUrl: string;
  displayName: string | null;
  publicEmail: string | null;
  blog: string | null;
  company: string | null;
}

/**
 * Looks up ONLY self-published public GitHub profile fields (`GET /users/:login`)
 * for operator convenience in the private digest email. Never scrapes papers or commits,
 * and never persists contact fields into public `feed_entries` or R2 snapshots.
 */
export async function fetchPublicGitHubContactHint(
  owner: string,
  env: MonitorEnv,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<PublicGitHubContactHint | null> {
  if (!SAFE_SEGMENT_RE.test(owner)) return null;
  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const token = await resolveReadOnlyGitHubToken(env, fetchFn);
    const res = await fetchFn(`https://api.github.com/users/${encodeURIComponent(owner)}`, {
      headers: buildGitHubHeaders(token ?? null),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      html_url?: string;
      name?: string | null;
      email?: string | null;
      blog?: string | null;
      company?: string | null;
    };
    return {
      profileUrl: data.html_url || `https://github.com/${encodeURIComponent(owner)}`,
      displayName: data.name?.trim() || null,
      publicEmail: data.email?.trim() || null,
      blog: data.blog?.trim() || null,
      company: data.company?.trim() || null,
    };
  } catch {
    return null;
  }
}

export async function discoverAndVerifyGithubTarget(
  record: ArxivOaiRecord,
  target: ParsedGithubTarget,
  env: MonitorEnv,
  options: { fetchImpl?: typeof fetch; minAttributionScore?: number } = {},
): Promise<DiscoveryOutcome> {
  const fetchFn = options.fetchImpl ?? fetch;

  if (!SAFE_SEGMENT_RE.test(target.owner) || !SAFE_SEGMENT_RE.test(target.repo)) {
    return {
      ok: false,
      code: 'INVALID_TARGET',
      reason: `Unsafe GitHub target segments: ${target.owner}/${target.repo}`,
    };
  }

  if (isBlockedUpstreamRepo(target.owner, target.repo)) {
    return {
      ok: false,
      code: 'BLOCKLISTED_UPSTREAM',
      reason: `Skipped known upstream/shared repository ${target.owner}/${target.repo}.`,
    };
  }

  const token = await resolveReadOnlyGitHubToken(env, fetchFn);
  const headers = buildGitHubHeaders(token ?? null);
  const repoUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;

  const metaRes = await fetchFn(repoUrl, { headers });
  if (metaRes.status === 404) {
    return {
      ok: false,
      code: 'GITHUB_NOT_FOUND',
      reason: `Repository ${target.owner}/${target.repo} not found (HTTP 404).`,
    };
  }
  if (!metaRes.ok) {
    return {
      ok: false,
      code: 'GITHUB_API_ERROR',
      reason: `GitHub metadata lookup failed with HTTP ${metaRes.status}.`,
    };
  }

  const metaJson = (await metaRes.json()) as {
    owner?: { login?: string };
    name?: string;
    default_branch?: string;
    description?: string | null;
    created_at?: string | null;
    pushed_at?: string | null;
    private?: boolean;
    fork?: boolean;
    license?: { spdx_id?: string | null } | null;
  };

  if (metaJson.private) {
    return {
      ok: false,
      code: 'GITHUB_PRIVATE',
      reason: `Repository ${target.owner}/${target.repo} is private.`,
    };
  }

  const canonicalOwner = metaJson.owner?.login ?? target.owner;
  const canonicalRepo = metaJson.name ?? target.repo;
  const defaultBranch = metaJson.default_branch ?? 'main';

  const meta: GitHubRepoMeta = {
    owner: canonicalOwner,
    repo: canonicalRepo,
    defaultBranch,
    description: metaJson.description ?? '',
    createdAt: metaJson.created_at ?? null,
    pushedAt: metaJson.pushed_at ?? null,
    licenseSpdx: metaJson.license?.spdx_id ?? null,
    isPrivate: Boolean(metaJson.private),
    isFork: Boolean(metaJson.fork),
  };

  // Resolve pinned 40-char commit SHA (prefer requested ref if valid, otherwise default branch)
  const refToResolve = target.requestedRef || defaultBranch;
  const commitRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/commits/${encodeURIComponent(refToResolve)}`,
    { headers },
  );
  let resolvedSha = '';
  if (commitRes.ok) {
    const commitJson = (await commitRes.json()) as { sha?: string };
    resolvedSha = commitJson.sha ?? '';
  } else if (refToResolve !== defaultBranch) {
    const fallbackRes = await fetchFn(
      `https://api.github.com/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/commits/${encodeURIComponent(defaultBranch)}`,
      { headers },
    );
    if (fallbackRes.ok) {
      const commitJson = (await fallbackRes.json()) as { sha?: string };
      resolvedSha = commitJson.sha ?? '';
    }
  }

  if (!SHA40_RE.test(resolvedSha)) {
    return {
      ok: false,
      code: 'GITHUB_API_ERROR',
      reason: `Could not resolve a pinned 40-char commit SHA for ${canonicalOwner}/${canonicalRepo}@${refToResolve}.`,
    };
  }

  // Fetch recursive Git tree
  const treeRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/git/trees/${encodeURIComponent(resolvedSha)}?recursive=1`,
    { headers },
  );
  if (!treeRes.ok) {
    return {
      ok: false,
      code: 'GITHUB_API_ERROR',
      reason: `Failed to fetch Git tree for ${canonicalOwner}/${canonicalRepo}@${resolvedSha.slice(0, 8)} (HTTP ${treeRes.status}).`,
    };
  }

  const treeJson = (await treeRes.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number }>;
  };
  const blobs: GitHubTreeBlob[] = (treeJson.tree ?? [])
    .filter((entry) => entry.type === 'blob' && typeof entry.path === 'string' && entry.path.length > 0)
    .map((entry) => ({
      path: entry.path!,
      size: typeof entry.size === 'number' ? entry.size : 0,
    }));
  const allPaths = blobs.map((b) => b.path);

  const detectedSubdir = detectLeanSubdir(allPaths, target.subdir);
  if (detectedSubdir === null) {
    return {
      ok: false,
      code: 'NO_LEAN_PROJECT',
      reason: `Repository ${canonicalOwner}/${canonicalRepo} does not contain a Lean 4 manifest (lean-toolchain / lakefile.*) with .lean files.`,
    };
  }

  // Fetch README for attribution verification
  let readmeText = '';
  const readmePath =
    allPaths.find((p) => p.toLowerCase() === 'readme.md') ??
    allPaths.find((p) => (detectedSubdir ? p.toLowerCase() === `${detectedSubdir.toLowerCase()}/readme.md` : false)) ??
    allPaths.find((p) => /^readme(\.[a-z0-9]+)?$/i.test(p));

  if (readmePath) {
    const encodedReadme = readmePath
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    try {
      const rawRes = await fetchFn(
        `https://raw.githubusercontent.com/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/${encodeURIComponent(resolvedSha)}/${encodedReadme}`,
        { headers: { 'User-Agent': MONITOR_USER_AGENT } },
      );
      if (rawRes.ok) {
        readmeText = await rawRes.text();
      }
    } catch {
      // Non-fatal: proceed with description/name attribution
    }
  }

  const attribution = computeRepoAttribution(
    record,
    meta,
    readmeText,
    options.minAttributionScore ?? 0.25,
  );
  if (!attribution.passed) {
    return {
      ok: false,
      code: 'LOW_ATTRIBUTION',
      reason: `Attribution score ${attribution.score} below threshold for ${canonicalOwner}/${canonicalRepo} vs arXiv:${record.arxivId}.`,
      attribution,
    };
  }

  return {
    ok: true,
    meta,
    commitSha: resolvedSha.toLowerCase(),
    defaultBranchHeadSha: resolvedSha.toLowerCase(),
    subdir: detectedSubdir,
    allPaths,
    blobs,
    readmeText,
    attribution,
  };
}
