import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTAINER_ENTRY_PATH = path.join(REPO_ROOT, 'v2', 'sandbox', 'container_entry.py');
const RUN_CLEANROOM_PATH = path.join(REPO_ROOT, 'v2', 'sandbox', 'run_cleanroom.py');
const CHECK_AXIOMS_PATH = path.join(REPO_ROOT, 'v2', 'sandbox', 'check_axioms.lean');

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function runContainerEntryHelper<T>(pythonSnippet: string, payload: Record<string, unknown>): T {
  const script = `
import importlib.util, json, pathlib, sys
spec = importlib.util.spec_from_file_location("container_entry", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.CHECK_AXIOMS_LIB = pathlib.Path(sys.argv[2])
payload = json.loads(sys.argv[3])
${pythonSnippet}
`;
  const stdout = execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    ['-c', script, CONTAINER_ENTRY_PATH, CHECK_AXIOMS_PATH, JSON.stringify(payload)],
    { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } },
  );
  return JSON.parse(stdout) as T;
}

describe('v2/sandbox/container_entry.py regression checks', () => {
  it('escapes hyphenated and non-identifier Lean module segments with guillemets in _make_axiom_driver (arXiv:2611.02392v2)', () => {
    const tmpProject = mkdtempSync(path.join(tmpdir(), 'cleansheet-hyphen-mod-'));
    tempDirs.push(tmpProject);

    const leanBuildDir = path.join(tmpProject, '.lake', 'build', 'lib', 'lean', 'BinaryPairBound');
    mkdirSync(leanBuildDir, { recursive: true });
    writeFileSync(path.join(leanBuildDir, 'Entropy-KL_Basics.olean'), '');
    writeFileSync(path.join(leanBuildDir, 'Merging-Contact_Bound.olean'), '');
    writeFileSync(path.join(leanBuildDir, 'MainTheorem.olean'), '');
    writeFileSync(path.join(tmpProject, '.lake', 'build', 'lib', 'lean', 'BinaryPairBound.olean'), '');

    const result = runContainerEntryHelper<{
      discovered: string[];
      driver: string;
      specialDriver: string;
    }>(
      `
discovered = mod._discover_built_modules(pathlib.Path(payload["projDir"]), [])
driver = mod._make_axiom_driver(discovered, ["BinaryPairBound"])
special_driver = mod._make_axiom_driver(
    ["My-Lib.Sub-Mod", "Pkg.2D_Grid", "BinaryPairBound.«Entropy-KL_Basics»", "Plain.Normal_Name'"],
    ["My-Lib", "Pkg", "BinaryPairBound", "Plain"],
)
print(json.dumps({"discovered": discovered, "driver": driver, "specialDriver": special_driver}))
`,
      { projDir: tmpProject },
    );

    expect([...result.discovered].sort()).toEqual([
      'BinaryPairBound',
      'BinaryPairBound.Entropy-KL_Basics',
      'BinaryPairBound.MainTheorem',
      'BinaryPairBound.Merging-Contact_Bound',
    ]);

    const importLines = result.driver
      .split('\n')
      .filter((line) => line.startsWith('import '));

    expect(importLines).toContain('import Lean');
    expect(importLines).toContain('import BinaryPairBound');
    expect(importLines).toContain('import BinaryPairBound.MainTheorem');
    expect(importLines).toContain('import BinaryPairBound.«Entropy-KL_Basics»');
    expect(importLines).toContain('import BinaryPairBound.«Merging-Contact_Bound»');
    expect(importLines).not.toContain('import BinaryPairBound.Entropy-KL_Basics');
    expect(importLines).not.toContain('import BinaryPairBound.Merging-Contact_Bound');

    const specialImportLines = result.specialDriver
      .split('\n')
      .filter((line) => line.startsWith('import '));

    expect(specialImportLines).toContain('import «My-Lib».«Sub-Mod»');
    expect(specialImportLines).toContain('import Pkg.«2D_Grid»');
    expect(specialImportLines).toContain('import BinaryPairBound.«Entropy-KL_Basics»');
    expect(specialImportLines).toContain("import Plain.Normal_Name'");
    expect(result.specialDriver).toContain('"«My-Lib»"');
  });

  it('strips both single-line and Lean v4.35 two-line Lake package mirror warnings while keeping errors', () => {
    const sample = [
      "warning: mathlib: repository '/work/repo/.lake/packages/mathlib' has local changes",
      'warning: plausible: repository has local changes:',
      '  /work/repo/.lake/packages/plausible',
      'warning: batteries: repository has local changes:',
      '  /work/repo/.lake/packages/batteries',
      'Main.lean:12:4: error: unknown identifier foo',
    ].join('\n');

    const result = runContainerEntryHelper<{ cleaned: string }>(
      `
print(json.dumps({"cleaned": mod._strip_mirror_warnings(payload["sample"])}))
`,
      { sample },
    );

    expect(result.cleaned).toBe('Main.lean:12:4: error: unknown identifier foo');
  });

  it('formats constructive-vs-classical axiomProfile and noncomputableStatements in run_cleanroom.py without breaking legacy payloads', () => {
    const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("run_cleanroom", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

constructive = mod._format_v2_report(
    owner="org", repo="constr", commit_sha="a"*40, subdir="",
    toolchain="leanprover/lean4:v4.33.1", image="img", runner_env="github-hosted",
    workflow_ref="ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2",
    security_flags=["--network=none"],
    phase_b_res={
        "exit_code": 0, "build_status": "pass", "wall_time_sec": 3.5,
        "axioms_audit": {
            "target_modules_count": 1, "total_theorems_checked": 4,
            "standard_axioms_used": [], "nonstandard_axioms_detected": [],
            "axiom_profile": "Constructive (0 axioms)",
            "constructive_theorem_count": 4, "classical_theorem_count": 0,
            "standard_nonclassical_theorem_count": 0,
            "sorry_ax_detected": False, "of_reduce_bool_detected": False,
            "trust_compiler_detected": False, "axioms_by_theorem": {"Demo.t": []},
            "noncomputable_statement_constants_count": 0,
            "noncomputable_statement_theorems_count": 0,
            "noncomputable_statement_constants": [],
            "noncomputable_statement_samples": [],
        },
    },
)

classical = mod._format_v2_report(
    owner="org", repo="class", commit_sha="b"*40, subdir="",
    toolchain="leanprover/lean4:v4.33.1", image="img", runner_env="github-hosted",
    workflow_ref="ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2",
    security_flags=["--network=none"],
    phase_b_res={
        "exit_code": 0, "build_status": "pass", "wall_time_sec": 6.2,
        "axioms_audit": {
            "target_modules_count": 2, "total_theorems_checked": 5,
            "standard_axioms_used": ["Classical.choice", "Quot.sound", "propext"],
            "nonstandard_axioms_detected": [],
            "axiom_profile": "Standard classical axioms (Classical.choice, Quot.sound, propext)",
            "constructive_theorem_count": 2, "classical_theorem_count": 2,
            "standard_nonclassical_theorem_count": 1,
            "sorry_ax_detected": False, "of_reduce_bool_detected": False,
            "trust_compiler_detected": False, "axioms_by_theorem": {},
            "noncomputable_statement_constants_count": 1,
            "noncomputable_statement_theorems_count": 1,
            "noncomputable_statement_constants": ["Demo.ncPolicy"],
            "noncomputable_statement_samples": [{"theorem": "Demo.main_thm", "constants": ["Demo.ncPolicy"]}],
        },
    },
)
print(json.dumps({"constructive": constructive, "classical": classical}))
`;
    const stdout = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', script, RUN_CLEANROOM_PATH], {
      encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' },
    });
    const parsed = JSON.parse(stdout) as {
      constructive: {
        axioms: Record<string, unknown>;
        noncomputableStatements: Record<string, unknown>;
      };
      classical: {
        axioms: Record<string, unknown>;
        noncomputableStatements: Record<string, unknown>;
      };
    };

    expect(parsed.constructive.axioms['clean']).toBe(true);
    expect(parsed.constructive.axioms['axiomProfile']).toBe('Constructive (0 axioms)');
    expect(parsed.constructive.axioms['constructiveTheorems']).toBe(4);
    expect(parsed.constructive.noncomputableStatements).toEqual({
      constantCount: 0,
      theoremCount: 0,
      constants: [],
      samples: [],
    });

    expect(parsed.classical.axioms['clean']).toBe(true);
    expect(parsed.classical.axioms['axiomProfile']).toBe(
      'Standard classical axioms (Classical.choice, Quot.sound, propext)',
    );
    expect(parsed.classical.axioms['constructiveTheorems']).toBe(2);
    expect(parsed.classical.axioms['classicalTheorems']).toBe(2);
    expect(parsed.classical.axioms['standardNonClassicalTheorems']).toBe(1);
    expect(parsed.classical.noncomputableStatements).toEqual({
      constantCount: 1,
      theoremCount: 1,
      constants: ['Demo.ncPolicy'],
      samples: [{ theorem: 'Demo.main_thm', constants: ['Demo.ncPolicy'] }],
    });
  });
});
