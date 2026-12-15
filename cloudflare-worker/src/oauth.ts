/**
 * 1-click GitHub OAuth login & stateless HMAC-SHA256 session tokens for cLEANsheet's
 * Cloudflare Worker (`GET /auth/github/start` and `GET /auth/github/callback`).
 *
 * Security design:
 * - Requests ZERO repository scopes (read-only public identity only: id, login, created_at).
 * - Validates `returnTo` strictly against `ALLOWED_ORIGINS` (prevents open redirects).
 * - Uses HMAC-SHA256 signed `state` (10 min TTL) for stateless CSRF protection.
 * - Discards GitHub's access token on the Worker and returns only a short-lived (24h)
 *   cLEANsheet-scoped session token (`cs1.<payload>.<sig>`) to the browser.
 */

export interface GitHubOAuthEnv {
  GITHUB_OAUTH_CLIENT_ID?: string;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  /** Optional dedicated HMAC key for signing OAuth state & session tokens (falls back to CLIENT_SECRET). */
  OAUTH_SESSION_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  MIN_GITHUB_ACCOUNT_AGE_DAYS?: string;
}

export interface VerifiedSessionPayload {
  sub: number;
  login: string;
  iat: number;
  exp: number;
}

interface OAuthStatePayload {
  nonce: string;
  returnOrigin: string;
  returnUrl: string;
  attempt?: string;
  mode: 'popup' | 'redirect';
  exp: number;
}

const DEFAULT_ORIGINS = [
  'https://anrgusc.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const OAUTH_STATE_TTL_SEC = 10 * 60;
const SESSION_TTL_SEC = 24 * 60 * 60;
const WORKER_USER_AGENT = 'cLEANsheet/2.4.0 (+https://github.com/ANRGUSC/cLEANsheet)';

export function isGitHubOAuthConfigured(env: GitHubOAuthEnv): boolean {
  return Boolean(env.GITHUB_OAUTH_CLIENT_ID?.trim() && env.GITHUB_OAUTH_CLIENT_SECRET?.trim());
}

function getSigningSecret(env: GitHubOAuthEnv): string | undefined {
  return env.OAUTH_SESSION_SECRET?.trim() || env.GITHUB_OAUTH_CLIENT_SECRET?.trim() || undefined;
}

function getAllowedOrigins(env: GitHubOAuthEnv): string[] {
  return env.ALLOWED_ORIGINS
    ? env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ORIGINS;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function hmacSign(data: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return bytesToBase64Url(new Uint8Array(sig));
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i]! ^ bb[i]!;
  }
  return diff === 0;
}

async function encodeSignedToken(prefix: string, payload: object, secret: string): Promise<string> {
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSign(`${prefix}.${payloadB64}`, secret);
  return `${prefix}.${payloadB64}.${sig}`;
}

