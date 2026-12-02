import type { ArxivOaiRecord } from '../arxiv/oai';
import type {
  MonitorD1Database,
  MonitorEnv,
  MonitorR2Bucket,
  Role4Way,
  SnapshotV1,
} from '../types';

export const VALID_ROLE_4WAY_LABELS: ReadonlySet<Role4Way> = new Set<Role4Way>([
  'eng_algorithmic_proof',
  'operational_system_fv',
  'pure_math_or_tcs',
  'meta_formalization_system',
]);

export const DEFAULT_ROLE_TAGGER_MODEL = 'gemini-flash-latest';
const DEFAULT_TIMEOUT_MS = 20_000;

let cachedDiscoveredGeminiModel: string | null = null;

async function discoverGeminiFlashModels(
  apiKey: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<string[]> {
  try {
    const res = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`,
      { signal },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const supported = (data.models ?? [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => (m.name ?? '').replace(/^models\//, '').trim())
      .filter((name) => name.startsWith('gemini-') && !name.includes('embedding') && !name.includes('image') && !name.includes('tts') && !name.includes('audio'));

    const scoreModel = (name: string): number => {
      if (name === 'gemini-flash-latest') return 1000;
      if (name === 'gemini-flash-lite-latest') return 950;
      let score = 0;
      if (name.includes('flash-lite')) score += 500;
      else if (name.includes('flash')) score += 600;
      else if (name.includes('pro')) score += 200;
      const verMatch = /gemini-(\d+)(?:\.(\d+))?/.exec(name);
      if (verMatch) {
        score += Number(verMatch[1]) * 50 + Number(verMatch[2] ?? 0) * 5;
      }
      if (name.includes('preview') || name.includes('exp')) score -= 10;
      return score;
    };

    return supported.sort((a, b) => scoreModel(b) - scoreModel(a)).slice(0, 6);
  } catch {
    return [];
  }
}

export interface RoleTagInput {
  record: ArxivOaiRecord;
  repoFullName: string;
  readmeExcerpt: string;
  sampleLeanPaths: string[];
}

export interface RoleTagResult {
  label: Role4Way;
  confidence: number | null;
  model: string | null;
  rationale?: string;
}

const ROLE_RUBRIC_SYSTEM_PROMPT = `You classify arXiv papers that have Lean 4 formalizations into exactly one of 4 scholarly domain roles using a strict sequential decision gate (G1 -> G2 -> G3 -> G4):

G1 -> "meta_formalization_system": The paper's primary contribution is a formalization tool, autoformalizer, proof-search agent, benchmark, or verifier for Lean itself.
G2 -> "operational_system_fv": The paper verifies operational semantics, compilers, circuits/RTL, distributed protocols/state machines, databases, or software/cryptographic implementations rather than analytical mathematical bounds.
G3 -> "eng_algorithmic_proof": The paper proves analytical theorems, convergence rates, stability/Lyapunov bounds, information-theoretic limits, control/signal-processing properties, or optimization/ML/network algorithmic guarantees for engineering or applied systems.
G4 -> "pure_math_or_tcs": Pure mathematics, combinatorics, dynamical systems theory, or abstract theoretical computer science / social-choice / complexity theory without an engineering system or algorithm focus.

Return ONLY valid JSON matching:
{"role_4way":"eng_algorithmic_proof|operational_system_fv|pure_math_or_tcs|meta_formalization_system","confidence":0.0,"rationale":"one concise sentence"}`;

export function buildRoleTagPrompt(input: RoleTagInput): string {
  const leanSample = input.sampleLeanPaths.slice(0, 12).join(', ');
  return [
    `arXiv ID: ${input.record.arxivId} (v${input.record.version})`,
    `Primary category: ${input.record.primaryCategory}`,
    `All categories: ${input.record.allCategories.join(', ')}`,
    `Title: ${input.record.title}`,
    `Abstract: ${input.record.abstract.slice(0, 1800)}`,
    `Repository: ${input.repoFullName}`,
    leanSample ? `Sample .lean files: ${leanSample}` : '',
    input.readmeExcerpt ? `README excerpt: ${input.readmeExcerpt.slice(0, 800)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function parseRoleTagJson(rawText: string, model: string): RoleTagResult {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { label: 'unclassified', confidence: null, model: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return { label: 'unclassified', confidence: null, model: null };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { label: 'unclassified', confidence: null, model: null };
  }

  const obj = parsed as Record<string, unknown>;
  const rawLabel = typeof obj.role_4way === 'string' ? (obj.role_4way.trim() as Role4Way) : null;
  if (!rawLabel || !VALID_ROLE_4WAY_LABELS.has(rawLabel)) {
    return { label: 'unclassified', confidence: null, model: null };
  }

  const rawConf = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence) ? obj.confidence : null;
  const confidence = rawConf !== null ? Math.max(0, Math.min(1, Number(rawConf.toFixed(3)))) : null;
  const rationale = typeof obj.rationale === 'string' ? obj.rationale.trim().slice(0, 280) : undefined;

  return {
    label: rawLabel,
    confidence,
    model,
    rationale,
  };
}

/**
 * Optional, strictly non-blocking 4-way role classifier.
 * Never throws; returns `unclassified` when disabled, unconfigured, timed out, or malformed.
 */
export async function classifyRole4Way(
  input: RoleTagInput,
  env: MonitorEnv,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<RoleTagResult> {
  if (env.ROLE_TAGGER_ENABLED?.toLowerCase() === 'false') {
    return { label: 'unclassified', confidence: null, model: null };
  }
  const apiKey = env.ROLE_TAGGER_API_KEY?.trim();
  if (!apiKey) {
    return { label: 'unclassified', confidence: null, model: null };
  }

  const model = env.ROLE_TAGGER_MODEL?.trim() || DEFAULT_ROLE_TAGGER_MODEL;
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const prompt = buildRoleTagPrompt(input);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const customEndpoint = env.ROLE_TAGGER_ENDPOINT?.trim();
    if (customEndpoint) {
      // OpenAI-compatible chat completions endpoint (e.g. Cloudflare AI Gateway / custom proxy)
      const res = await fetchFn(customEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: ROLE_RUBRIC_SYSTEM_PROMPT },
            { role: 'user', content: prompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!res.ok) return { label: 'unclassified', confidence: null, model: null };
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      return parseRoleTagJson(text, model);
    }

    // Default: Gemini generateContent REST API (with automatic model discovery fallback on HTTP 404)
    const initialModels = Array.from(
      new Set(
        [
          env.ROLE_TAGGER_MODEL?.trim(),
          cachedDiscoveredGeminiModel,
          DEFAULT_ROLE_TAGGER_MODEL,
          'gemini-flash-lite-latest',
          'gemini-3-flash-preview',
          'gemini-2.5-flash',
        ].filter((m): m is string => Boolean(m)),
      ),
    );
    const triedModels = new Set<string>();
    const queue: string[] = [...initialModels];
    let discoveredFallbackChecked = false;
    let lastDiagnostic = '';

    while (queue.length > 0) {
      const activeModel = queue.shift()!;
      if (triedModels.has(activeModel)) continue;
      triedModels.add(activeModel);

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const makeGeminiReq = (withThinkingBudget: boolean) =>
        fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: ROLE_RUBRIC_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: withThinkingBudget
              ? {
                  temperature: 0,
                  responseMimeType: 'application/json',
                  thinkingConfig: { thinkingBudget: 0 },
                }
              : {
                  temperature: 0,
                  responseMimeType: 'application/json',
                },
          }),
          signal: controller.signal,
        });

      let res = await makeGeminiReq(true);
      if (res.status === 400) {
        res = await makeGeminiReq(false);
      }
      if (!res.ok) {
        const rawErr = (await res.text().catch(() => '')).replaceAll(apiKey, '<redacted>');
        const errSnippet = rawErr.replace(/\s+/g, ' ').slice(0, 220);
        lastDiagnostic = `Gemini (${activeModel}) HTTP ${res.status}: ${errSnippet}`;
        console.warn(`[role-tagger] ${lastDiagnostic}`);
        if (res.status === 404 && !discoveredFallbackChecked) {
          discoveredFallbackChecked = true;
          const discovered = await discoverGeminiFlashModels(apiKey, fetchFn, controller.signal);
          for (const d of discovered) {
            if (!triedModels.has(d)) queue.push(d);
          }
        }
        if ((res.status === 404 || res.status === 429) && queue.length > 0) {
          continue;
        }
        return {
          label: 'unclassified',
          confidence: null,
          model: null,
          rationale: lastDiagnostic,
        };
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const nonThoughtText = parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text!)
        .join('\n');
      const fallbackText = parts
        .filter((p) => typeof p.text === 'string')
        .map((p) => p.text!)
        .join('\n');
      const parsed = parseRoleTagJson(nonThoughtText || fallbackText, activeModel);
      if (parsed.label !== 'unclassified') {
        cachedDiscoveredGeminiModel = activeModel;
        return parsed;
      }
      lastDiagnostic = `Gemini (${activeModel}) unparseable output: ${(nonThoughtText || fallbackText).slice(0, 140)}`;
      return {
        label: 'unclassified',
        confidence: null,
        model: null,
        rationale: lastDiagnostic,
      };
    }

    return {
      label: 'unclassified',
      confidence: null,
      model: null,
      rationale: lastDiagnostic || 'role-tagger failed across candidate models',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[role-tagger] error: ${msg}`);
    return { label: 'unclassified', confidence: null, model: null, rationale: `role-tagger error: ${msg.slice(0, 100)}` };
  } finally {
    clearTimeout(timer);
  }
}

export async function persistRoleTag(
  db: MonitorD1Database | undefined,
  bucket: MonitorR2Bucket | undefined,
  entryId: string,
  snapshotR2Key: string,
  tag: RoleTagResult,
): Promise<void> {
  if (db) {
    await db
      .prepare('UPDATE feed_entries SET role_4way = ?, role_confidence = ?, role_model = ? WHERE id = ?')
      .bind(tag.label, tag.confidence, tag.model, entryId)
      .run();
  }

  if (bucket) {
    const obj = await bucket.get(snapshotR2Key);
    if (obj) {
      try {
        const snap = await obj.json<SnapshotV1>();
        snap.role4way = {
          label: tag.label,
          confidence: tag.confidence,
          model: tag.model,
          rationale: tag.rationale,
        };
        await bucket.put(snapshotR2Key, JSON.stringify(snap, null, 2), {
          httpMetadata: { contentType: 'application/json; charset=utf-8' },
        });
      } catch {
        // Non-fatal: keep original snapshot intact
      }
    }
  }
}
