import { TOOL_META } from '../../src/core';

export interface GitHubAppEnv {
  /** GitHub App numeric ID (or Client ID) from ANRGUSC org GitHub App settings. */
  GITHUB_APP_ID?: string;
  /** GitHub App Installation ID scoped to ANRGUSC/cLEANsheet. */
  GITHUB_APP_INSTALLATION_ID?: string;
  /** GitHub App private key PEM (accepts both GitHub's default PKCS#1 RSA PRIVATE KEY and PKCS#8 PRIVATE KEY). */
  GITHUB_APP_PRIVATE_KEY?: string;
  /** Optional legacy fallback PAT with read-only public-repo access. */
  GITHUB_READONLY_TOKEN?: string;
  /** Optional legacy fallback PAT with actions:write on ANRGUSC/cLEANsheet. */
  GITHUB_DISPATCH_TOKEN?: string;
}

const WORKER_USER_AGENT = `cLEANsheet/${TOOL_META.version} (+${TOOL_META.repoUrl})`;

interface CachedInstallationToken {
  cacheKey: string;
  token: string;
  expiresAtMs: number;
}

let cachedInstallToken: CachedInstallationToken | null = null;

/** Clears the in-memory installation token cache (primarily for unit tests). */
export function resetGitHubAppTokenCache(): void {
  cachedInstallToken = null;
}

export function isGitHubAppConfigured(env: GitHubAppEnv): boolean {
  return Boolean(
    env.GITHUB_APP_ID?.trim() &&
      env.GITHUB_APP_INSTALLATION_ID?.trim() &&
      env.GITHUB_APP_PRIVATE_KEY?.trim(),
  );
}

function encodeDerLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function derWrap(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), encodeDerLength(content.byteLength), content);
}

/**
 * Wraps a PKCS#1 RSAPrivateKey DER buffer inside a PKCS#8 PrivateKeyInfo ASN.1 structure
 * so GitHub's default `-----BEGIN RSA PRIVATE KEY-----` PEM files can be imported directly
 * into Web Crypto `crypto.subtle.importKey('pkcs8', ...)` without requiring OpenSSL conversion.
 */
export function pkcs1ToPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  // version: INTEGER 0
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  // algorithm: SEQUENCE { OID 1.2.840.113549.1.1.1 (rsaEncryption), NULL }
  const algorithmIdentifier = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  // privateKey: OCTET STRING <pkcs1Der>
  const privateKeyOctet = derWrap(0x04, pkcs1Der);
  return derWrap(0x30, concatBytes(version, algorithmIdentifier, privateKeyOctet));
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Decodes either a PKCS#1 (`BEGIN RSA PRIVATE KEY`) or PKCS#8 (`BEGIN PRIVATE KEY`) PEM
 * into a PKCS#8 DER byte array ready for `crypto.subtle.importKey('pkcs8', ...)`.
 */
export function pemToPkcs8Der(rawPem: string): Uint8Array {
  const normalized = rawPem.replace(/\\n/g, '\n').trim();
  const isPkcs1 = normalized.includes('BEGIN RSA PRIVATE KEY');
  const isPkcs8 = normalized.includes('BEGIN PRIVATE KEY');
  if (!isPkcs1 && !isPkcs8) {
    throw new Error(
      'Invalid GITHUB_APP_PRIVATE_KEY PEM: expected BEGIN RSA PRIVATE KEY (PKCS#1) or BEGIN PRIVATE KEY (PKCS#8).',
    );
  }
  const body = normalized
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  const der = base64ToBytes(body);
  return isPkcs1 ? pkcs1ToPkcs8(der) : der;
}

/**
 * Signs a short-lived GitHub App RS256 JWT (valid for 9 minutes, 60s clock-skew backdate)
 * using Web Crypto API.
 */
export async function signGitHubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const pkcs8Bytes = pemToPkcs8Der(privateKeyPem);
  const pkcs8Buf = new ArrayBuffer(pkcs8Bytes.byteLength);
  new Uint8Array(pkcs8Buf).set(pkcs8Bytes);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Buf,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const enc = new TextEncoder();
  const headerB64 = bytesToBase64Url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payloadB64 = bytesToBase64Url(
    enc.encode(
      JSON.stringify({
        iat: nowSec - 60,
        exp: nowSec + 9 * 60,
        iss: appId.trim(),
      }),
    ),
  );

  const signingInput = `${headerB64}.${payloadB64}`;
  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    enc.encode(signingInput),
  );
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
}

/**
 * Exchanges a GitHub App RS256 JWT for a scoped 1-hour installation access token,
 * caching it in Worker isolate memory until 5 minutes before expiry.
 */
export async function getGitHubAppInstallationToken(
  env: GitHubAppEnv,
  fetchFn: typeof fetch,
  now: Date = new Date(),
): Promise<string> {
  const appId = env.GITHUB_APP_ID?.trim() ?? '';
  const installationId = env.GITHUB_APP_INSTALLATION_ID?.trim() ?? '';
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim() ?? '';
  if (!appId || !installationId || !privateKey) {
    throw new Error('GitHub App credentials are not fully configured.');
  }

  const cacheKey = `${appId}:${installationId}`;
  const nowMs = now.getTime();
  if (
    cachedInstallToken &&
    cachedInstallToken.cacheKey === cacheKey &&
    cachedInstallToken.expiresAtMs - nowMs > 5 * 60 * 1000
  ) {
    return cachedInstallToken.token;
  }

  const jwt = await signGitHubAppJwt(appId, privateKey, Math.floor(nowMs / 1000));
  const res = await fetchFn(
    `https://api.github.com/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${jwt}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': WORKER_USER_AGENT,
      },
    },
  );

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`GitHub App installation token exchange failed (HTTP ${res.status}): ${errBody.slice(0, 240)}`);
  }

  const body = (await res.json()) as { token?: string; expires_at?: string };
  if (!body.token) {
    throw new Error('GitHub App installation token response missing token field.');
  }

  const parsedExp = body.expires_at ? Date.parse(body.expires_at) : Number.NaN;
  const expiresAtMs = Number.isFinite(parsedExp) ? parsedExp : nowMs + 55 * 60 * 1000;
  cachedInstallToken = { cacheKey, token: body.token, expiresAtMs };
  return body.token;
}

/**
 * Resolves a GitHub token for public read-only metadata/tree queries (`5,000 req/hr`):
 * prefers explicit `GITHUB_READONLY_TOKEN` if set, otherwise uses the ANRGUSC GitHub App
 * installation token if configured (gracefully falling back to unauthenticated if token exchange fails).
 */
export async function resolveReadOnlyGitHubToken(
  env: GitHubAppEnv,
  fetchFn: typeof fetch,
  now?: Date,
): Promise<string | undefined> {
  if (env.GITHUB_READONLY_TOKEN?.trim()) {
    return env.GITHUB_READONLY_TOKEN.trim();
  }
  if (isGitHubAppConfigured(env)) {
    try {
      return await getGitHubAppInstallationToken(env, fetchFn, now);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Resolves a GitHub token for dispatching `ANRGUSC/cLEANsheet/.github/workflows/verify.yml`:
 * prefers the org-owned ANRGUSC GitHub App installation token, falling back to `GITHUB_DISPATCH_TOKEN` PAT.
 */
export async function resolveDispatchGitHubToken(
  env: GitHubAppEnv,
  fetchFn: typeof fetch,
  now?: Date,
): Promise<string | undefined> {
  if (isGitHubAppConfigured(env)) {
    return getGitHubAppInstallationToken(env, fetchFn, now);
  }
  return env.GITHUB_DISPATCH_TOKEN?.trim() || undefined;
}