async function decodeSignedToken<T>(
  token: string,
  expectedPrefix: string,
  secret: string,
): Promise<T | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== expectedPrefix) return null;
  const [, payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = await hmacSign(`${expectedPrefix}.${payloadB64}`, secret);
  if (!timingSafeStringEqual(sig, expectedSig)) return null;
  try {
    const json = new TextDecoder('utf-8').decode(base64UrlToBytes(payloadB64));
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

export async function createSessionToken(
  user: { id: number; login: string },
  env: GitHubOAuthEnv,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  const secret = getSigningSecret(env);
  if (!secret) {
    throw new Error('GitHub OAuth session signing secret is not configured.');
  }
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + SESSION_TTL_SEC;
  const payload: VerifiedSessionPayload = { sub: user.id, login: user.login, iat, exp };
  const token = await encodeSignedToken('cs1', payload, secret);
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

export async function verifySessionToken(
  token: string,
  env: GitHubOAuthEnv,
  now: Date = new Date(),
): Promise<VerifiedSessionPayload | null> {
  if (!token.startsWith('cs1.')) return null;
  const secret = getSigningSecret(env);
  if (!secret) return null;
  const payload = await decodeSignedToken<VerifiedSessionPayload>(token, 'cs1', secret);
  if (!payload) return null;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (
    typeof payload.sub !== 'number' ||
    typeof payload.login !== 'string' ||
    !payload.login ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    return null;
  }
  return payload;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForInlineScript(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function renderOAuthCallbackHtml(options: {
  ok: boolean;
  returnOrigin: string;
  returnUrl: string;
  attempt?: string;
  mode: 'popup' | 'redirect';
  sessionToken?: string;
  login?: string;
  expiresAt?: string;
  errorCode?: string;
  errorMessage?: string;
}): Response {
  const payload = options.ok
    ? {
        type: 'cleansheet:oauth',
        attempt: options.attempt,
        ok: true,
        sessionToken: options.sessionToken,
        login: options.login,
        expiresAt: options.expiresAt,
      }
    : {
        type: 'cleansheet:oauth',
        attempt: options.attempt,
        ok: false,
        code: options.errorCode ?? 'OAUTH_FAILED',
        error: options.errorMessage ?? 'GitHub sign-in failed.',
      };

  // For redirect-mode (or if popup opener is unavailable), pass payload via URL fragment (#)
  // so it is never transmitted in server query logs.
  const hashFragment = options.ok
    ? `#cs_auth=${encodeURIComponent(
        JSON.stringify({
          attempt: options.attempt,
          sessionToken: options.sessionToken,
          login: options.login,
          expiresAt: options.expiresAt,
        }),
      )}`
    : `#cs_auth_error=${encodeURIComponent(options.errorMessage ?? 'GitHub sign-in failed.')}${options.attempt ? '&attempt=' + options.attempt : ''}`;

  const cleanReturnBase = options.returnUrl.split('#')[0] ?? options.returnUrl;
  const redirectTarget = `${cleanReturnBase}${hashFragment}`;

  const heading = options.ok
    ? `Signed in as @${escapeHtml(options.login ?? 'user')}`
    : 'GitHub Sign-In Could Not Complete';
  const bodyMsg = options.ok
    ? 'Returning you to cLEANsheet… You may close this window if it does not close automatically.'
    : escapeHtml(options.errorMessage ?? 'Please close this window and try again.');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>cLEANsheet GitHub Sign-In</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #faf9f6; color: #18181b; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1.5rem; }
    .box { max-width: 440px; background: #fff; border: 1px solid #e5e0d5; border-top: 4px solid ${options.ok ? '#16a34a' : '#990000'}; border-radius: 12px; padding: 1.5rem; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 0.5rem; font-size: 1.1rem; }
    p { margin: 0 0 1rem; font-size: 0.9rem; color: #57534e; line-height: 1.5; }
    a { color: #990000; font-weight: 600; font-size: 0.88rem; text-decoration: none; }
  </style>
</head>
<body>
  <div class="box">
    <h1>${heading}</h1>
    <p>${bodyMsg}</p>
    <a href="${escapeHtml(redirectTarget)}">Return to cLEANsheet →</a>
  </div>
  <script>
    (function () {
      var payload = ${safeJsonForInlineScript(payload)};
      var targetOrigin = ${safeJsonForInlineScript(options.returnOrigin)};
      var redirectUrl = ${safeJsonForInlineScript(redirectTarget)};
      var mode = ${safeJsonForInlineScript(options.mode)};
      if (mode === 'popup' && window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage(payload, targetOrigin);
          window.close();
          return;
        } catch (e) {}
      }
      if (payload.ok) {
        window.location.replace(redirectUrl);
      }
    })();
  </script>
</body>
</html>`;

  return new Response(html, {
    status: options.ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    },
  });
}

function resolveValidatedReturnUrl(
  rawReturnTo: string | null,
  env: GitHubOAuthEnv,
): { returnOrigin: string; returnUrl: string } | null {
  const allowed = getAllowedOrigins(env);
  if (!rawReturnTo) {
    const fallbackOrigin = allowed[0] ?? 'https://anrgusc.github.io';
    const fallbackUrl =
      fallbackOrigin === 'https://anrgusc.github.io'
        ? 'https://anrgusc.github.io/cLEANsheet/'
        : `${fallbackOrigin}/`;
    return { returnOrigin: fallbackOrigin, returnUrl: fallbackUrl };
  }
  try {
    const parsed = new URL(rawReturnTo);
    if (!allowed.includes(parsed.origin)) return null;
    parsed.hash = '';
    return { returnOrigin: parsed.origin, returnUrl: parsed.toString() };
  } catch {
    return null;
  }
}

/**
 * `GET /auth/github/start?returnTo=<url>&mode=popup|redirect`
 * Redirects the browser to GitHub's zero-scope OAuth authorize screen.
 */
export async function handleGitHubOAuthStart(
  request: Request,
  env: GitHubOAuthEnv,
  now: Date = new Date(),
): Promise<Response> {
  if (!isGitHubOAuthConfigured(env)) {
    return new Response(
      JSON.stringify({
        error: '1-click GitHub Sign-In is not configured on this Worker yet (missing GITHUB_OAUTH_CLIENT_ID/SECRET).',
        code: 'OAUTH_NOT_CONFIGURED',
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      },
    );
  }

  const reqUrl = new URL(request.url);
  const mode = reqUrl.searchParams.get('mode') === 'redirect' ? 'redirect' : 'popup';
  const validated = resolveValidatedReturnUrl(reqUrl.searchParams.get('returnTo'), env);
  if (!validated) {
    return new Response(
      JSON.stringify({ error: 'Return URL origin is not in ALLOWED_ORIGINS.', code: 'INVALID_ORIGIN' }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      },
    );
  }

  const secret = getSigningSecret(env)!;
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const statePayload: OAuthStatePayload = {
    nonce: bytesToBase64Url(nonceBytes),
    attempt: reqUrl.searchParams.get('attempt')?.match(/^[a-f0-9-]{36}$/i)?.[0],
    returnOrigin: validated.returnOrigin,
    returnUrl: validated.returnUrl,
    mode,
    exp: Math.floor(now.getTime() / 1000) + OAUTH_STATE_TTL_SEC,
  };
  const signedState = await encodeSignedToken('st1', statePayload, secret);

  const callbackUrl = `${reqUrl.origin}/auth/github/callback`;
  const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
  authorizeUrl.searchParams.set('client_id', env.GITHUB_OAUTH_CLIENT_ID!.trim());
  authorizeUrl.searchParams.set('redirect_uri', callbackUrl);
  authorizeUrl.searchParams.set('state', signedState);
  // Intentionally omit `scope` so GitHub requests ONLY read-only public user identity (zero repo access)

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl.toString(),
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * `GET /auth/github/callback?code=...&state=...`
 * Exchanges the OAuth code for a GitHub identity lookup, checks account age (>= 30 days),
 * discards GitHub's token, and issues a short-lived cLEANsheet session token.
 */
export async function handleGitHubOAuthCallback(
  request: Request,
  env: GitHubOAuthEnv,
  fetchFn: typeof fetch,
  now: Date = new Date(),
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const rawState = reqUrl.searchParams.get('state') ?? '';
  const secret = getSigningSecret(env);
  if (!isGitHubOAuthConfigured(env) || !secret) {
    return new Response('GitHub OAuth is not configured on this Worker.', { status: 503 });
  }

  const statePayload = await decodeSignedToken<OAuthStatePayload>(rawState, 'st1', secret);
  const nowSec = Math.floor(now.getTime() / 1000);
  if (
    !statePayload ||
    statePayload.exp <= nowSec ||
    !getAllowedOrigins(env).includes(statePayload.returnOrigin)
  ) {
    return new Response('Invalid or expired OAuth state parameter. Please try signing in again.', {
      status: 400,
    });
  }

  const ghError = reqUrl.searchParams.get('error');
  if (ghError) {
    const desc = reqUrl.searchParams.get('error_description') || ghError;
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'OAUTH_DENIED',
      errorMessage: `GitHub sign-in was cancelled or denied (${desc}).`,
    });
  }

  const code = reqUrl.searchParams.get('code')?.trim();
  if (!code) {
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'MISSING_CODE',
      errorMessage: 'GitHub callback did not include an authorization code.',
    });
  }

  const callbackUrl = `${reqUrl.origin}/auth/github/callback`;
  const tokenRes = await fetchFn('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': WORKER_USER_AGENT,
    },
    body: JSON.stringify({
      client_id: env.GITHUB_OAUTH_CLIENT_ID!.trim(),
      client_secret: env.GITHUB_OAUTH_CLIENT_SECRET!.trim(),
      code,
      redirect_uri: callbackUrl,
    }),
  });

  if (!tokenRes.ok) {
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'TOKEN_EXCHANGE_FAILED',
      errorMessage: `GitHub token exchange failed (HTTP ${tokenRes.status}).`,
    });
  }

  const tokenBody = (await tokenRes.json()) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokenBody.access_token) {
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'TOKEN_EXCHANGE_FAILED',
      errorMessage:
        tokenBody.error_description || tokenBody.error || 'GitHub did not return an access token.',
    });
  }

  const userRes = await fetchFn('https://api.github.com/user', {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${tokenBody.access_token}`,
      'User-Agent': WORKER_USER_AGENT,
    },
  });

  if (!userRes.ok) {
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'USER_LOOKUP_FAILED',
      errorMessage: `Could not verify your GitHub profile (HTTP ${userRes.status}).`,
    });
  }

  const user = (await userRes.json()) as { id?: number; login?: string; created_at?: string };
  if (!user.id || !user.login || !user.created_at) {
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'USER_LOOKUP_FAILED',
      errorMessage: 'GitHub profile response was missing user ID or creation date.',
    });
  }

  const minAgeDays = parsePositiveInt(env.MIN_GITHUB_ACCOUNT_AGE_DAYS, 30);
  const createdMs = Date.parse(user.created_at);
  const ageDays = Number.isFinite(createdMs) ? (now.getTime() - createdMs) / (1000 * 86400) : 0;
  if (ageDays < minAgeDays) {
    return renderOAuthCallbackHtml({
      ok: false,
      returnOrigin: statePayload.returnOrigin,
      returnUrl: statePayload.returnUrl,
      attempt: statePayload.attempt,
      mode: statePayload.mode,
      errorCode: 'ACCOUNT_TOO_NEW',
      errorMessage: `GitHub accounts must be at least ${minAgeDays} days old to use the shared runner pool (account @${user.login} is ${Math.floor(Math.max(0, ageDays))} days old). Use Your Own GitHub Fork instead.`,
    });
  }

  const session = await createSessionToken({ id: user.id, login: user.login }, env, now);
  return renderOAuthCallbackHtml({
    ok: true,
    returnOrigin: statePayload.returnOrigin,
    returnUrl: statePayload.returnUrl,
    attempt: statePayload.attempt,
    mode: statePayload.mode,
    sessionToken: session.token,
    login: user.login,
    expiresAt: session.expiresAt,
  });
}
