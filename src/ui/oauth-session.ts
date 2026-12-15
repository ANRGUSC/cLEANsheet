import type { ScorecardReportV1 } from '../core/types';
import type { GitHubOAuthSession } from './components/dynamic-panel';
import type { FormValues } from './components/input-form';

export const OAUTH_SESSION_STORAGE_KEY = 'cleansheet.oauthSession.v1';
export const OAUTH_PENDING_TARGET_STORAGE_KEY = 'cleansheet.oauthPendingTarget.v1';
export const OAUTH_PENDING_TARGET_TTL_MS = 15 * 60 * 1000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OAuthReturnTarget {
  repo?: string;
  ref?: string;
  subdir?: string;
  tex?: string;
  arxiv?: string;
}

interface StoredPendingOAuthTarget extends OAuthReturnTarget {
  savedAtMs: number;
}

function defaultLocalStorage(): StorageLike | undefined {
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function defaultSessionStorage(): StorageLike | undefined {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

export function parseStoredOAuthSession(
  raw: string | null,
  nowMs: number = Date.now(),
): { session?: GitHubOAuthSession; expired: boolean } {
  if (!raw) return { expired: false };
  try {
    const parsed = JSON.parse(raw) as Partial<GitHubOAuthSession>;
    if (!parsed || typeof parsed.sessionToken !== 'string' || typeof parsed.login !== 'string') {
      return { expired: false };
    }
    if (!parsed.sessionToken || !parsed.login) {
      return { expired: false };
    }
    if (parsed.expiresAt && Date.parse(parsed.expiresAt) <= nowMs) {
      return { expired: true };
    }
    return {
      session: {
        sessionToken: parsed.sessionToken,
        login: parsed.login,
        expiresAt: parsed.expiresAt,
      },
      expired: false,
    };
  } catch {
    return { expired: false };
  }
}

/**
 * Loads the 24-hour cLEANsheet-scoped OAuth session token (`cs1.*`), preferring
 * `localStorage` so the signed-in state works across tabs and survives COOP-severed
 * popup fallbacks. Transparently migrates any legacy `sessionStorage` entry.
 */
export function loadStoredOAuthSession(
  localStore: StorageLike | undefined = defaultLocalStorage(),
  sessionStore: StorageLike | undefined = defaultSessionStorage(),
  nowMs: number = Date.now(),
): GitHubOAuthSession | undefined {
  try {
    const localRaw = localStore?.getItem(OAUTH_SESSION_STORAGE_KEY) ?? null;
    if (localRaw) {
      const { session, expired } = parseStoredOAuthSession(localRaw, nowMs);
      if (session) return session;
      if (expired) {
        try {
          localStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
          sessionStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
        } catch {
          // Ignore storage restrictions
        }
        return undefined;
      }
    }
  } catch {
    // Fall through to legacy sessionStorage check
  }

  try {
    const legacyRaw = sessionStore?.getItem(OAUTH_SESSION_STORAGE_KEY) ?? null;
    if (!legacyRaw) return undefined;
    const { session, expired } = parseStoredOAuthSession(legacyRaw, nowMs);
    if (expired) {
      sessionStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
      return undefined;
    }
    if (session) {
      // Migrate legacy sessionStorage token to localStorage so sibling tabs see it too
      try {
        localStore?.setItem(OAUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
        sessionStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
      } catch {
        // Keep legacy copy if localStorage is unavailable
      }
      return session;
    }
  } catch {
    // Ignore storage restrictions
  }

  return undefined;
}

export function saveStoredOAuthSession(
  session: GitHubOAuthSession | undefined,
  localStore: StorageLike | undefined = defaultLocalStorage(),
  sessionStore: StorageLike | undefined = defaultSessionStorage(),
): void {
  if (!session) {
    try {
      localStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage restrictions
    }
    try {
      sessionStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage restrictions
    }
    return;
  }

  const serialized = JSON.stringify(session);
  try {
    if (localStore) {
      localStore.setItem(OAUTH_SESSION_STORAGE_KEY, serialized);
      try {
        sessionStore?.removeItem(OAUTH_SESSION_STORAGE_KEY);
      } catch {
        // Ignore cleanup failure
      }
      return;
    }
  } catch {
    // Fall back to sessionStorage if localStorage is blocked/full
  }

  try {
    sessionStore?.setItem(OAUTH_SESSION_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage restrictions
  }
}

export function extractOAuthReturnTarget(
  report: ScorecardReportV1 | undefined,
  formValues: Pick<FormValues, 'repoInput' | 'ref' | 'subdir' | 'companionTexPath' | 'arxivId'>,
  currentSearch: string,
): OAuthReturnTarget {
  if (report && report.target.sourceKind !== 'local-zip' && report.target.owner && report.target.repo) {
    return {
      repo: `${report.target.owner}/${report.target.repo}`,
      ref: report.target.commitSha || report.target.requestedRef || undefined,
      subdir: report.target.subdir || undefined,
      tex: report.target.companionTexPath || undefined,
      arxiv: report.target.arxivId || undefined,
    };
  }

  const repoInput = formValues.repoInput.trim();
  if (repoInput) {
    return {
      repo: repoInput,
      ref: formValues.ref.trim() || undefined,
      subdir: formValues.subdir.trim() || undefined,
      tex: formValues.companionTexPath.trim() || undefined,
      arxiv: formValues.arxivId.trim() || undefined,
    };
  }

  const params = new URLSearchParams(currentSearch);
  return {
    repo: params.get('repo')?.trim() || undefined,
    ref: params.get('ref')?.trim() || undefined,
    subdir: params.get('subdir')?.trim() || undefined,
    tex: params.get('tex')?.trim() || undefined,
    arxiv: params.get('arxiv')?.trim() || undefined,
  };
}

/**
 * Builds the canonical `returnTo` URL passed to `/auth/github/start`, explicitly
 * pinning `repo`, `ref` (resolved commit SHA when available), `subdir`, `tex`, and `arxiv`
 * so OAuth round-trips never drop a pinned non-default commit or subdirectory.
 */
export function buildOAuthReturnUrl(
  origin: string,
  pathname: string,
  currentSearch: string,
  target: OAuthReturnTarget,
): string {
  const params = new URLSearchParams(currentSearch);
  if (target.repo) {
    params.set('repo', target.repo);
    if (target.ref) {
      params.set('ref', target.ref);
    } else {
      params.delete('ref');
    }
    if (target.subdir) {
      params.set('subdir', target.subdir);
    } else {
      params.delete('subdir');
    }
    if (target.tex) {
      params.set('tex', target.tex);
    } else {
      params.delete('tex');
    }
    if (target.arxiv) {
      params.set('arxiv', target.arxiv);
    } else {
      params.delete('arxiv');
    }
  }
  const qs = params.toString();
  return `${origin}${pathname}${qs ? `?${qs}` : ''}`;
}

export function savePendingOAuthTarget(
  target: OAuthReturnTarget,
  store: StorageLike | undefined = defaultLocalStorage(),
  nowMs: number = Date.now(),
): void {
  if (!store || !target.repo) return;
  try {
    const record: StoredPendingOAuthTarget = {
      repo: target.repo,
      ref: target.ref,
      subdir: target.subdir,
      tex: target.tex,
      arxiv: target.arxiv,
      savedAtMs: nowMs,
    };
    store.setItem(OAUTH_PENDING_TARGET_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage restrictions
  }
}

export function consumePendingOAuthTarget(
  store: StorageLike | undefined = defaultLocalStorage(),
  nowMs: number = Date.now(),
): OAuthReturnTarget | undefined {
  if (!store) return undefined;
  let raw: string | null = null;
  try {
    raw = store.getItem(OAUTH_PENDING_TARGET_STORAGE_KEY);
    store.removeItem(OAUTH_PENDING_TARGET_STORAGE_KEY);
  } catch {
    return undefined;
  }
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPendingOAuthTarget>;
    if (!parsed || typeof parsed.savedAtMs !== 'number' || !parsed.repo) return undefined;
    if (nowMs - parsed.savedAtMs > OAUTH_PENDING_TARGET_TTL_MS || parsed.savedAtMs > nowMs + 60_000) {
      return undefined;
    }
    return {
      repo: parsed.repo,
      ref: parsed.ref || undefined,
      subdir: parsed.subdir || undefined,
      tex: parsed.tex || undefined,
      arxiv: parsed.arxiv || undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Restores a saved pending OAuth target into the post-callback query string if the
 * redirect returned without `repo` or dropped the pinned `ref` for the same repository.
 * Explicit `repo` + `ref` parameters already present in `currentSearch` always win.
 */
export function mergeOAuthRedirectSearch(
  currentSearch: string,
  pending: OAuthReturnTarget | undefined,
): string {
  if (!pending?.repo) return currentSearch;

  const params = new URLSearchParams(currentSearch);
  const currentRepo = params.get('repo')?.trim();
  const currentRef = params.get('ref')?.trim();

  if (!currentRepo) {
    params.set('repo', pending.repo);
    if (pending.ref) params.set('ref', pending.ref);
    if (pending.subdir) params.set('subdir', pending.subdir);
    if (pending.tex) params.set('tex', pending.tex);
    if (pending.arxiv) params.set('arxiv', pending.arxiv);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }

  if (currentRepo.toLowerCase() === pending.repo.toLowerCase() && !currentRef && pending.ref) {
    params.set('ref', pending.ref);
    if (!params.get('subdir')?.trim() && pending.subdir) params.set('subdir', pending.subdir);
    if (!params.get('tex')?.trim() && pending.tex) params.set('tex', pending.tex);
    if (!params.get('arxiv')?.trim() && pending.arxiv) params.set('arxiv', pending.arxiv);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }

  return currentSearch;
}
