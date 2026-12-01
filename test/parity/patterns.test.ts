import { describe, expect, it } from 'vitest';
import {
  buildLineIndex,
  extractLineSnippet,
  offsetToLine,
  scanLeanSource,
  scanTotalizationHazardsInFile,
  stripLeanComments,
} from '../../src/core/lexer/lean';
import { scanLatexSource, stripLatexComments } from '../../src/core/lexer/latex';

/**
 * Parity regression suite ported directly from
 * ANRGUSC/lean-engineering-study/tests/test_patterns.py
 * (TestLeanCommentStrippingAndScanner & TestLatexScanner),
 * extended with line-preservation and premortem string/raw-string edge cases.
 */
describe('Lean 4 comment stripping and scanner parity (lean-engineering-study)', () => {
  it('strips line comments and arbitrarily nested block comments', () => {
    const code = [
      'import Mathlib',
      '-- sorry axiom native_decide in line comment',
      '/- outer comment',
      '   /- nested comment with sorry and admit -/',
      '   still inside outer comment: axiom fake : False',
      '-/',
      'theorem real_thm : True := trivial',
    ].join('\n');

    const cleaned = stripLeanComments(code);
    expect(cleaned).not.toContain('sorry');
    expect(cleaned).not.toContain('admit');
    expect(cleaned).not.toContain('native_decide');
    expect(cleaned).not.toContain('axiom fake');
    expect(cleaned).toContain('theorem real_thm : True := trivial');

    // Line-number preservation: `theorem real_thm` stays on line 7
    const starts = buildLineIndex(cleaned);
    const idx = cleaned.indexOf('theorem real_thm');
    expect(offsetToLine(starts, idx)).toBe(7);
    expect(extractLineSnippet(code.split('\n'), 7)).toBe('theorem real_thm : True := trivial');
  });

  it('ignores red flags inside comments while counting declarations and nonempty LoC', () => {
    const code = [
      'import Mathlib.Analysis.Normed.Field.Basic',
      '-- Note: we replaced sorry and native_decide with a full proof',
      '/- Old draft used:',
      '   axiom cheated : False',
      '   /- nested: sorry admit -/',
      '-/',
      '@[blueprint]',
      'def helper (n : Nat) : Nat := n + 1',
      'theorem convergence : 1 + 1 = 2 := by rfl',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.sorry).toBe(0);
    expect(counts.admit).toBe(0);
    expect(counts.custom_axiom).toBe(0);
    expect(counts.native_decide).toBe(0);
    expect(counts.def_decl).toBe(1);
    expect(counts.theorem_decl).toBe(1);
    expect(counts.mathlib_import).toBe(1);
    expect(counts.blueprint_attr).toBe(1);
    expect(counts.loc_nonempty).toBe(9);
  });

  it('detects live red flags accurately', () => {
    const code = [
      'axiom unproved_bound : True',
      'theorem t1 : True := by sorry',
      'theorem t2 : 2 + 2 = 4 := by native_decide',
      'theorem t3 : True := by admit',
      'unsafe def badImpl : Nat := 0',
      '#print axioms t2',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.custom_axiom).toBe(1);
    expect(counts.sorry).toBe(1);
    expect(counts.admit).toBe(1);
    expect(counts.native_decide).toBe(1);
    expect(counts.unsafe_or_impl_by).toBe(1);
    expect(counts.print_axioms).toBe(1);
    expect(counts.theorem_decl).toBe(3);
  });

  it('ignores inductive constructor `| admit` identifier (TrustBound 2611.19551 regression)', () => {
    const code = [
      'inductive Step : Nat -> Nat -> Prop where',
      '  | admit (s : Nat) (cap : Nat) : Step s cap',
      'theorem t : True := by',
      '  cases h with',
      '  | admit cap op => trivial',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.admit).toBe(0);
  });

  it('ignores keywords inside strings, raw strings, and guillemets while catching sorryAx and attributed axioms', () => {
    const code = [
      'def msg := "warning: contains sorry and native_decide and -- not a comment"',
      'def raw := r#"multiline',
      '  sorry',
      '  axiom fake : False',
      '"#',
      'def «sorry -- comment» : Nat := 1',
      'def x\' : Nat := 2',
      'def axiomCount : Nat := 0',
      '@[irreducible] private axiom oracle : True',
      'theorem badAx : False := sorryAx False false',
      'local notation "‖" x "‖₂" => x',
      'macro "my_tac" : tactic => `(tactic| rfl)',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.sorry).toBe(0);
    expect(counts.native_decide).toBe(0);
    expect(counts.custom_axiom).toBe(1);
    expect(counts.sorry_ax).toBe(1);
    expect(counts.benign_notation).toBe(1);
    expect(counts.high_risk_metaprog).toBe(1);
    expect(counts.metaprog_override).toBe(2);
  });

  it('detects Lean 4 existential non-vacuity examples and named witness theorems without bleeding across :=', () => {
    const code = [
      'example : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
      'example (n : Nat) : Exists (fun m => m > n) := ⟨n + 1, Nat.lt_succ_self n⟩',
      'theorem theorem1_witness :',
      '    ∃ (x : Nat), x = 0 :=',
      '  ⟨0, rfl⟩',
      'example : True := trivial',
      'theorem regular_exists : ∃ x : Nat, x = 0 := ⟨0, rfl⟩',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.non_vacuity_example).toBe(3);
  });

  it('ignores backtick-quoted Name literals in Audit.lean and supports Lean 4.25+ module modifiers', () => {
    const code = [
      'module',
      'public import Mathlib.Data.Real.Basic',
      'public def helper : Nat := 1',
      'public theorem main_res : True := trivial',
      'let allowed := [`propext, `Classical.choice, `Quot.sound, `sorryAx]',
      'let hasSorry := axioms.contains ``sorryAx',
      'let hasNative := axioms.contains ``Lean.ofReduceBool || axioms.contains `Lean.trustCompiler',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.mathlib_import).toBe(1);
    expect(counts.def_decl).toBe(1);
    expect(counts.theorem_decl).toBe(1);
    expect(counts.sorry_ax).toBe(0);
    expect(counts.native_decide).toBe(0);
  });

  it('reports exact line numbers for declarations following blank lines or doc comments', () => {
    const code = [
      'def ok : Nat := 1',
      '',
      '/-- Multi-line doc comment',
      '    explaining custom tactic -/',
      'elab "my_tac" : tactic => pure ()',
    ].join('\n');

    const cleaned = stripLeanComments(code);
    const starts = buildLineIndex(cleaned);
    const re = /^[ \t]*(?:(?:public|private|protected|local|scoped)[ \t]+)*(?:macro|macro_rules|elab|syntax)\b/gm;
    const m = re.exec(cleaned);
    expect(m).not.toBeNull();
    expect(offsetToLine(starts, m!.index)).toBe(5);
    expect(extractLineSnippet(code.split('\n'), 5)).toBe('elab "my_tac" : tactic => pure ()');
  });

  it('flags @[extern], @[csimp], attribute [...] blocks, run_cmd, and global fixity while ignoring local fixity and field names', () => {
    const code = [
      '@[extern "c_fast_add"]',
      'opaque fastAdd : Nat → Nat → Nat',
      '@[csimp] theorem add_eq_fast : Nat.add = fastAdd := sorry',
      'attribute [implemented_by fastAdd] Nat.add',
      'attribute [local csimp] add_eq_fast',
      'attribute [simp, inline] Nat.add',
      'run_cmd Lean.logInfo "meta"',
      'infixl:65 " ⊕ " => fastAdd',
      'infix " ~ " => Eq',
      'prefix:75 "‖" => id',
      'postfix:arg "!" => Nat.succ',
      'local infixr:60 " ⊗ " => Nat.mul',
      'scoped prefix:max "¬¬" => Not',
      'structure Config where',
      '  prefix : String',
      '  postfix : String',
      '  extern_flag : Bool',
    ].join('\n');

    const counts = scanLeanSource(code);
    expect(counts.unsafe_or_impl_by).toBe(4);
    expect(counts.eval_cmd).toBe(1);
    expect(counts.high_risk_metaprog).toBe(4);
    expect(counts.benign_notation).toBe(2);
    expect(counts.metaprog_override).toBe(6);
  });

  it('detects Lean default-value / totalization hazards in statements & defs while excluding nonzero numerals, proof bodies, and Equiv.invFun', () => {
    const code = [
      'import Mathlib',
      'open Real intervalIntegral',
      'def safeHalf (x : ℝ) : ℝ := x / 2 + (3 : ℝ)⁻¹ + √2',
      'def safeRealSub (a b : ℝ) : ℝ := a - b',
      'def equivStruct : Equiv Nat Nat := { toFun := id, invFun := id, left_inv := fun _ => rfl, right_inv := fun _ => rfl }',
      'theorem Foo.toReal (x : ℝ) : x = x := by',
      '  have h := Real.log x / x',
      '  have h2 := Function.invFun id x',
      '  rfl',
      'def natGap (n k : ℕ) : ℕ := n - k',
      'def ratio (x y : ℝ) : ℝ := x / y',
      'def matInv (A : Matrix n n ℝ) := Matrix.inv A',
      'def ent (x : ℝ) (p : ENNReal) : ℝ := Real.log x + p.toReal',
      'def bounds (S : Set ℝ) (f : ℕ → ℝ) : ℝ := sInf S + ∑\' n, f n',
      'theorem analysis_stmt (f : ℝ → ℝ) (g : ℝ → ℝ) :',
      '    deriv f 0 + (∫ x, g x) + Filter.limUnder Filter.atTop f + MeasureTheory.condExp m μ g + Function.invFun f 0 = 0 := by',
      '  trivial',
    ].join('\n');

    const cleaned = stripLeanComments(code);
    const lines = code.split('\n');
    const lineStarts = buildLineIndex(cleaned);
    const hits = scanTotalizationHazardsInFile(cleaned, lines, lineStarts, 'Pkg/Spec.lean', false);
    const kinds = new Set(hits.map((h) => h.kind));

    // Must detect every real hazard in statements & defs
    expect(kinds.has('nat_subtraction')).toBe(true);
    expect(kinds.has('division')).toBe(true);
    expect(kinds.has('inverse')).toBe(true);
    expect(kinds.has('real_log_sqrt')).toBe(true);
    expect(kinds.has('ennreal_to_real')).toBe(true);
    expect(kinds.has('inf_sup')).toBe(true);
    expect(kinds.has('tsum')).toBe(true);
    expect(kinds.has('deriv')).toBe(true);
    expect(kinds.has('integral')).toBe(true);
    expect(kinds.has('lim_under')).toBe(true);
    expect(kinds.has('cond_exp')).toBe(true);
    expect(kinds.has('inv_fun')).toBe(true);

    // Must exclude open/import lines (line 2), nonzero numerals (line 3), ℝ subtraction (line 4),
    // Equiv.invFun (line 5), declaration name Foo.toReal (line 6), and proof bodies (lines 7–8)
    const hitLines = new Set(hits.map((h) => h.line));
    for (const excludedLine of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(hitLines.has(excludedLine)).toBe(false);
    }
    expect(hitLines.has(10)).toBe(true);
    expect(hitLines.has(11)).toBe(true);
    expect(hitLines.has(16)).toBe(true);
  });
});

