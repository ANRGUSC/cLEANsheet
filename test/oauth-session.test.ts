import { describe, expect, it } from 'vitest';
import type { ScorecardReportV1 } from '../src/core/types';
import {
  buildOAuthReturnUrl,
  consumePendingOAuthTarget,
  extractOAuthReturnTarget,
  loadStoredOAuthSession,
  mergeOAuthRedirectSearch,
  OAUTH_PENDING_TARGET_STORAGE_KEY,
  OAUTH_PENDING_TARGET_TTL_MS,
  OAUTH_SESSION_STORAGE_KEY,
  savePendingOAuthTarget,
  saveStoredOAuthSession,
  type StorageLike,
} from '../src/ui/oauth-session';

function makeMemoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

const PINNED_SHA = 'ce0505ec79f00011133b8b72aae54d825bccc8bc';

const EMPTY_FORM = {
  repoInput: '',
  ref: '',
  subdir: '',
  companionTexPath: '',
  arxivId: '',
};

describe('OAuth session persistence & pinned ref preservation (#4)', () => {
  it('stores OAuth session in localStorage so sibling tabs share sign-in, and migrates legacy sessionStorage', () => {
    const local = makeMemoryStorage();
    const session = makeMemoryStorage();
    const nowMs = Date.parse('2026-12-15T06:00:00Z');
    const validSession = {
      sessionToken: 'cs1.payload.sig',
      login: 'octo-reviewer',
      expiresAt: '2026-12-16T06:00:00Z',
    };

    // Legacy sessionStorage entry is migrated automatically to localStorage
    session.setItem(OAUTH_SESSION_STORAGE_KEY, JSON.stringify(validSession));
    const migrated = loadStoredOAuthSession(local, session, nowMs);
    expect(migrated).toEqual(validSession);
    expect(local.getItem(OAUTH_SESSION_STORAGE_KEY)).toBeTruthy();
    expect(session.getItem(OAUTH_SESSION_STORAGE_KEY)).toBeNull();

    // A second tab (fresh empty sessionStorage, shared localStorage) sees the signed-in session
    const secondTabSession = makeMemoryStorage();
    expect(loadStoredOAuthSession(local, secondTabSession, nowMs)).toEqual(validSession);

    // Signing out clears both storages
    saveStoredOAuthSession(undefined, local, session);
    expect(loadStoredOAuthSession(local, secondTabSession, nowMs)).toBeUndefined();
  });

  it('evicts expired OAuth sessions from storage', () => {
    const local = makeMemoryStorage();
    const session = makeMemoryStorage();
    const nowMs = Date.parse('2026-12-16T07:00:00Z');
    saveStoredOAuthSession(
      {
        sessionToken: 'cs1.expired.sig',
        login: 'octo-reviewer',
        expiresAt: '2026-12-16T06:00:00Z',
      },
      local,
      session,
    );

    expect(loadStoredOAuthSession(local, session, nowMs)).toBeUndefined();
    expect(local.getItem(OAUTH_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('builds canonical returnTo URL pinning commitSha and subdir even if window.location.search is bare', () => {
    const report = {
      target: {
        sourceKind: 'github-public',
        owner: 'SovereignWallet-Network',
        repo: 'metamui-research-public',
        requestedRef: PINNED_SHA,
        commitSha: PINNED_SHA,
        subdir: 'voting/lean',
        isBehindDefaultBranchHead: true,
      },
    } as unknown as ScorecardReportV1;

    const target = extractOAuthReturnTarget(report, EMPTY_FORM, '');
    const returnUrl = buildOAuthReturnUrl(
      'https://anrgusc.github.io',
      '/cLEANsheet/',
      '',
      target,
    );

    const parsed = new URL(returnUrl);
    expect(parsed.origin + parsed.pathname).toBe('https://anrgusc.github.io/cLEANsheet/');
    expect(parsed.searchParams.get('repo')).toBe('SovereignWallet-Network/metamui-research-public');
    expect(parsed.searchParams.get('ref')).toBe(PINNED_SHA);
    expect(parsed.searchParams.get('subdir')).toBe('voting/lean');
  });

  it('restores pinned repo/ref/subdir when an OAuth redirect drops query parameters or omits ref=', () => {
    const store = makeMemoryStorage();
    const nowMs = Date.parse('2026-12-15T06:00:00Z');
    const pendingTarget = {
      repo: 'SovereignWallet-Network/metamui-research-public',
      ref: PINNED_SHA,
      subdir: 'voting/lean',
    };

    // Case 1: OAuth callback landed on bare /cLEANsheet/ with empty search
    savePendingOAuthTarget(pendingTarget, store, nowMs);
    const consumed1 = consumePendingOAuthTarget(store, nowMs + 10_000);
    expect(consumed1).toEqual(pendingTarget);
    // One-shot consumption clears storage
    expect(store.getItem(OAUTH_PENDING_TARGET_STORAGE_KEY)).toBeNull();

    const restoredBare = mergeOAuthRedirectSearch('', consumed1);
    const parsedBare = new URLSearchParams(restoredBare);
    expect(parsedBare.get('repo')).toBe('SovereignWallet-Network/metamui-research-public');
    expect(parsedBare.get('ref')).toBe(PINNED_SHA);
    expect(parsedBare.get('subdir')).toBe('voting/lean');

    // Case 2: OAuth callback preserved repo= but dropped ref=
    const restoredMissingRef = mergeOAuthRedirectSearch(
      '?repo=SovereignWallet-Network%2Fmetamui-research-public',
      pendingTarget,
    );
    const parsedMissingRef = new URLSearchParams(restoredMissingRef);
    expect(parsedMissingRef.get('ref')).toBe(PINNED_SHA);
    expect(parsedMissingRef.get('subdir')).toBe('voting/lean');

    // Case 3: URL already carries explicit repo & ref -> preserve URL untouched
    const explicitSearch = `?repo=SovereignWallet-Network%2Fmetamui-research-public&ref=${'a'.repeat(40)}&subdir=other`;
    expect(mergeOAuthRedirectSearch(explicitSearch, pendingTarget)).toBe(explicitSearch);
  });

  it('ignores expired pending OAuth return targets', () => {
    const store = makeMemoryStorage();
    const nowMs = Date.parse('2026-12-15T06:00:00Z');
    savePendingOAuthTarget(
      { repo: 'SovereignWallet-Network/metamui-research-public', ref: PINNED_SHA },
      store,
      nowMs,
    );
    expect(consumePendingOAuthTarget(store, nowMs + OAUTH_PENDING_TARGET_TTL_MS + 1)).toBeUndefined();
  });
});
