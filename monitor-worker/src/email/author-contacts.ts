import { inflateSync, unzlibSync } from 'fflate';
import { resolveReadOnlyGitHubToken } from '../../../cloudflare-worker/src/github-app';
import { extractTexFromArxivPayload } from '../../../src/github/tar-tex';
import { MONITOR_USER_AGENT } from '../arxiv/oai';
import type { PublicGitHubContactHint } from '../github/discover';
import type { AuthorEmailSource, FeedEntryRow, MonitorEnv } from '../types';

export const MAX_AUTO_OUTREACH_RECIPIENTS = 5;
const MAX_ARXIV_EPRINT_BYTES = 25 * 1024 * 1024;
const MAX_ARXIV_HTML_BYTES = 8 * 1024 * 1024;
const MAX_ARXIV_PDF_BYTES = 20 * 1024 * 1024;
const MAX_PDF_DECOMPRESSED_SCAN_BYTES = 300 * 1024;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,120}$/;

const STRICT_EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const INLINE_EMAIL_RE =
  /\b([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24})\b/g;

const BRACED_EMAIL_RE =
  /(?:\\\{|\{)\s*([A-Za-z0-9._%+-]+(?:\s*,\s*[A-Za-z0-9._%+-]+)+)\s*(?:\\\}|\})\s*@\s*([A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24})/g;

const OBFUSCATED_EMAIL_RE =
  /\b([A-Za-z0-9._%+-]{1,64})\s*(?:\[at\]|\(at\)|\s+at\s+)\s*([A-Za-z0-9.-]{1,120}(?:\s*(?:\[dot\]|\(dot\))\s*[A-Za-z0-9.-]{1,40})+|[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24})\b/gi;

const BLOCKED_DOMAINS = new Set([
  'users.noreply.github.com',
  'noreply.github.com',
  'github.com',
  'arxiv.org',
  'example.com',
  'example.org',
  'example.edu',
  'example.net',
  'domain.com',
  'email.com',
  'test.com',
  'localhost',
  'ieee.org',
  'acm.org',
  'springer.com',
  'elsevier.com',
  'overleaf.com',
  'latex-project.org',
  'ctan.org',
  'anthropic.com',
  'openai.com',
  'dependabot.com',
  'renovatebot.com',
  'cloudflare.com',
  'scotthmoeller.com',
]);

const BLOCKED_DOMAIN_SUFFIXES = [
  '.noreply.github.com',
  '.example.com',
  '.example.org',
  '.example.edu',
  '.local',
  '.localhost',
  '.invalid',
  '.test',
];

const BLOCKED_FILE_EXT_TLDS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'eps',
  'pdf',
  'tex',
  'bib',
  'cls',
  'sty',
  'bst',
  'lean',
  'toml',
  'json',
  'yaml',
  'yml',
  'md',
  'txt',
  'zip',
  'gz',
  'tar',
  'js',
  'ts',
  'css',
  'html',
  'xml',
]);

const BLOCKED_LOCAL_EXACT = new Set([
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'webmaster',
  'hostmaster',
  'abuse',
  'privacy',
  'legal',
  'support',
  'help',
  'info',
  'contact',
  'editor',
  'editorial',
  'permissions',
  'copyright',
  'license',
  'anonymous',
  'anon',
  'yourname',
  'your.name',
  'your_email',
  'your.email',
  'first.last',
  'firstname.lastname',
  'author',
  'author1',
  'author2',
  'name',
  'email',
  'user',
  'username',
  'xxx',
  'placeholder',
  'actions',
  'github-actions',
  'dependabot',
]);

export interface AuthorEmailDiscoveryResult {
  emails: string[];
  source: AuthorEmailSource | null;
  checkedSources: AuthorEmailSource[];
  note?: string;
}

