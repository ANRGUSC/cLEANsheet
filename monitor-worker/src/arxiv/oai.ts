export const ARXIV_OAI_ENDPOINT = 'https://oaipmh.arxiv.org/oai';
export const MONITOR_USER_AGENT =
  'cLEANsheet-Monitor/1.0 (+https://github.com/ANRGUSC/cLEANsheet; mailto:cleansheet@scotthmoeller.com)';

export interface ArxivOaiRecord {
  arxivId: string;
  version: number;
  v1SubmittedAt: string;
  latestUpdatedAt: string;
  title: string;
  abstract: string;
  authors: string[];
  primaryCategory: string;
  allCategories: string[];
  matchedTargetCategories: string[];
  comments: string | null;
}

export interface ParsedOaiPage {
  records: ArxivOaiRecord[];
  resumptionToken: string | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface OaiPageRequest {
  set?: string;
  fromDate?: string;
  untilDate?: string;
  resumptionToken?: string;
}

export interface OaiHarvestOptions {
  categories: readonly string[];
  fromDate: string;
  untilDate?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  runStep?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  minDelayMs?: number;
  maxPagesPerCategory?: number;
}

export interface OaiHarvestResult {
  records: ArxivOaiRecord[];
  totalRawRecordsScanned: number;
  pagesFetched: number;
}

export function categoryToOaiSet(cat: string): string {
  const dot = cat.indexOf('.');
  if (dot > 0) {
    const archive = cat.slice(0, dot);
    const sub = cat.slice(dot + 1);
    return `${archive}:${archive}:${sub}`;
  }
  return cat;
}

export function buildOaiListRecordsUrl(req: OaiPageRequest): string {
  const params = new URLSearchParams({ verb: 'ListRecords' });
  if (req.resumptionToken) {
    params.set('resumptionToken', req.resumptionToken);
  } else {
    params.set('metadataPrefix', 'arXivRaw');
    if (req.set) params.set('set', req.set);
    if (req.fromDate) params.set('from', req.fromDate);
    if (req.untilDate) params.set('until', req.untilDate);
  }
  return `${ARXIV_OAI_ENDPOINT}?${params.toString()}`;
}

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function extractFirstTagText(xml: string, localTag: string): string | null {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_.-]+:)?${localTag}\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]+:)?${localTag}>`,
    'i',
  );
  const m = xml.match(re);
  if (!m?.[1]) return null;
  return decodeXmlEntities(m[1]);
}

function parseRfc2822ToIso(raw: string): string | null {
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function splitRawAuthors(authorsText: string): string[] {
  const clean = collapseWs(authorsText);
  if (!clean) return [];
  return clean
    .split(/,\s*|\s+and\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Pure TypeScript parser for arXiv OAI-PMH `arXivRaw` ListRecords XML responses.
 * Preserves all `<version>` timestamps so v1 vs. retroactive v2+ revisions are tracked accurately.
 */
export function parseOaiArxivRawXml(
  xml: string,
  targetCategories?: ReadonlySet<string>,
  fallbackCategory?: string,
): ParsedOaiPage {
  const errMatch = xml.match(
    /<(?:[A-Za-z0-9_.-]+:)?error\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?error>/i,
  );
  if (errMatch) {
    const attrs = errMatch[1] ?? '';
    const codeMatch = attrs.match(/\bcode=["']([^"']+)["']/i);
    return {
      records: [],
      resumptionToken: null,
      errorCode: codeMatch?.[1] ?? 'unknown',
      errorMessage: collapseWs(decodeXmlEntities(errMatch[2] ?? '')),
    };
  }

  const records: ArxivOaiRecord[] = [];
  const recordRe = /<(?:[A-Za-z0-9_.-]+:)?record\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?record>/gi;
  let recMatch: RegExpExecArray | null;

  while ((recMatch = recordRe.exec(xml)) !== null) {
    const block = recMatch[1] ?? '';
    const headerMatch = block.match(/<(?:[A-Za-z0-9_.-]+:)?header\b([^>]*)>/i);
    if (headerMatch?.[1] && /\bstatus=["']deleted["']/i.test(headerMatch[1])) {
      continue;
    }

    const mdMatch = block.match(
      /<(?:[A-Za-z0-9_.-]+:)?arXivRaw\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?arXivRaw>/i,
    );
    if (!mdMatch?.[1]) continue;
    const md = mdMatch[1];

    const arxivId = collapseWs(extractFirstTagText(md, 'id') ?? '');
    if (!arxivId) continue;

    // Extract all <version version="vN"><date>...</date></version> blocks in order
    const versions: Array<{ versionNum: number; isoDate: string }> = [];
    const verRe =
      /<(?:[A-Za-z0-9_.-]+:)?version\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?version>/gi;
    let verMatch: RegExpExecArray | null;
    while ((verMatch = verRe.exec(md)) !== null) {
      const vAttrs = verMatch[1] ?? '';
      const vBody = verMatch[2] ?? '';
      const vNumMatch = vAttrs.match(/\bversion=["']v?(\d+)["']/i);
      const dateRaw = extractFirstTagText(vBody, 'date');
      const iso = dateRaw ? parseRfc2822ToIso(dateRaw) : null;
      if (!iso) continue;
      versions.push({
        versionNum: vNumMatch?.[1] ? Number.parseInt(vNumMatch[1], 10) : versions.length + 1,
        isoDate: iso,
      });
    }
    if (versions.length === 0) continue;

    const firstVersion = versions[0]!;
    const lastVersion = versions[versions.length - 1]!;

    const catsRaw = collapseWs(extractFirstTagText(md, 'categories') ?? '');
    const parsedCats = catsRaw ? catsRaw.split(/\s+/).filter(Boolean) : [];
    const allCategories = Array.from(
      new Set(parsedCats.length > 0 ? parsedCats : fallbackCategory ? [fallbackCategory] : []),
    );
    const primaryCategory = parsedCats[0] ?? fallbackCategory ?? 'unknown';

    const matchedTargetCategories = targetCategories
      ? allCategories.filter((c) => targetCategories.has(c))
      : fallbackCategory
        ? [fallbackCategory]
        : allCategories;

    if (targetCategories && matchedTargetCategories.length === 0) {
      continue;
    }

    const title = collapseWs(extractFirstTagText(md, 'title') ?? '');
    const abstract = collapseWs(extractFirstTagText(md, 'abstract') ?? '');
    const authors = splitRawAuthors(extractFirstTagText(md, 'authors') ?? '');
    const rawComments = extractFirstTagText(md, 'comments');
    const comments = rawComments ? collapseWs(rawComments) || null : null;

    records.push({
      arxivId,
      version: lastVersion.versionNum,
      v1SubmittedAt: firstVersion.isoDate,
      latestUpdatedAt: lastVersion.isoDate,
      title,
      abstract,
      authors,
      primaryCategory,
      allCategories: [...allCategories].sort(),
      matchedTargetCategories: Array.from(new Set(matchedTargetCategories)).sort(),
      comments,
    });
  }

  const rtText = extractFirstTagText(xml, 'resumptionToken');
  const resumptionToken = rtText ? collapseWs(rtText) || null : null;

  return { records, resumptionToken };
}

async function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export async function fetchOaiPageWithRetry(
  url: string,
  options: {
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<void>;
    maxAttempts?: number;
  } = {},
): Promise<string> {
  const fetchFn = options.fetchImpl ?? fetch;
  const sleepFn = options.sleepImpl ?? defaultSleep;
  const maxAttempts = options.maxAttempts ?? 4;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetchFn(url, {
        headers: {
          'User-Agent': MONITOR_USER_AGENT,
          Accept: 'application/xml, text/xml',
        },
      });
      if (res.ok) {
        return await res.text();
      }
      if (res.status === 429 || res.status === 503) {
        const retryAfter = res.headers.get('Retry-After');
        const retrySec = retryAfter && /^\d+$/.test(retryAfter) ? Number.parseInt(retryAfter, 10) : 5 * (attempt + 1);
        lastError = new Error(`OAI-PMH HTTP ${res.status}`);
        if (attempt + 1 < maxAttempts) {
          await sleepFn((retrySec + 1) * 1000);
          continue;
        }
      } else {
        throw new Error(`OAI-PMH HTTP ${res.status} for ${url}`);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt + 1 < maxAttempts) {
        await sleepFn(4000 * (attempt + 1));
      }
    }
  }
  throw lastError ?? new Error(`Failed to fetch OAI-PMH URL: ${url}`);
}

/**
 * Politely harvests all new and revised arXiv records across the target categories
 * for `[fromDate, untilDate]`, enforcing single-connection `>= minDelayMs` spacing.
 */
export async function harvestOaiWindow(options: OaiHarvestOptions): Promise<OaiHarvestResult> {
  const sleepFn = options.sleepImpl ?? defaultSleep;
  const runStep = options.runStep ?? (async <T>(_name: string, fn: () => Promise<T>) => fn());
  const minDelayMs = options.minDelayMs ?? 4000;
  const maxPagesPerCategory = options.maxPagesPerCategory ?? 20;
  const targetSet = new Set(options.categories);

  const byId = new Map<string, ArxivOaiRecord>();
  let totalRawRecordsScanned = 0;
  let pagesFetched = 0;
  let madeAnyRequest = false;

  for (const cat of options.categories) {
    const oaiSet = categoryToOaiSet(cat);
    let resumptionToken: string | null = null;

    for (let page = 0; page < maxPagesPerCategory; page++) {
      if (madeAnyRequest && minDelayMs > 0) {
        await sleepFn(minDelayMs);
      }
      madeAnyRequest = true;

      const url = buildOaiListRecordsUrl(
        resumptionToken
          ? { resumptionToken }
          : { set: oaiSet, fromDate: options.fromDate, untilDate: options.untilDate },
      );

      const safeCat = cat.replace(/[^A-Za-z0-9_-]/g, '_');
      const parsed = await runStep(`oai-${safeCat}-p${page + 1}`, async () => {
        const xml = await fetchOaiPageWithRetry(url, {
          fetchImpl: options.fetchImpl,
          sleepImpl: sleepFn,
        });
        return parseOaiArxivRawXml(xml, targetSet, cat);
      });
      pagesFetched += 1;
      if (parsed.errorCode) {
        if (parsed.errorCode === 'noRecordsMatch') {
          break;
        }
        throw new Error(`OAI-PMH error (${parsed.errorCode}): ${parsed.errorMessage ?? 'unknown'}`);
      }

      totalRawRecordsScanned += parsed.records.length;
      for (const rec of parsed.records) {
        const existing = byId.get(rec.arxivId);
        if (existing) {
          existing.matchedTargetCategories = Array.from(
            new Set([...existing.matchedTargetCategories, ...rec.matchedTargetCategories]),
          ).sort();
          existing.allCategories = Array.from(
            new Set([...existing.allCategories, ...rec.allCategories]),
          ).sort();
          if (rec.version > existing.version) {
            existing.version = rec.version;
            existing.latestUpdatedAt = rec.latestUpdatedAt;
          }
        } else {
          byId.set(rec.arxivId, { ...rec });
        }
      }

      resumptionToken = parsed.resumptionToken;
      if (!resumptionToken) {
        break;
      }
    }
  }

  return {
    records: Array.from(byId.values()),
    totalRawRecordsScanned,
    pagesFetched,
  };
}
