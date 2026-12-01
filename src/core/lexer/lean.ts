import type { LeanFileScanCounts } from '../types';

/**
 * Options for Lean 4 comment/literal stripping.
 */
export interface StripLeanOptions {
  /**
   * When true (default), also blanks out string literals ("..."), raw strings (r#"..."#),
   * and character literals ('a') with spaces (preserving newlines) so keywords like "sorry"
   * inside strings or #guard_msgs messages do not trigger false positives.
   */
  stripStrings?: boolean;
}

/**
 * Single-pass finite-state Lean 4 comment (and optional string/raw-string) stripper.
 *
 * Preserves 1:1 line numbers by replacing stripped characters with ASCII space (0x20)
 * while emitting `\n` and `\r` verbatim.
 *
 * Handles:
 * - Line comments `-- ...`
 * - Arbitrarily nested block comments `/- ... /- ... -/ ... -/` (including `/--` & `/-!`)
 * - Guillemet-escaped identifiers `«...»`
 * - String literals `"..."` (including `s!"..."`, escapes `\"` / `\\`)
 * - Raw string literals `r#"..."#` (arbitrary `#` count)
 * - Character literals `'a'`, `'\n'`, `'\''` (without confusing prime suffixes like `x'`)
 */
export function stripLeanComments(code: string, options: StripLeanOptions = {}): string {
  const stripStrings = options.stripStrings ?? true;
  const n = code.length;
  const out: string[] = new Array<string>(n);

  let i = 0;
  let blockDepth = 0;

  while (i < n) {
    const ch = code[i]!;
    const next = i + 1 < n ? code[i + 1]! : '';

    if (blockDepth > 0) {
      if (ch === '/' && next === '-') {
        blockDepth++;
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
      } else if (ch === '-' && next === '/') {
        blockDepth--;
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
      } else {
        out[i] = ch === '\n' || ch === '\r' ? ch : ' ';
        i++;
      }
      continue;
    }

    // Outside block comments: check for block comment start `/-`
    if (ch === '/' && next === '-') {
      blockDepth = 1;
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      continue;
    }

    // Line comment `-- ...`
    if (ch === '-' && next === '-') {
      while (i < n && code[i] !== '\n' && code[i] !== '\r') {
        out[i] = ' ';
        i++;
      }
      continue;
    }

    // Guillemet-escaped identifier `«...»` (do not interpret `--`, `/-`, or keywords inside)
    if (ch === '«') {
      out[i] = ch;
      i++;
      while (i < n && code[i] !== '»') {
        const c = code[i]!;
        out[i] = stripStrings ? (c === '\n' || c === '\r' ? c : '_') : c;
        i++;
      }
      if (i < n && code[i] === '»') {
        out[i] = '»';
        i++;
      }
      continue;
    }

    // Raw string literal: r#"..."# (preceded by non-identifier char)
    if (ch === 'r' && next === '#' && (i === 0 || !/[A-Za-z0-9_']/.test(code[i - 1]!))) {
      let hashes = 0;
      let j = i + 1;
      while (j < n && code[j] === '#') {
        hashes++;
        j++;
      }
      if (j < n && code[j] === '"') {
        const start = i;
        j++; // consume opening `"`
        while (j < n) {
          if (code[j] === '"') {
            let k = 0;
            while (k < hashes && j + 1 + k < n && code[j + 1 + k] === '#') {
              k++;
            }
            if (k === hashes) {
              j += 1 + hashes;
              break;
            }
          }
          j++;
        }
        for (let p = start; p < j; p++) {
          const c = code[p]!;
          out[p] = stripStrings ? (c === '\n' || c === '\r' ? c : ' ') : c;
        }
        i = j;
        continue;
      }
    }

    // Standard / interpolated string literal `"..."`
    if (ch === '"') {
      const start = i;
      i++;
      while (i < n) {
        if (code[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      for (let p = start; p < i; p++) {
        const c = code[p]!;
        out[p] = stripStrings ? (c === '\n' || c === '\r' ? c : ' ') : c;
      }
      continue;
    }

    // Character literal `'a'` or `'\''` (must not follow an identifier char like `x'`)
    if (ch === "'" && (i === 0 || !/[A-Za-z0-9_']/.test(code[i - 1]!))) {
      let end = -1;
      if (i + 2 < n && code[i + 1] !== '\\' && code[i + 1] !== '\n' && code[i + 2] === "'") {
        end = i + 3;
      } else if (i + 3 < n && code[i + 1] === '\\' && code[i + 3] === "'") {
        end = i + 4;
      } else if (i + 5 < n && code[i + 1] === '\\' && code[i + 2] === 'x' && code[i + 5] === "'") {
        end = i + 6;
      } else if (i + 7 < n && code[i + 1] === '\\' && code[i + 2] === 'u' && code[i + 7] === "'") {
        end = i + 8;
      }
      if (end !== -1) {
        for (let p = i; p < end; p++) {
          out[p] = stripStrings ? ' ' : code[p]!;
        }
        i = end;
        continue;
      }
    }

    out[i] = ch;
    i++;
  }

  return out.join('');
}

/**
 * Builds an array of character offsets for the start of each 1-based line.
 */
export function buildLineIndex(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * Maps a 0-based character offset to a 1-based line number using binary search.
 */
export function offsetToLine(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lineStarts[mid]! <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

/**
 * Extracts a single trimmed line from original source for display context.
 */
export function extractLineSnippet(
  originalLines: string[],
  lineNumber: number,
  maxLength = 160,
): string {
  const raw = originalLines[lineNumber - 1] ?? '';
  const trimmed = raw.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1)}…`;
}

/**
 * Canonical Lean 4 static detectors ported directly from
 * ANRGUSC/lean-engineering-study/src/patterns.py (`LEAN_CODE_PATTERNS`)
 * with premortem refinements (sorryAx, attributed axioms, benign vs high-risk metaprog).
 */
export const LEAN_CODE_PATTERNS = {
  sorry: () => /(?<![A-Za-z0-9_])sorry(?![A-Za-z0-9_])/g,
  sorry_ax: () => /(?<![A-Za-z0-9_`])sorryAx(?![A-Za-z0-9_])/g,
  admit: () => /(?:(?:^|[;·])[ \t]*|\bby[ \t]+)admit(?=[ \t]*(?:$|[;)]|--))/gm,
  custom_axiom: () =>
    /^[ \t]*(?:@\[[^\]]*\][ \t]*)*(?:(?:public|private|protected|noncomputable|meta)[ \t]+)*axiom[ \t]+/gm,
  native_decide: () =>
    /\bnative_decide\b|(?<![A-Za-z0-9_`])(?:Lean\.ofReduceBool|ofReduceNat|Lean\.trustCompiler)(?![A-Za-z0-9_])/g,
  unsafe_or_impl_by: () =>
    /^[ \t]*(?:(?:public|private|protected|meta)[ \t]+)*unsafe[ \t]+|(?:@|^[ \t]*(?:(?:local|scoped)[ \t]+)*attribute[ \t]+)\[[^\]]*\b(?:implemented_by|extern|csimp)\b[^\]]*\]/gm,
  eval_cmd: () => /^[ \t]*(?:#eval|run_cmd)\b/gm,
  print_axioms: () => /#print[ \t]+axioms\b/g,
  collect_axioms: () => /\bLean\.collectAxioms\b|\bcollectAxioms\b/g,
  metaprog_override: () =>
    /^[ \t]*(?:(?:public|private|protected|local|scoped)[ \t]+)*(?:(?:notation|macro|macro_rules|elab|syntax)\b|(?:infix[lr]?|prefix|postfix)(?::[A-Za-z0-9_]+|[ \t]+(?:\([^)]*\)[ \t]+)*=>))/gm,
  benign_notation: () =>
    /^[ \t]*(?:(?:local|scoped)[ \t]+)(?:notation\b|(?:infix[lr]?|prefix|postfix)(?::[A-Za-z0-9_]+|[ \t]+(?:\([^)]*\)[ \t]+)*=>))/gm,
  high_risk_metaprog: () =>
    /^[ \t]*(?:(?:public|private|protected|local|scoped)[ \t]+)*(?:macro|macro_rules|elab|syntax)\b|^[ \t]*(?:(?:public|private|protected)[ \t]+)*(?:notation\b|(?:infix[lr]?|prefix|postfix)(?::[A-Za-z0-9_]+|[ \t]+(?:\([^)]*\)[ \t]+)*=>))/gm,
  blueprint_attr: () => /@\[[^\]]*blueprint\b/g,
  theorem_decl: () =>
    /^[ \t]*(?:(?:public|private|protected|meta)[ \t]+)*(?:theorem|lemma)[ \t]+/gm,
  def_decl: () =>
    /^[ \t]*(?:(?:public|private|protected|noncomputable|meta)[ \t]+)*(?:def|structure|inductive|class|abbrev)[ \t]+/gm,
  mathlib_import: () => /^[ \t]*(?:(?:public|private|meta)[ \t]+)*import[ \t]+Mathlib\b/gm,
  non_vacuity_example: () =>
    /^[ \t]*example\b(?:(?!:=|\n[ \t]*(?:theorem|lemma|def|structure|inductive|class|abbrev|example|axiom|end|namespace)\b)[\s\S]){0,600}?(?:∃|\bExists\b)/gm,
  non_vacuity_witness_thm: () =>
    /^[ \t]*(?:(?:public|private|protected)[ \t]+)*(?:theorem|lemma)[ \t]+[A-Za-z0-9_'.]*(?:witness|non_?vacu|satisfiab)[A-Za-z0-9_'.]*(?:(?!:=|\n[ \t]*(?:theorem|lemma|def|structure|inductive|class|abbrev|example|axiom|end|namespace)\b)[\s\S]){0,600}?(?:∃|\bExists\b|\bNonempty\b)/gim,
} as const;

export function countMatches(text: string, pattern: RegExp): number {
  let count = 0;
  pattern.lastIndex = 0;
  while (pattern.exec(text) !== null) {
    count++;
  }
  return count;
}

/**
 * Counts static Lean 4 soundness/paradigm indicators in a single `.lean` file,
 * maintaining exact parity with `scan_lean_source()` in ANRGUSC/lean-engineering-study.
 */
export function scanLeanSource(code: string): LeanFileScanCounts {
  const cleaned = stripLeanComments(code);
  const rawLines = code.split(/\r?\n/);
  const cleanedLines = cleaned.split(/\r?\n/);

  const blueprintInCleaned = countMatches(cleaned, LEAN_CODE_PATTERNS.blueprint_attr());
  const blueprintInRaw = countMatches(code, LEAN_CODE_PATTERNS.blueprint_attr());

  return {
    sorry: countMatches(cleaned, LEAN_CODE_PATTERNS.sorry()),
    sorry_ax: countMatches(cleaned, LEAN_CODE_PATTERNS.sorry_ax()),
    admit: countMatches(cleaned, LEAN_CODE_PATTERNS.admit()),
    custom_axiom: countMatches(cleaned, LEAN_CODE_PATTERNS.custom_axiom()),
    native_decide: countMatches(cleaned, LEAN_CODE_PATTERNS.native_decide()),
    unsafe_or_impl_by: countMatches(cleaned, LEAN_CODE_PATTERNS.unsafe_or_impl_by()),
    eval_cmd: countMatches(cleaned, LEAN_CODE_PATTERNS.eval_cmd()),
    print_axioms: countMatches(cleaned, LEAN_CODE_PATTERNS.print_axioms()),
    collect_axioms: countMatches(cleaned, LEAN_CODE_PATTERNS.collect_axioms()),
    metaprog_override: countMatches(cleaned, LEAN_CODE_PATTERNS.metaprog_override()),
    benign_notation: countMatches(cleaned, LEAN_CODE_PATTERNS.benign_notation()),
    high_risk_metaprog: countMatches(cleaned, LEAN_CODE_PATTERNS.high_risk_metaprog()),
    blueprint_attr: Math.max(blueprintInCleaned, blueprintInRaw),
    theorem_decl: countMatches(cleaned, LEAN_CODE_PATTERNS.theorem_decl()),
    def_decl: countMatches(cleaned, LEAN_CODE_PATTERNS.def_decl()),
    mathlib_import: countMatches(cleaned, LEAN_CODE_PATTERNS.mathlib_import()),
    non_vacuity_example:
      countMatches(cleaned, LEAN_CODE_PATTERNS.non_vacuity_example()) +
      countMatches(cleaned, LEAN_CODE_PATTERNS.non_vacuity_witness_thm()),
    loc_nonempty: rawLines.filter((ln) => ln.trim().length > 0).length,
    loc_code: cleanedLines.filter((ln) => ln.trim().length > 0).length,
  };
}