export function isValidAuthorEmail(raw: string): boolean {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 120) return false;
  if (!STRICT_EMAIL_RE.test(cleaned)) return false;

  const atIdx = cleaned.lastIndexOf('@');
  if (atIdx <= 0) return false;
  const local = cleaned.slice(0, atIdx);
  const domain = cleaned.slice(atIdx + 1);

  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (domain.includes('..')) return false;

  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  if (!/^[a-z]{2,24}$/.test(tld) || BLOCKED_FILE_EXT_TLDS.has(tld)) return false;

  if (BLOCKED_DOMAINS.has(domain)) return false;
  if (BLOCKED_DOMAIN_SUFFIXES.some((sfx) => domain.endsWith(sfx))) return false;

  if (BLOCKED_LOCAL_EXACT.has(local)) return false;
  if (/(?:^|[._+-])(?:noreply|no-reply|donotreply|bot)(?:$|[._+-]|\[bot\])/i.test(local)) {
    return false;
  }
  if (local.includes('[bot]')) return false;

  return true;
}

function normalizeCandidateEmail(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/\?.*$/, '')
    .replace(/^[<("'`[{]+/, '')
    .replace(/[>)"'`\].,;:!?}]+$/, '')
    .replace(/\\_/g, '_')
    .replace(/\\&/g, '&')
    .replace(/\\-/g, '-')
    .replace(/\s+/g, '')
    .toLowerCase();
  return isValidAuthorEmail(cleaned) ? cleaned : null;
}

function extractEmailsFromNormalizedText(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const norm = normalizeCandidateEmail(candidate);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      found.push(norm);
    }
  };

  // 1. Braced shorthand like `{alice, bob}@cs.usc.edu` or `\{alice,bob\}@uni.edu`
  BRACED_EMAIL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BRACED_EMAIL_RE.exec(text)) !== null) {
    const locals = (m[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const domain = (m[2] ?? '').trim();
    for (const local of locals) {
      add(`${local}@${domain}`);
    }
  }

  // 2. Standard emails
  INLINE_EMAIL_RE.lastIndex = 0;
  while ((m = INLINE_EMAIL_RE.exec(text)) !== null) {
    add(m[1] ?? '');
  }

  // 3. Lightly obfuscated emails in author blocks (e.g., `alice [at] uni [dot] edu`)
  OBFUSCATED_EMAIL_RE.lastIndex = 0;
  while ((m = OBFUSCATED_EMAIL_RE.exec(text)) !== null) {
    const local = (m[1] ?? '').trim();
    const rawHost = (m[2] ?? '')
      .replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, '.')
      .replace(/\s+/g, '');
    if (rawHost.includes('.')) {
      add(`${local}@${rawHost}`);
    }
  }

  return found;
}

function extractAuthorNameTokens(authors: readonly string[]): string[] {
  const tokens: string[] = [];
  for (const author of authors) {
    const parts = author
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z\s-]/g, ' ')
      .split(/[\s-]+/)
      .filter((p) => p.length >= 3);
    for (const part of parts) {
      tokens.push(part);
    }
  }
  return Array.from(new Set(tokens));
}

export function rankAndCapAuthorEmails(
  emails: readonly string[],
  authors: readonly string[],
  maxRecipients = MAX_AUTO_OUTREACH_RECIPIENTS,
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of emails) {
    const norm = normalizeCandidateEmail(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      unique.push(norm);
    }
  }
  if (unique.length <= 1) return unique;

  const authorTokens = extractAuthorNameTokens(authors);
  if (authorTokens.length === 0) {
    return unique.slice(0, maxRecipients);
  }

  const scored = unique.map((email, idx) => {
    const local = email.slice(0, email.indexOf('@')).replace(/[^a-z0-9]/g, '');
    let score = 0;
    for (const tok of authorTokens) {
      if (local.includes(tok)) {
        score += 1;
      }
    }
    return { email, score, idx };
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return scored.slice(0, maxRecipients).map((s) => s.email);
}

function stripLatexComments(tex: string): string {
  return tex
    .split('\n')
    .map((line) => {
      // Remove from first unescaped `%` to end of line
      let escaped = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]!;
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          continue;
        }
        if (ch === '%') {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

function cleanLatexTextForEmailScan(tex: string): string {
  return tex
    .replace(/\\_/g, '_')
    .replace(/\\&/g, '&')
    .replace(/\\,/g, '')
    .replace(/\\(?:texttt|text|mathrm|textrm|textit|emph|url|nolinkurl|sf|tt|footnotesize|small)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\href\s*\{mailto:([^}]*)\}\s*\{[^}]*\}/gi, ' $1 ')
    .replace(/\\href\s*\{([^}]*)\}\s*\{([^}]*)\}/gi, ' $1 $2 ');
}