describe('LaTeX scanner parity (lean-engineering-study)', () => {
  it('detects blueprint macros, theorem environments, and AI tool disclosures', () => {
    const tex = [
      '\\usepackage{leanblueprint}',
      '\\begin{theorem}\\label{thm:main}\\lean{Opt.main}\\leanok\\uses{lem:aux}',
      'Main convergence result.',
      '\\end{theorem}',
      '\\inputleannode{Opt.main}',
      'Formalization was assisted by Claude and Aristotle.',
    ].join('\n');

    const sig = scanLatexSource(tex);
    expect(sig.leanblueprint_pkg).toBe(1);
    expect(sig.theorem_envs).toBe(1);
    expect(sig.lean_macro).toBe(2);
    expect(sig.blueprint_uses).toBe(1);
    expect(sig.inputleannode).toBe(1);
    expect(sig.agent_tools).toEqual(['Aristotle', 'Claude']);
  });

  it('strips unescaped % comments while preserving escaped \\% and \\\\ comments', () => {
    const tex = [
      '100\\% verified \\begin{theorem}',
      '% \\begin{theorem} commented out Claude',
      'Line break\\\\% commented out \\inputleannode{Fake}',
      '\\end{theorem}',
    ].join('\n');

    const cleaned = stripLatexComments(tex);
    expect(cleaned).toContain('100\\% verified \\begin{theorem}');
    expect(cleaned).not.toContain('commented out');
    const sig = scanLatexSource(tex);
    expect(sig.theorem_envs).toBe(1);
    expect(sig.inputleannode).toBe(0);
    expect(sig.agent_tools).toEqual([]);
  });
});
