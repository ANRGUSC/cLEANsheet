import type { LeanFileScanCounts, TotalizationHazardHit, TotalizationHazardKind } from '../types';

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
export function declarationPattern(kinds: string, flags = 'gmu'): RegExp {
  const prefix = String.raw`^[ \t]*(?:@\[[^\]\n]*\][ \t]*)*(?:(?:public|private|protected|noncomputable|partial|unsafe|meta|scoped|local)[ \t]+)*`;
  return new RegExp(prefix + `(?:${kinds})` + String.raw`[ \t]+([\p{L}_][\p{L}\p{N}_.']*)`, flags);
}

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
    /^[ \t]*(?:(?:public|private|protected|local|scoped)[ \t]+)*(?:(?:macro|elab|syntax)\b(?!(?:(?!=>|:=)[^\n(]|\([^)\n]*\))*:[ \t]*tactic[ \t]*(?:=>|:=|$(?!\r?\n[ \t]*(?:\)|:[ \t]*(?!tactic\b)))))|macro_rules\b)|^[ \t]*(?:(?:public|private|protected)[ \t]+)*(?:notation\b|(?:infix[lr]?|prefix|postfix)(?::[A-Za-z0-9_]+|[ \t]+(?:\([^)]*\)[ \t]+)*=>))/gm,
  blueprint_attr: () => /@\[[^\]]*blueprint\b/g,
  theorem_decl: () => declarationPattern('theorem|lemma'),
  def_decl: () => declarationPattern('def|structure|inductive|class|abbrev'),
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

/**
 * Metadata describing Lean 4 / Mathlib default-value (totalization) hazards
 * aligned with Proof Rosetta's `DEFAULT_VALUES` inventory.
 */
export const TOTALIZATION_HAZARD_META: Record<
  TotalizationHazardKind,
  { label: string; defaultBehavior: string; triageRank: number }
> = {
  ennreal_to_real: {
    label: '`ENNReal.toReal`/`toNNReal`/`ofReal`',
    defaultBehavior: '⊤.toReal = 0',
    triageRank: 1,
  },
  cond_exp: {
    label: '`MeasureTheory.condExp`',
    defaultBehavior: '0 when non-integrable or non-σ-finite',
    triageRank: 2,
  },
  lim_under: {
    label: '`Filter.limUnder`',
    defaultBehavior: 'arbitrary default when limit does not exist',
    triageRank: 3,
  },
  inv_fun: {
    label: '`Function.invFun`',
    defaultBehavior: 'arbitrary default outside range',
    triageRank: 4,
  },
  inf_sup: {
    label: '`sInf`/`sSup`/`iInf`/`iSup`',
    defaultBehavior: 'sInf ∅ = 0 in ℝ/ℕ',
    triageRank: 5,
  },
  tsum: {
    label: '`tsum` (`∑\'`)',
    defaultBehavior: '0 when not summable',
    triageRank: 6,
  },
  integral: {
    label: 'Bochner/interval integral (`∫`)',
    defaultBehavior: '0 when not integrable',
    triageRank: 7,
  },
  deriv: {
    label: '`deriv`/`fderiv`',
    defaultBehavior: '0 when not differentiable',
    triageRank: 8,
  },
  real_log_sqrt: {
    label: '`Real.log`/`logb`/`sqrt`',
    defaultBehavior: 'log 0 = 0, √x = 0 for x < 0',
    triageRank: 9,
  },
  inverse: {
    label: 'inversion (`⁻¹`/`Matrix.inv`/`Ring.inverse`)',
    defaultBehavior: '0⁻¹ = 0, singular matrix inv = 0',
    triageRank: 10,
  },
  nat_subtraction: {
    label: 'truncated `ℕ` subtraction',
    defaultBehavior: 'a - b = 0 when b > a',
    triageRank: 11,
  },
  division: {
    label: 'division (`/`)',
    defaultBehavior: 'x / 0 = 0',
    triageRank: 12,
  },
};

