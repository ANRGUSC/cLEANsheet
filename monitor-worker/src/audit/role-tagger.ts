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

export const DEFAULT_ROLE_TAGGER_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 20_000;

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

    // Default: Gemini generateContent REST API
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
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
      const errSnippet = (await res.text().catch(() => '')).slice(0, 140);
      console.warn(`[role-tagger] Gemini HTTP ${res.status}: ${errSnippet}`);
      return {
        label: 'unclassified',
        confidence: null,
        model: null,
        rationale: `role-tagger HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return parseRoleTagJson(text, model);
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
