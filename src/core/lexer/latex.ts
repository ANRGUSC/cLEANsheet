import type { LatexSignals } from '../types';

/**
 * Strips unescaped `%` LaTeX comments while preserving 1:1 line numbers.
 * Correctly handles escaped `\%` and escaped backslash before comment (`\\%`).
 */
export function stripLatexComments(tex: string): string {
  const n = tex.length;
  const out: string[] = new Array<string>(n);
  let i = 0;

  while (i < n) {
    const ch = tex[i]!;
    if (ch === '%') {
      // Count preceding consecutive backslashes: even -> comment starts, odd -> escaped `\%`
      let bs = 0;
      let j = i - 1;
      while (j >= 0 && tex[j] === '\\') {
        bs++;
        j--;
      }
      if (bs % 2 === 0) {
        while (i < n && tex[i] !== '\n' && tex[i] !== '\r') {
          out[i] = ' ';
          i++;
        }
        continue;
      }
    }
    out[i] = ch;
    i++;
  }

  return out.join('');
}

/**
 * Canonical LaTeX blueprint, theorem, and AI-disclosure detectors ported directly
 * from ANRGUSC/lean-engineering-study/src/patterns.py (`LATEX_SIGNAL_PATTERNS`).
 */
export const LATEX_SIGNAL_PATTERNS = {
  inputleannode: () => /\\inputleannode\b/g,
  lean_macro: () => /\\lean\{|\\leanok\b|\\leansym\b|\\leanposition\b/g,
  blueprint_uses: () => /\\uses\{|\\proves\{/g,
  leanblueprint_pkg: () => /leanblueprint|LeanArchitect|verso/gi,
  theorem_envs: () =>
    /\\begin\{(?:theorem|lemma|proposition|corollary|thm|lem|prop|cor)\}/g,
  agent_tools: () =>
    /\b(?:Claude|GPT-[456]|o[134]-|Gemini|DeepSeek|Aristotle|AlphaProof|LeanCopilot|Goedel-Prover|Kimina|DeepSeek-Prover|Harmonic|Cursor|Codex|Antigravity)\b/gi,
} as const;

function countRegex(text: string, re: RegExp): number {
  let count = 0;
  re.lastIndex = 0;
  while (re.exec(text) !== null) {
    count++;
  }
  return count;
}

/**
 * Scans LaTeX source (with `%` comments stripped) for blueprint macros,
 * theorem environments, and AI-tool disclosure signals.
 */
export function scanLatexSource(tex: string): Omit<LatexSignals, 'texFileCount'> {
  const cleaned = stripLatexComments(tex);

  const agentSet = new Set<string>();
  const agentRe = LATEX_SIGNAL_PATTERNS.agent_tools();
  let m: RegExpExecArray | null;
  while ((m = agentRe.exec(cleaned)) !== null) {
    agentSet.add(m[0]);
  }

  return {
    inputleannode: countRegex(cleaned, LATEX_SIGNAL_PATTERNS.inputleannode()),
    lean_macro: countRegex(cleaned, LATEX_SIGNAL_PATTERNS.lean_macro()),
    blueprint_uses: countRegex(cleaned, LATEX_SIGNAL_PATTERNS.blueprint_uses()),
    leanblueprint_pkg: countRegex(cleaned, LATEX_SIGNAL_PATTERNS.leanblueprint_pkg()),
    theorem_envs: countRegex(cleaned, LATEX_SIGNAL_PATTERNS.theorem_envs()),
    agent_tools: Array.from(agentSet).sort(),
  };
}