const DECL_BOUNDARY_RE =
  /^[ \t]*(?:(?:public|private|protected|noncomputable|meta|local|scoped|partial|unsafe)[ \t]+)*(theorem|lemma|def|abbrev|structure|class|inductive|opaque|instance|example|axiom|end|namespace|section|variable|open|import|set_option|universe|attribute|#)\b/gm;

const DECL_HEADER_NAME_RE =
  /^([ \t]*(?:(?:public|private|protected|noncomputable|meta|local|scoped|partial|unsafe)[ \t]+)*(?:theorem|lemma|def|abbrev|structure|class|inductive|opaque|instance|axiom)[ \t]+)([A-Za-z0-9_'.]+)/gm;

const NON_EXPR_DIRECTIVE_LINE_RE =
  /^[ \t]*(?:(?:public|private|meta)[ \t]+)*(?:import|open|namespace|section|end|set_option|universe)\b[^\n]*/gm;

const NAT_TYPE_HINT_RE = /\bNat\b|ℕ/;
const SIGNED_OR_REAL_TYPE_HINT_RE =
  /\b(?:Real|Int|Rat|Complex|EReal|NNReal|ENNReal)\b|[ℝℤℚℂ]/;

function blankRangePreservingNewlines(chars: string[], start: number, end: number): void {
  for (let p = start; p < end; p++) {
    if (chars[p] !== '\n' && chars[p] !== '\r') {
      chars[p] = ' ';
    }
  }
}

/**
 * Extracts statement headers and definition bodies from comment/string-stripped Lean 4 code
 * in strictly linear time while preserving 1:1 line numbers:
 * - Blanks out `theorem`/`lemma`/`example` proof bodies after top-level `:=`
 * - Blanks out `import`/`open`/`namespace`/`section`/`end`/`set_option`/`universe` lines
 * - Blanks out declared identifier names so e.g. `theorem Foo.toReal` does not match `.toReal`
 * - Also returns `natScopedText` restricted to `Nat`/`ℕ`-typed declarations without signed/real types.
 */
export function extractStatementAndDefRegions(cleaned: string): {
  stmtAndDefText: string;
  natScopedText: string;
} {
  const n = cleaned.length;
  const out = cleaned.split('');
  const natOut = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    const c = cleaned[i]!;
    natOut[i] = c === '\n' || c === '\r' ? c : ' ';
  }

  NON_EXPR_DIRECTIVE_LINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NON_EXPR_DIRECTIVE_LINE_RE.exec(cleaned)) !== null) {
    blankRangePreservingNewlines(out, m.index, m.index + m[0].length);
  }

  DECL_HEADER_NAME_RE.lastIndex = 0;
  while ((m = DECL_HEADER_NAME_RE.exec(cleaned)) !== null) {
    const nameStart = m.index + m[1]!.length;
    blankRangePreservingNewlines(out, nameStart, nameStart + m[2]!.length);
  }

  const decls: Array<{ kw: string; start: number }> = [];
  DECL_BOUNDARY_RE.lastIndex = 0;
  while ((m = DECL_BOUNDARY_RE.exec(cleaned)) !== null) {
    decls.push({ kw: m[1]!, start: m.index });
  }

  for (let idx = 0; idx < decls.length; idx++) {
    const { kw, start } = decls[idx]!;
    const end = idx + 1 < decls.length ? decls[idx + 1]!.start : n;

    let stmtEnd = end;
    if (kw === 'theorem' || kw === 'lemma' || kw === 'example') {
      let depth = 0;
      for (let i = start; i < end - 1; i++) {
        const ch = cleaned[i]!;
        if (ch === '(' || ch === '[' || ch === '{') {
          depth++;
        } else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth > 0) depth--;
        } else if (depth === 0 && ch === ':' && cleaned[i + 1] === '=') {
          stmtEnd = i;
          blankRangePreservingNewlines(out, i, end);
          break;
        }
      }
    } else if (
      kw !== 'def' &&
      kw !== 'abbrev' &&
      kw !== 'structure' &&
      kw !== 'class' &&
      kw !== 'inductive' &&
      kw !== 'opaque' &&
      kw !== 'axiom'
    ) {
      continue;
    }

    const slice = out.slice(start, stmtEnd).join('');
    if (NAT_TYPE_HINT_RE.test(slice) && !SIGNED_OR_REAL_TYPE_HINT_RE.test(slice)) {
      for (let p = start; p < stmtEnd; p++) {
        natOut[p] = out[p]!;
      }
    }
  }

  return {
    stmtAndDefText: out.join(''),
    natScopedText: natOut.join(''),
  };
}