function sliceBeforeBibliography(tex: string): string {
  const bibPatterns = [
    /\\begin\{thebibliography\}/i,
    /\\bibliography\s*\{/i,
    /\\printbibliography\b/i,
  ];
  let cutoff = tex.length;
  for (const re of bibPatterns) {
    const idx = tex.search(re);
    if (idx >= 0 && idx < cutoff) {
      cutoff = idx;
    }
  }
  return tex.slice(0, cutoff);
}

function extractCommandArguments(tex: string, commandRe: RegExp): string[] {
  const results: string[] = [];
  commandRe.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = commandRe.exec(tex)) !== null) {
    let i = m.index + m[0].length;
    // Skip optional [...] arguments and whitespace
    while (i < tex.length && /\s/.test(tex[i]!)) i++;
    if (tex[i] === '[') {
      let optDepth = 1;
      i++;
      while (i < tex.length && optDepth > 0) {
        if (tex[i] === '[') optDepth++;
        else if (tex[i] === ']') optDepth--;
        i++;
      }
      while (i < tex.length && /\s/.test(tex[i]!)) i++;
    }
    if (tex[i] !== '{') continue;
    let depth = 1;
    const start = i + 1;
    i++;
    while (i < tex.length && depth > 0) {
      const ch = tex[i]!;
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      i++;
    }
    if (depth === 0) {
      results.push(tex.slice(start, i - 1));
    }
  }
  return results;
}

/**
 * Extracts paper author email addresses from unpacked arXiv `.tex` sources,
 * prioritizing explicit email commands (`\email`, `\ead`, `\mailto`, `mailto:`)
 * and frontmatter/author blocks while ignoring comments and bibliographies.
 */
export function extractAuthorEmailsFromTexFiles(
  texFiles: Record<string, string>,
  authors: readonly string[] = [],
): string[] {
  const entries = Object.entries(texFiles);
  if (entries.length === 0) return [];

  // Prioritize main .tex file first, then author/frontmatter files
  entries.sort(([pathA, contentA], [pathB, contentB]) => {
    const scoreFile = (p: string, c: string): number => {
      let s = 0;
      if (c.includes('\\begin{document}')) s += 100;
      if (c.includes('\\documentclass')) s += 50;
      if (/author|title|front|main|paper/i.test(p)) s += 20;
      if (/appendix|supp|bib|ref/i.test(p)) s -= 40;
      return s;
    };
    return scoreFile(pathB, contentB) - scoreFile(pathA, contentA) || pathA.localeCompare(pathB);
  });

  const explicitCommandEmails: string[] = [];
  const frontmatterEmails: string[] = [];

  for (const [, rawTex] of entries) {
    const noComments = stripLatexComments(rawTex);
    const beforeBib = sliceBeforeBibliography(noComments);

    // 1. Explicit LaTeX email commands anywhere before bibliography
    const cmdSnippets = [
      ...extractCommandArguments(beforeBib, /\\(?:email|ead|mailto|corraddr|correspondence)\b/gi),
      ...extractCommandArguments(beforeBib, /\\(?:author|icmlcorrespondingauthor|thanks)\b/gi),
    ];
    for (const snippet of cmdSnippets) {
      const cleaned = cleanLatexTextForEmailScan(snippet);
      for (const email of extractEmailsFromNormalizedText(cleaned)) {
        explicitCommandEmails.push(email);
      }
    }

    // Also pick up explicit mailto: URIs before bibliography
    const mailtoMatches = beforeBib.match(/mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/gi) ?? [];
    for (const m of mailtoMatches) {
      explicitCommandEmails.push(m.slice('mailto:'.length));
    }

    // 2. Frontmatter window: preamble + start of document up to first section (bounded to 12k chars)
    const beginDocIdx = beforeBib.indexOf('\\begin{document}');
    let frontmatter = '';
    if (beginDocIdx >= 0) {
      const preamble = beforeBib.slice(Math.max(0, beginDocIdx - 6000), beginDocIdx);
      const bodyAfterBegin = beforeBib.slice(beginDocIdx, beginDocIdx + 12_000);
      const sectionIdx = bodyAfterBegin.search(/\\(?:section|chapter)\*?\s*[\[{]/i);
      const bodyWindow =
        sectionIdx > 0
          ? bodyAfterBegin.slice(0, Math.min(bodyAfterBegin.length, sectionIdx + 1000))
          : bodyAfterBegin.slice(0, 8000);
      frontmatter = `${preamble}\n${bodyWindow}`;
    } else {
      frontmatter = beforeBib.slice(0, 6000);
    }

    const cleanedFront = cleanLatexTextForEmailScan(frontmatter);
    for (const email of extractEmailsFromNormalizedText(cleanedFront)) {
      frontmatterEmails.push(email);
    }
  }

  return rankAndCapAuthorEmails([...explicitCommandEmails, ...frontmatterEmails], authors);
}

function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&#64;|&#x40;/gi, '@')
    .replace(/&#46;|&#x2e;/gi, '.')
    .replace(/&#95;|&#x5f;/gi, '_')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/%40/gi, '@');
}

/**
 * Extracts paper author emails from arXiv HTML5 (`/html/:id`), focusing on
 * `mailto:` links and the frontmatter/author header before references.
 */
export function extractAuthorEmailsFromHtml(
  html: string,
  authors: readonly string[] = [],
): string[] {
  if (!html) return [];

  // Exclude bibliography/references section
  const bibIdx = html.search(/class="[^"]*ltx_bibliography|id="bib\b|<h2[^>]*>\s*References\b/i);
  const preBib = bibIdx > 0 ? html.slice(0, bibIdx) : html;

  const mailtoEmails: string[] = [];
  const mailtoRe = /href\s*=\s*["']mailto:([^"'?#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = mailtoRe.exec(preBib)) !== null) {
    mailtoEmails.push(decodeBasicHtmlEntities(m[1] ?? ''));
  }

  // Frontmatter header/authors block (before first ltx_section or first 24k chars)
  const bodyIdx = preBib.search(/<body\b/i);
  const bodyStart = bodyIdx >= 0 ? bodyIdx : 0;
  const bodySlice = preBib.slice(bodyStart, bodyStart + 30_000);
  const firstSectionIdx = bodySlice.search(/<section\b[^>]*class="[^"]*ltx_section/i);
  const frontHtml = firstSectionIdx > 0 ? bodySlice.slice(0, firstSectionIdx) : bodySlice.slice(0, 18_000);
  const frontText = decodeBasicHtmlEntities(frontHtml.replace(/<[^>]+>/g, ' '));
  const frontEmails = extractEmailsFromNormalizedText(frontText);

  return rankAndCapAuthorEmails([...mailtoEmails, ...frontEmails], authors);
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 2) return '';
  let out = '';
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = Number.parseInt(clean.slice(i, i + 2), 16);
    if (Number.isFinite(code) && code >= 32 && code < 127) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function extractTextFromPdfStream(streamText: string): string {
  // Unescape PDF literal strings `( ... )` used in Tj / TJ text operators
  const parts: string[] = [];
  let i = 0;
  while (i < streamText.length) {
    if (streamText[i] !== '(') {
      i++;
      continue;
    }
    i++;
    let depth = 1;
    let buf = '';
    while (i < streamText.length && depth > 0) {
      const ch = streamText[i]!;
      if (ch === '\\' && i + 1 < streamText.length) {
        const next = streamText[i + 1]!;
        if (next === 'n') buf += '\n';
        else if (next === 'r') buf += '\r';
        else if (next === 't') buf += '\t';
        else buf += next;
        i += 2;
        continue;
      }
      if (ch === '(') {
        depth++;
        buf += ch;
      } else if (ch === ')') {
        depth--;
        if (depth > 0) buf += ch;
      } else {
        buf += ch;
      }
      i++;
    }
    if (buf) parts.push(buf);
  }
  return parts.join('');
}

/**
 * Pure-TS PDF email extractor (Cloudflare Worker safe, zero native deps).
 * Scans PDF `mailto:` URI annotations first, then decompresses early FlateDecode
 * content streams (title/first-page header) via `fflate` to find author emails.
 */
export function extractAuthorEmailsFromPdfBytes(
  pdfBytes: Uint8Array,
  authors: readonly string[] = [],
): string[] {
  if (pdfBytes.byteLength === 0) return [];
  const latin1 = new TextDecoder('latin1').decode(pdfBytes);

  // 1. Direct PDF `/URI (mailto:...)` and `/URI <hex>` link annotations
  const uriEmails: string[] = [];
  const literalUriRe = /\/URI\s*\(\s*mailto:([^)]+)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = literalUriRe.exec(latin1)) !== null) {
    const raw = (m[1] ?? '').replace(/\\([()\\])/g, '$1');
    uriEmails.push(raw);
  }
  const hexUriRe = /\/URI\s*<([0-9A-Fa-f\s]+)>/g;
  while ((m = hexUriRe.exec(latin1)) !== null) {
    const decoded = decodePdfHexString(m[1] ?? '');
    if (/^mailto:/i.test(decoded)) {
      uriEmails.push(decoded.slice('mailto:'.length));
    }
  }
  if (uriEmails.length > 0) {
    const rankedUri = rankAndCapAuthorEmails(uriEmails, authors);
    if (rankedUri.length > 0) return rankedUri;
  }

  // 2. Scan early PDF streams (uncompressed or FlateDecode) up to MAX_PDF_DECOMPRESSED_SCAN_BYTES
  const streamEmails: string[] = [];
  let scannedBytes = 0;
  let searchPos = 0;

  while (scannedBytes < MAX_PDF_DECOMPRESSED_SCAN_BYTES) {
    const streamIdx = latin1.indexOf('stream', searchPos);
    if (streamIdx < 0) break;

    let dataStart = streamIdx + 6;
    if (latin1[dataStart] === '\r' && latin1[dataStart + 1] === '\n') {
      dataStart += 2;
    } else if (latin1[dataStart] === '\n' || latin1[dataStart] === '\r') {
      dataStart += 1;
    } else {
      searchPos = dataStart;
      continue;
    }

    const endStreamIdx = latin1.indexOf('endstream', dataStart);
    if (endStreamIdx < 0) break;
    searchPos = endStreamIdx + 9;

    let dataEnd = endStreamIdx;
    while (dataEnd > dataStart && (latin1[dataEnd - 1] === '\n' || latin1[dataEnd - 1] === '\r')) {
      dataEnd--;
    }

    const rawSlice = pdfBytes.subarray(dataStart, dataEnd);
    if (rawSlice.byteLength === 0 || rawSlice.byteLength > 2 * 1024 * 1024) continue;

    // Check object dict preceding `stream` for /FlateDecode
    const dictPreview = latin1.slice(Math.max(0, streamIdx - 320), streamIdx);
    const isFlate = /\/FlateDecode\b/.test(dictPreview);
    const isImage = /\/Subtype\s*\/Image\b/.test(dictPreview);
    if (isImage) continue;

    let decodedText = '';
    if (isFlate) {
      try {
        const inflated = unzlibSync(rawSlice);
        decodedText = new TextDecoder('latin1').decode(inflated);
      } catch {
        try {
          const inflated = inflateSync(rawSlice);
          decodedText = new TextDecoder('latin1').decode(inflated);
        } catch {
          continue;
        }
      }
    } else {
      decodedText = new TextDecoder('latin1').decode(rawSlice);
    }

    // Only keep streams that look like PDF text content (BT..ET or Tj/TJ or @)
    if (!decodedText.includes('@') && !decodedText.includes('Tj') && !decodedText.includes('TJ')) {
      continue;
    }

    scannedBytes += decodedText.length;
    const extractedStrings = extractTextFromPdfStream(decodedText);
    const combined = `${extractedStrings}\n${decodedText}`;
    for (const email of extractEmailsFromNormalizedText(combined)) {
      streamEmails.push(email);
    }
    // Stop early once we found emails on the opening page(s)
    if (streamEmails.length > 0 && scannedBytes >= 12_000) {
      break;
    }
  }

  return rankAndCapAuthorEmails(streamEmails, authors);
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

/**
 * Fallback #3: Looks up non-noreply human commit author email(s) from the pinned
 * repository commits via GitHub REST API. Prefers commits matching paper authors.
 */
export async function fetchGitHubCommitAuthorEmails(
  owner: string,
  repo: string,
  commitSha: string,
  authors: readonly string[],
  env: MonitorEnv,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<string[]> {
  if (!SAFE_SEGMENT_RE.test(owner) || !SAFE_SEGMENT_RE.test(repo)) return [];
  const fetchFn = options.fetchImpl ?? fetch;

  try {
    const token = await resolveReadOnlyGitHubToken(env, fetchFn);
    const res = await fetchFn(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(commitSha)}&per_page=10`,
      { headers: buildGitHubHeaders(token ?? null) },
    );
    if (!res.ok) return [];
    const commits = (await res.json()) as Array<{
      commit?: {
        author?: { name?: string | null; email?: string | null };
        committer?: { name?: string | null; email?: string | null };
      };
    }>;
    if (!Array.isArray(commits) || commits.length === 0) return [];

    const authorTokens = extractAuthorNameTokens(authors);
    const stats = new Map<string, { count: number; matchedPaperAuthor: boolean; firstIdx: number }>();

    commits.forEach((c, idx) => {
      const candidates = [c.commit?.author, c.commit?.committer];
      for (const person of candidates) {
        const rawEmail = person?.email?.trim();
        if (!rawEmail) continue;
        const email = normalizeCandidateEmail(rawEmail);
        if (!email) continue;

        const nameNorm = (person?.name ?? '')
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        const local = email.slice(0, email.indexOf('@')).replace(/[^a-z0-9]/g, '');
        const matched = authorTokens.some((tok) => nameNorm.includes(tok) || local.includes(tok));

        const prev = stats.get(email);
        if (prev) {
          prev.count += 1;
          prev.matchedPaperAuthor = prev.matchedPaperAuthor || matched;
        } else {
          stats.set(email, { count: 1, matchedPaperAuthor: matched, firstIdx: idx });
        }
        // If commit.author yielded a valid human email, don't double-count committer for this commit
        break;
      }
    });

    if (stats.size === 0) return [];

    const matchedList = Array.from(stats.entries())
      .filter(([, s]) => s.matchedPaperAuthor)
      .sort((a, b) => b[1].count - a[1].count || a[1].firstIdx - b[1].firstIdx)
      .map(([email]) => email);
    if (matchedList.length > 0) {
      return matchedList.slice(0, 3);
    }

    // Otherwise pick the single most frequent (tie-break: newest) human commit author email
    const ranked = Array.from(stats.entries()).sort(
      (a, b) => b[1].count - a[1].count || a[1].firstIdx - b[1].firstIdx,
    );
    return ranked.length > 0 ? [ranked[0]![0]] : [];
  } catch {
    return [];
  }
}

function parseAuthorsJson(authorsJson: string): string[] {
  try {
    const parsed = JSON.parse(authorsJson) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

/**
 * Discovers author email address(es) for a Verified Gold entry in strict priority order:
 *   1. arXiv LaTeX source (`/e-print/:id`) -> arXiv HTML5 (`/html/:id`) -> arXiv PDF (`/pdf/:id`)
 *   2. GitHub public profile email (`contactHint.publicEmail`)
 *   3. GitHub commit author email (`GET /repos/:owner/:repo/commits?sha=...`)
 *
 * Returns `{ emails: [], source: null }` if no valid author email is found (so the entry
 * stays in the daily operator digest for manual review and sending).
 */
export async function discoverAuthorEmails(
  entry: Pick<FeedEntryRow, 'arxiv_id' | 'authors_json' | 'repo_owner' | 'repo_name' | 'commit_sha'>,
  env: MonitorEnv,
  options: {
    contactHint?: PublicGitHubContactHint | null;
    fetchImpl?: typeof fetch;
    maxRecipients?: number;
  } = {},
): Promise<AuthorEmailDiscoveryResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const maxRecipients = options.maxRecipients ?? MAX_AUTO_OUTREACH_RECIPIENTS;
  const authors = parseAuthorsJson(entry.authors_json);
  const checkedSources: AuthorEmailSource[] = [];
  let eprintPdfBytes: Uint8Array | null = null;

  // 1a. arXiv LaTeX e-print source
  checkedSources.push('arxiv_latex');
  try {
    const eprintRes = await fetchFn(
      `https://arxiv.org/e-print/${encodeURIComponent(entry.arxiv_id)}`,
      {
        headers: { 'User-Agent': MONITOR_USER_AGENT },
        redirect: 'follow',
      },
    );
    if (eprintRes.ok) {
      const contentLength = Number(eprintRes.headers.get('content-length') ?? '0');
      if (!contentLength || contentLength <= MAX_ARXIV_EPRINT_BYTES) {
        const bytes = new Uint8Array(await eprintRes.arrayBuffer());
        if (bytes.byteLength <= MAX_ARXIV_EPRINT_BYTES) {
          const extracted = extractTexFromArxivPayload(bytes, `${entry.arxiv_id}.tex`);
          if (extracted.kind === 'pdf-only') {
            eprintPdfBytes = bytes;
          } else if (Object.keys(extracted.texFiles).length > 0) {
            const texEmails = extractAuthorEmailsFromTexFiles(extracted.texFiles, authors).slice(
              0,
              maxRecipients,
            );
            if (texEmails.length > 0) {
              return { emails: texEmails, source: 'arxiv_latex', checkedSources };
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: continue through fallback chain
  }

  // 1b. arXiv HTML5 source
  checkedSources.push('arxiv_html');
  try {
    const htmlRes = await fetchFn(
      `https://arxiv.org/html/${encodeURIComponent(entry.arxiv_id)}`,
      {
        headers: { 'User-Agent': MONITOR_USER_AGENT },
        redirect: 'follow',
      },
    );
    if (htmlRes.ok) {
      const contentLength = Number(htmlRes.headers.get('content-length') ?? '0');
      if (!contentLength || contentLength <= MAX_ARXIV_HTML_BYTES) {
        const html = await htmlRes.text();
        if (html.length <= MAX_ARXIV_HTML_BYTES) {
          const htmlEmails = extractAuthorEmailsFromHtml(html, authors).slice(0, maxRecipients);
          if (htmlEmails.length > 0) {
            return { emails: htmlEmails, source: 'arxiv_html', checkedSources };
          }
        }
      }
    }
  } catch {
    // Non-fatal: continue to PDF fallback
  }

  // 1c. arXiv PDF source (reuse e-print bytes if submission was PDF-only)
  checkedSources.push('arxiv_pdf');
  try {
    let pdfBytes = eprintPdfBytes;
    if (!pdfBytes) {
      const pdfRes = await fetchFn(
        `https://arxiv.org/pdf/${encodeURIComponent(entry.arxiv_id)}.pdf`,
        {
          headers: { 'User-Agent': MONITOR_USER_AGENT },
          redirect: 'follow',
        },
      );
      if (pdfRes.ok) {
        const contentLength = Number(pdfRes.headers.get('content-length') ?? '0');
        if (!contentLength || contentLength <= MAX_ARXIV_PDF_BYTES) {
          const bytes = new Uint8Array(await pdfRes.arrayBuffer());
          if (bytes.byteLength <= MAX_ARXIV_PDF_BYTES) {
            pdfBytes = bytes;
          }
        }
      }
    }
    if (pdfBytes) {
      const pdfEmails = extractAuthorEmailsFromPdfBytes(pdfBytes, authors).slice(0, maxRecipients);
      if (pdfEmails.length > 0) {
        return { emails: pdfEmails, source: 'arxiv_pdf', checkedSources };
      }
    }
  } catch {
    // Non-fatal: continue to GitHub profile fallback
  }

  // 2. GitHub public profile email fallback
  checkedSources.push('github_profile');
  const profileEmail = options.contactHint?.publicEmail
    ? normalizeCandidateEmail(options.contactHint.publicEmail)
    : null;
  if (profileEmail) {
    return { emails: [profileEmail], source: 'github_profile', checkedSources };
  }

  // 3. GitHub commit author email fallback
  checkedSources.push('github_commit');
  const commitEmails = (
    await fetchGitHubCommitAuthorEmails(
      entry.repo_owner,
      entry.repo_name,
      entry.commit_sha,
      authors,
      env,
      { fetchImpl: fetchFn },
    )
  ).slice(0, maxRecipients);
  if (commitEmails.length > 0) {
    return { emails: commitEmails, source: 'github_commit', checkedSources };
  }

  return {
    emails: [],
    source: null,
    checkedSources,
    note: 'No valid author email found in arXiv LaTeX/HTML/PDF, GitHub profile, or GitHub commits.',
  };
}