const SLASH_RE = /(?<![/\\<>=:])\/(?![/\\=])/g;
const NONZERO_NUMERAL_AFTER_RE =
  /^[ \t]*\(?(?:[1-9][0-9]*(?:\.[0-9]+)?)[ \t]*(?::[^)\n]{1,24})?\)?(?![A-Za-z0-9_'.])/;
const INV_RE = /⁻¹|(?<!`)\b(?:Ring\.inverse|Matrix\.inv|Inv\.inv)\b/g;
const NONZERO_NUMERAL_BEFORE_RE =
  /(?:^|[^A-Za-z0-9_'.])\(?(?:[1-9][0-9]*(?:\.[0-9]+)?)[ \t]*(?::[^)\n]{1,24})?\)?$/;
const NAT_EXPLICIT_SUB_RE = /(?<!`)\b(?:Nat\.sub|Nat\.pred)\b/g;
const NAT_INFIX_SUB_RE = /(?<=[A-Za-z0-9_')\]])[ \t]+-[ \t]+(?=[A-Za-z0-9_([])/g;

const SIMPLE_TOTALIZATION_PATTERNS: ReadonlyArray<{
  kind: TotalizationHazardKind;
  pattern: () => RegExp;
}> = [
  {
    kind: 'real_log_sqrt',
    pattern: () =>
      /(?<!`)\bReal\.(?:logb?|sqrt)\b|√(?![ \t]*[1-9][0-9]*(?![A-Za-z0-9_'.]))/g,
  },
  {
    kind: 'ennreal_to_real',
    pattern: () => /(?<!`)(?:\bENNReal\.(?:toReal|toNNReal|ofReal)\b|\.(?:toReal|toNNReal)\b)/g,
  },
  {
    kind: 'inf_sup',
    pattern: () => /(?<!`)\b(?:(?:InfSet\.)?sInf|(?:SupSet\.)?sSup|iInf|iSup)\b|[⨅⨆]/g,
  },
  {
    kind: 'lim_under',
    pattern: () => /(?<!`)\b(?:Filter\.)?limUnder\b/g,
  },
  {
    kind: 'tsum',
    pattern: () => /(?<!`)\btsum\b|∑'/g,
  },
  {
    kind: 'integral',
    pattern: () => /(?<!`)\b(?:MeasureTheory\.integral|intervalIntegral)\b|∫(?![⁻])/g,
  },
  {
    kind: 'cond_exp',
    pattern: () => /(?<!`)\b(?:MeasureTheory\.)?condExp\b/g,
  },
  {
    kind: 'deriv',
    pattern: () => /(?<!`)\b(?:deriv|derivWithin|fderiv|fderivWithin)\b/g,
  },
  {
    kind: 'inv_fun',
    pattern: () => /(?<!`)\bFunction\.invFun\b/g,
  },
];

/**
 * Deterministically scans statement headers and definition bodies in a single Lean 4 file
 * for default-value / totalization hazards (excluding division/inversion by nonzero numerals).
 */
export function scanTotalizationHazardsInFile(
  cleaned: string,
  originalLines: string[],
  lineStarts: number[],
  path: string,
  inNonLibraryPath: boolean,
): TotalizationHazardHit[] {
  const { stmtAndDefText, natScopedText } = extractStatementAndDefRegions(cleaned);
  const hits: TotalizationHazardHit[] = [];

  const pushHit = (kind: TotalizationHazardKind, offset: number): void => {
    const line = offsetToLine(lineStarts, offset);
    hits.push({
      kind,
      path,
      line,
      snippet: extractLineSnippet(originalLines, line),
      inNonLibraryPath,
    });
  };

  // 1. Division `/` excluding nonzero numeral denominators (e.g. `1 / 2`, `x / (2 : ℝ)`)
  SLASH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SLASH_RE.exec(stmtAndDefText)) !== null) {
    const after = stmtAndDefText.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (NONZERO_NUMERAL_AFTER_RE.test(after)) continue;
    pushHit('division', m.index);
  }

  // 2. Inversion (`⁻¹` excluding nonzero numeral bases, plus `Matrix.inv` / `Ring.inverse` / `Inv.inv`)
  INV_RE.lastIndex = 0;
  while ((m = INV_RE.exec(stmtAndDefText)) !== null) {
    if (m[0] === '⁻¹') {
      const before = stmtAndDefText.slice(Math.max(0, m.index - 30), m.index);
      if (NONZERO_NUMERAL_BEFORE_RE.test(before)) continue;
    }
    pushHit('inverse', m.index);
  }

  // 3. Truncated ℕ subtraction (explicit `Nat.sub`/`Nat.pred` + infix `-` inside Nat-typed declarations)
  NAT_EXPLICIT_SUB_RE.lastIndex = 0;
  while ((m = NAT_EXPLICIT_SUB_RE.exec(stmtAndDefText)) !== null) {
    pushHit('nat_subtraction', m.index);
  }
  NAT_INFIX_SUB_RE.lastIndex = 0;
  while ((m = NAT_INFIX_SUB_RE.exec(natScopedText)) !== null) {
    pushHit('nat_subtraction', m.index);
  }

  // 4. Named Mathlib / Lean totalization operations
  for (const { kind, pattern } of SIMPLE_TOTALIZATION_PATTERNS) {
    const re = pattern();
    while ((m = re.exec(stmtAndDefText)) !== null) {
      pushHit(kind, m.index);
    }
  }

  return hits;
}
