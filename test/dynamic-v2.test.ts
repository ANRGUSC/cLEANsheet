import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeSnapshot,
  applyDynamicAttestation,
  buildAgentFixPrompt,
  buildDynamicBadgeEndpointJson,
  evaluateStaticPreGate,
  formatAxiomProfile,
  isCryptographicallyVerifiedAttestation,
  isTrustedRunnerProvenance,
  parseDynamicReportV2,
  inspectGitHubAttestationBundle,
  type DynamicVerificationReportV2,
  type RepoSnapshot,
} from '../src/core';
import {
  dispatchReviewerForkVerification,
  dispatchWorkerVerification,
  fetchGithubDynamicAttestation,
  fetchWorkerDynamicStatus,
} from '../src/github/dynamic-bridge';
import { attachStaticSummaryToDynamic, parseCliArgs } from '../v2/cli/index';
import { runLocalStaticAudit } from '../v2/cli/snapshot-fs';

const SHA_1 = 'a'.repeat(40);
const SHA_2 = 'b'.repeat(40);
const DEP_SHA = 'c'.repeat(40);

function makeGoldSnapshot(overrides: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    sourceKind: 'github-public',
    owner: 'example-lab',
    repo: 'clean-paper',
    commitSha: SHA_1,
    defaultBranch: 'main',
    defaultBranchHeadSha: SHA_1,
    allPaths: [
      'lean-toolchain',
      'lakefile.toml',
      'lake-manifest.json',
      'Main.lean',
      '.github/workflows/ci.yml',
      'README.md',
      'LICENSE',
    ],
    files: {
      'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
      'lakefile.toml': 'name = "clean_paper"\n[[lean_lib]]\nname = "Main"\n',
      'lake-manifest.json': JSON.stringify({
        packages: [{ type: 'git', name: 'mathlib', rev: DEP_SHA }],
      }),
      'Main.lean': [
        'theorem ok : True := trivial',
        'example : ∃ n : Nat, n = 0 := ⟨0, rfl⟩',
        '#print axioms ok',
      ].join('\n'),
      '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n',
      'README.md':
        '# Clean Paper\n| Result | Lean |\n| :--- | :--- |\n| Thm 1 | `ok` |\nScope: exact model. Assisted by Claude.\n',
      LICENSE: 'BSD-3-Clause\n',
    },
    ...overrides,
  };
}

function makeSampleDynamicV2(
  overrides: Partial<DynamicVerificationReportV2> = {},
): DynamicVerificationReportV2 {
  return {
    schemaVersion: 'cleansheet-dynamic.v2',
    verifierVersion: '2.0.0',
    executedAt: '2026-11-29T03:00:00Z',
    target: {
      owner: 'example-lab',
      repo: 'clean-paper',
      commitSha: SHA_1,
    },
    environment: {
      networkMode: 'none',
      securityFlags: ['--network=none', '--user=65534:65534', '--cap-drop=ALL'],
      leanToolchain: 'leanprover/lean4:v4.14.0',
      runnerEnvironment: 'github-hosted',
      workflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
    },
    build: {
      status: 'pass',
      exitCode: 0,
      passed: true,
      wallTimeSec: 18.4,
    },
    axioms: {
      clean: true,
      targetModulesCount: 1,
      checkedTheorems: 12,
      standardAxiomsUsed: ['propext', 'Classical.choice', 'Quot.sound'],
      nonstandardAxiomsDetected: [],
      sorryAxDetected: false,
      ofReduceBoolDetected: false,
      trustCompilerDetected: false,
      unexpectedAxioms: [],
    },
    ...overrides,
  };
}

function encodeDsseBundle(statement: unknown): unknown {
  const b64 = Buffer.from(JSON.stringify(statement), 'utf8').toString('base64');
  return {
    dsseEnvelope: {
      payloadType: 'application/vnd.in-toto+json',
      payload: b64,
    },
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('v2 Dynamic Clean-Room Core (pre-gate, Sigstore provenance, attestation upgrade)', () => {
  it('passes static pre-gate for compact official-toolchain repos and blocks >15k LoC with Reviewer Fork fallback', () => {
    const cleanReport = analyzeSnapshot(makeGoldSnapshot());
    const okGate = evaluateStaticPreGate(cleanReport);
    expect(okGate.eligible).toBe(true);
    expect(okGate.reasons).toEqual([]);
    expect(okGate.exceedsCompactCeiling).toBe(false);

    // Oversized (>15,000 LoC) repo -> routes to Reviewer Fork fallback
    const hugeLean = Array.from({ length: 15_200 }, (_, i) => `theorem t_${i} : True := trivial`).join('\n');
    const bigSnap = makeGoldSnapshot({
      files: {
        ...makeGoldSnapshot().files,
        'Main.lean': hugeLean,
      },
    });
    const bigReport = analyzeSnapshot(bigSnap);
    const bigGate = evaluateStaticPreGate(bigReport);
    expect(bigGate.eligible).toBe(false);
    expect(bigGate.exceedsCompactCeiling).toBe(true);
    expect(bigGate.recommendedFallback).toBe('reviewer-fork');

    // Live sorry -> blocked by pre-gate
    const sorrySnap = makeGoldSnapshot({
      files: {
        ...makeGoldSnapshot().files,
        'Main.lean': 'theorem bad : True := by sorry\n',
      },
    });
    const sorryGate = evaluateStaticPreGate(analyzeSnapshot(sorrySnap));
    expect(sorryGate.eligible).toBe(false);
    expect(sorryGate.reasons.some((r) => r.includes('soundness bypass'))).toBe(true);
  });

  it('inspects Sigstore DSSE metadata and blocks spoofed workflows or self-hosted runners', () => {
    const validBundle = encodeDsseBundle({
      subject: [{ name: 'cleansheet-dynamic.v2.json', digest: { sha256: 'f'.repeat(64) } }],
      predicateType: 'https://slsa.dev/provenance/v1',
      predicate: {
        buildDefinition: {
          internalParameters: {
            github: {
              job_workflow_ref: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
              runner_environment: 'github-hosted',
              repository: 'example-lab/clean-paper',
              sha: SHA_1,
            },
          },
        },
      },
    });
    const validCheck = inspectGitHubAttestationBundle(validBundle, SHA_1);
    expect(validCheck.metadataMatches).toBe(true);
    expect(validCheck.runnerEnvironment).toBe('github-hosted');
    expect(validCheck.workflowRef).toBe('ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2');

    // Spoofed workflow repository -> REJECTED
    const spoofedWorkflow = encodeDsseBundle({
      predicate: {
        buildDefinition: {
          internalParameters: {
            github: {
              job_workflow_ref: 'attacker/cLEANsheet/.github/workflows/verify.yml@v2',
              runner_environment: 'github-hosted',
              sha: SHA_1,
            },
          },
        },
      },
    });
    expect(inspectGitHubAttestationBundle(spoofedWorkflow, SHA_1).metadataMatches).toBe(false);

    // Self-hosted runner -> REJECTED (prevents compromised runner tampering)
    const selfHosted = encodeDsseBundle({
      predicate: {
        buildDefinition: {
          internalParameters: {
            github: {
              job_workflow_ref: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
              runner_environment: 'self-hosted',
              sha: SHA_1,
            },
          },
        },
      },
    });
    expect(inspectGitHubAttestationBundle(selfHosted, SHA_1).metadataMatches).toBe(false);

    // Mismatched SHA -> REJECTED
    expect(inspectGitHubAttestationBundle(validBundle, SHA_2).metadataMatches).toBe(false);
  });

  it('upgrades Static Gold to Verified Gold ONLY on verified provenance, labeling uploads Self-Reported', () => {
    const staticGold = analyzeSnapshot(makeGoldSnapshot());
    expect(staticGold.summary.badgeLabel).toBe('cLEANsheet Static Gold');

    // 1. Uploaded local JSON -> NEVER upgrades to Verified Gold
    const uploadedAtt = parseDynamicReportV2(makeSampleDynamicV2(), 'uploaded-file');
    expect(uploadedAtt.trustLevel).toBe('self-reported');
    const withUpload = applyDynamicAttestation(staticGold, uploadedAtt);
    expect(withUpload.summary.verificationScope).toBe('static');
    expect(withUpload.summary.badgeLabel).toBe('cLEANsheet Static Gold');

    // 2. Cryptographically verified Sigstore / Worker attestation -> upgrades to Verified Gold
    const verifiedAtt = parseDynamicReportV2(makeSampleDynamicV2(), 'github-sigstore-attestation');
    expect(verifiedAtt.trustLevel).toBe('verified-gold-eligible');
    const withVerified = applyDynamicAttestation(staticGold, verifiedAtt);
    expect(withVerified.summary.verificationScope).toBe('dynamic-verified');
    expect(withVerified.summary.badgeLabel).toBe('cLEANsheet Verified Gold');

    const badgeJson = buildDynamicBadgeEndpointJson(withVerified, makeSampleDynamicV2());
    expect(badgeJson).toEqual({
      schemaVersion: 1,
      label: 'cLEANsheet Verified',
      message: 'Gold',
      color: 'D4AF37',
    });

    // 3. Axiom failure prevents Verified Gold even with trusted provenance
    const dirtyDyn = makeSampleDynamicV2({
      axioms: {
        clean: false,
        targetModulesCount: 1,
        checkedTheorems: 12,
        standardAxiomsUsed: ['propext'],
        nonstandardAxiomsDetected: ['sorryAx'],
        sorryAxDetected: true,
        ofReduceBoolDetected: false,
        trustCompilerDetected: false,
        unexpectedAxioms: [{ theorem: 'Main.ok', axioms: ['sorryAx'] }],
      },
    });
    const dirtyAtt = parseDynamicReportV2(dirtyDyn, 'github-sigstore-attestation');
    const withDirty = applyDynamicAttestation(staticGold, dirtyAtt);
    expect(withDirty.summary.verificationScope).toBe('static');
    expect(buildDynamicBadgeEndpointJson(withDirty, dirtyDyn).message).toBe('Axiom Check Failed');

    // 4. Missing default build target (strict build fail + permissive fallback axiom analysis)
    const noDefaultDyn = makeSampleDynamicV2({
      verifierVersion: '2.1.0',
      build: {
        status: 'fail_no_default_target',
        exitCode: 2,
        passed: false,
        wallTimeSec: 3.2,
        builtModulesCount: 0,
        declaredLibs: ['PATP'],
        fallback: {
          targets: ['PATP'],
          passed: true,
          exitCode: 0,
          wallTimeSec: 16.5,
          builtModulesCount: 7,
        },
        errorSummary: 'Bare `lake build` exited 0 without compiling any .olean modules.',
      },
      axioms: {
        clean: true,
        targetModulesCount: 7,
        checkedTheorems: 25,
        standardAxiomsUsed: ['propext', 'Classical.choice', 'Quot.sound'],
        nonstandardAxiomsDetected: [],
        sorryAxDetected: false,
        ofReduceBoolDetected: false,
        trustCompilerDetected: false,
        unexpectedAxioms: [],
        auditedViaFallback: true,
      },
    });
    const noDefaultAtt = parseDynamicReportV2(noDefaultDyn, 'worker-verified-cache');
    expect(noDefaultAtt.buildPassed).toBe(false);
    expect(noDefaultAtt.buildStatus).toBe('fail_no_default_target');
    expect(noDefaultAtt.fallbackBuild?.passed).toBe(true);
    expect(noDefaultAtt.fallbackBuild?.targets).toEqual(['PATP']);
    expect(noDefaultAtt.axiomClean).toBe(true);
    expect(noDefaultAtt.auditedViaFallback).toBe(true);
    expect(noDefaultAtt.checkedTheorems).toBe(25);
    // Runner provenance is still verified GitHub-hosted, while Verified Gold strictly stays false!
    expect(isTrustedRunnerProvenance(noDefaultAtt, SHA_1)).toBe(true);
    expect(isCryptographicallyVerifiedAttestation(noDefaultAtt, SHA_1)).toBe(false);
    const withNoDefault = applyDynamicAttestation(staticGold, noDefaultAtt);
    expect(withNoDefault.summary.verificationScope).toBe('static');
    expect(buildDynamicBadgeEndpointJson(withNoDefault, noDefaultDyn).message).toBe(
      'Missing Default Target',
    );

    // 5. Zero-theorem build (T2 regression): buildPassed=true & axiomClean=true with checkedTheorems=0 NEVER gets Verified Gold
    const zeroThmDyn = makeSampleDynamicV2({
      build: {
        status: 'pass',
        exitCode: 0,
        passed: true,
        wallTimeSec: 12.1,
        builtModulesCount: 1,
        declaredLibs: ['AIM272'],
      },
      axioms: {
        clean: true,
        targetModulesCount: 1,
        checkedTheorems: 0,
        standardAxiomsUsed: [],
        nonstandardAxiomsDetected: [],
        sorryAxDetected: false,
        ofReduceBoolDetected: false,
        trustCompilerDetected: false,
        unexpectedAxioms: [],
      },
    });
    const zeroThmAtt = parseDynamicReportV2(zeroThmDyn, 'worker-verified-cache');
    expect(zeroThmAtt.checkedTheorems).toBe(0);
    expect(zeroThmAtt.axiomClean).toBe(false);
    expect(zeroThmAtt.axiomCheckError).toContain('0 theorems');
    expect(zeroThmAtt.trustLevel).toBe('self-reported');
    expect(isCryptographicallyVerifiedAttestation(zeroThmAtt, SHA_1)).toBe(false);

    // Even a legacy cached attestation with axiomClean:true and checkedTheorems:0 is rejected by applyDynamicAttestation
    const legacyZeroAtt = {
      ...zeroThmAtt,
      axiomClean: true,
      axiomCheckError: undefined,
      errorSummary: undefined,
    };
    expect(isCryptographicallyVerifiedAttestation(legacyZeroAtt, SHA_1)).toBe(false);
    const withZeroThm = applyDynamicAttestation(staticGold, legacyZeroAtt);
    expect(withZeroThm.summary.verificationScope).toBe('static');
    expect(withZeroThm.summary.badgeLabel).toBe('cLEANsheet Static Gold');
    expect(withZeroThm.dynamicAttestation?.axiomClean).toBe(false);
    expect(withZeroThm.dynamicAttestation?.axiomCheckError).toContain('0 audited theorems');
    expect(buildDynamicBadgeEndpointJson(withZeroThm, zeroThmDyn).message).toBe('Axiom Audit Error');
  });

  it('emits an informational default-target note in Stage 1 Category 3 without blocking Static Gold', () => {
    const missingDefault = analyzeSnapshot(makeGoldSnapshot());
    expect(missingDefault.summary.tier).toBe('Gold');
    const cat3Missing = missingDefault.categories.find((c) => c.id === 3)!;
    expect(cat3Missing.status).toBe('Pass');
    expect(cat3Missing.metrics['hasDefaultTarget']).toBe(false);
    expect(cat3Missing.findings.some((f) => f.ruleId === 'missing_default_target' && f.severity === 'info')).toBe(true);

    const withDefault = analyzeSnapshot(
      makeGoldSnapshot({
        files: {
          ...makeGoldSnapshot().files,
          'lakefile.toml': 'name = "clean_paper"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"\n',
        },
      }),
    );
    const cat3With = withDefault.categories.find((c) => c.id === 3)!;
    expect(cat3With.metrics['hasDefaultTarget']).toBe(true);
    expect(cat3With.findings.some((f) => f.ruleId === 'missing_default_target')).toBe(false);
  });
});

describe('v2 CLI local snapshot loader & combined report builder', () => {
  it('audits a local repo directory using src/core, skips .lake/vendor, and merges staticSummary', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cleansheet-cli-test-'));
    tempDirs.push(dir);
    mkdirSync(path.join(dir, '.lake', 'packages', 'mathlib'), { recursive: true });
    mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });

    writeFileSync(path.join(dir, 'lean-toolchain'), 'leanprover/lean4:v4.14.0\n');
    writeFileSync(path.join(dir, 'lakefile.toml'), 'name = "demo"\n[[lean_lib]]\nname = "Demo"\n');
    writeFileSync(
      path.join(dir, 'Demo.lean'),
      'theorem demo_ok : True := trivial\nexample : ∃ x : Nat, x = 0 := ⟨0, rfl⟩\n#print axioms demo_ok\n',
    );
    // Excluded .lake file containing sorry must NEVER poison the static audit
    writeFileSync(
      path.join(dir, '.lake', 'packages', 'mathlib', 'Noise.lean'),
      'theorem noise : False := by sorry\n',
    );
    writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lake build\n');
    writeFileSync(path.join(dir, 'LICENSE'), 'BSD-3-Clause\n');
    writeFileSync(
      path.join(dir, 'README.md'),
      '# Demo\n| Result | Lean |\n| :--- | :--- |\n| Thm 1 | `demo_ok` |\nScope: standalone.\n',
    );

    const { report, preGate } = runLocalStaticAudit({
      repoDir: dir,
      owner: 'example-lab',
      repo: 'demo',
      commitSha: SHA_1,
    });
    expect(report.summary.tier).toBe('Gold');
    expect(preGate.eligible).toBe(true);

    const combined = attachStaticSummaryToDynamic(makeSampleDynamicV2(), report, preGate);
    expect(combined.staticSummary?.tier).toBe('Gold');
    expect(combined.staticSummary?.preGatePassed).toBe(true);

    const parsedArgs = parseCliArgs([
      'verify',
      dir,
      '--subdir',
      'lean',
      '--cpus',
      '2',
      '--memory',
      '8g',
      '--force',
      '--out',
      'out.json',
    ]);
    expect(parsedArgs.command).toBe('verify');
    expect(parsedArgs.subdir).toBe('lean');
    expect(parsedArgs.force).toBe(true);
    expect(parsedArgs.outPath).toBe('out.json');
  });

  it('auto-detects nested lean/ package directory when auditing repo root', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cleansheet-nested-test-'));
    tempDirs.push(dir);
    mkdirSync(path.join(dir, 'lean'), { recursive: true });
    writeFileSync(path.join(dir, 'lean', 'lean-toolchain'), 'leanprover/lean4:v4.33.1\n');
    writeFileSync(path.join(dir, 'lean', 'lakefile.toml'), 'name = "nested"\n[[lean_lib]]\nname = "Nested"\n');
    writeFileSync(path.join(dir, 'lean', 'Nested.lean'), 'theorem ok : True := trivial\n');

    const { packageDir, preGate } = runLocalStaticAudit({
      repoDir: dir,
      owner: 'example-lab',
      repo: 'nested-repo',
      commitSha: SHA_1,
    });
    expect(packageDir).toBe('lean');
    expect(preGate.eligible).toBe(true);
  });
});

describe('Frontend v2 Dynamic Bridge (src/github/dynamic-bridge.ts)', () => {
  it('reads cached Worker verification status and dispatches / handles fallback cleanly', async () => {
    const cachedAtt = parseDynamicReportV2(makeSampleDynamicV2(), 'worker-verified-cache');
    const statusRes = await fetchWorkerDynamicStatus({
      workerUrl: 'https://worker.dev',
      owner: 'example-lab',
      repo: 'clean-paper',
      commitSha: SHA_1,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ status: 'cached', cached: true, attestation: cachedAtt }),
          { status: 200 },
        ),
    });
    expect(statusRes.status).toBe('cached');
    expect(statusRes.attestation?.axiomClean).toBe(true);

    // Verify optional kernel-Expr totalizationHazards round-trips cleanly through parseDynamicReportV2
    const withHazards = parseDynamicReportV2(
      {
        ...makeSampleDynamicV2(),
        totalizationHazards: {
          count: 2,
          byConstruct: { 'ENNReal.toReal': 1, 'HDiv.hDiv': 1 },
          samples: [
            { decl: 'Pkg.main_thm', construct: 'ENNReal.toReal' },
            { decl: 'Pkg.ratio', construct: 'HDiv.hDiv', type: 'Nat' },
          ],
        },
      },
      'worker-verified-cache',
    );
    expect(withHazards.totalizationHazards).toEqual({
      count: 2,
      byConstruct: { 'ENNReal.toReal': 1, 'HDiv.hDiv': 1 },
      samples: [
        { decl: 'Pkg.main_thm', construct: 'ENNReal.toReal' },
        { decl: 'Pkg.ratio', construct: 'HDiv.hDiv', type: 'Nat' },
      ],
    });

    // Verify constructive-vs-classical axiom profiling and noncomputable statement constants
    expect(formatAxiomProfile([])).toBe('Constructive (0 axioms)');
    expect(formatAxiomProfile(['propext'])).toBe('Standard Lean axioms (propext)');
    expect(formatAxiomProfile(['propext', 'Quot.sound'])).toBe(
      'Standard Lean axioms (Quot.sound, propext)',
    );
    expect(formatAxiomProfile(['propext', 'Classical.choice', 'Quot.sound'])).toBe(
      'Standard classical axioms (Classical.choice, Quot.sound, propext)',
    );
    expect(formatAxiomProfile(['propext'], ['sorryAx'])).toBe('Non-standard axioms (sorryAx)');

    const baseDyn = makeSampleDynamicV2();
    const withProfileAndNc = parseDynamicReportV2(
      {
        ...baseDyn,
        verifierVersion: '2.1.0',
        axioms: {
          ...baseDyn.axioms,
          axiomProfile: 'Standard classical axioms (Classical.choice, Quot.sound, propext)',
          constructiveTheorems: 5,
          classicalTheorems: 6,
          standardNonClassicalTheorems: 1,
        },
        noncomputableStatements: {
          constantCount: 2,
          theoremCount: 2,
          constants: ['Pkg.ncPolicy', 'Pkg.ncBound'],
          samples: [
            { theorem: 'Pkg.main_thm', constants: ['Pkg.ncPolicy'] },
            { theorem: 'Pkg.bound_thm', constants: ['Pkg.ncBound'] },
          ],
        },
      },
      'worker-verified-cache',
    );
    expect(withProfileAndNc.axiomProfile).toBe(
      'Standard classical axioms (Classical.choice, Quot.sound, propext)',
    );
    expect(withProfileAndNc.constructiveTheorems).toBe(5);
    expect(withProfileAndNc.classicalTheorems).toBe(6);
    expect(withProfileAndNc.standardNonClassicalTheorems).toBe(1);
    expect(withProfileAndNc.noncomputableStatements).toEqual({
      constantCount: 2,
      theoremCount: 2,
      constants: ['Pkg.ncPolicy', 'Pkg.ncBound'],
      samples: [
        { theorem: 'Pkg.main_thm', constants: ['Pkg.ncPolicy'] },
        { theorem: 'Pkg.bound_thm', constants: ['Pkg.ncBound'] },
      ],
    });

    // Normalized DynamicAttestationV2 round-trip (KV cache) preserves additive fields
    const reparsedNorm = parseDynamicReportV2(withProfileAndNc, 'worker-verified-cache');
    expect(reparsedNorm.axiomProfile).toBe(withProfileAndNc.axiomProfile);
    expect(reparsedNorm.constructiveTheorems).toBe(5);
    expect(reparsedNorm.noncomputableStatements).toEqual(withProfileAndNc.noncomputableStatements);

    // Legacy cached 2.0.0/2.1.0 entries without the new optional fields continue to parse cleanly
    expect(cachedAtt.axiomProfile).toBeUndefined();
    expect(cachedAtt.constructiveTheorems).toBeUndefined();
    expect(cachedAtt.noncomputableStatements).toBeUndefined();
    expect(cachedAtt.trustLevel).toBe('verified-gold-eligible');

    // AI fix prompt includes noncomputable statement review notes when present
    const goldWithNc = applyDynamicAttestation(analyzeSnapshot(makeGoldSnapshot()), withProfileAndNc);
    expect(goldWithNc.summary.verificationScope).toBe('dynamic-verified');
    const aiPrompt = buildAgentFixPrompt(goldWithNc);
    expect(aiPrompt).toContain('Noncomputable Statement Constants');
    expect(aiPrompt).toContain('`Pkg.ncPolicy`');
    expect(aiPrompt).toContain('`Pkg.main_thm`');

    const quotaFallback = await dispatchWorkerVerification({
      workerUrl: 'https://worker.dev',
      owner: 'example-lab',
      repo: 'clean-paper',
      commitSha: SHA_1,
      passcode: 'CONF-2026',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: 'Global daily cap reached',
            code: 'GLOBAL_QUOTA_EXCEEDED',
            fallback: 'reviewer-fork',
          }),
          { status: 429 },
        ),
    });
    expect(quotaFallback.kind).toBe('fallback');
    expect(quotaFallback.fallback).toBe('reviewer-fork');
  });

  it('does not promote decoded metadata without a matching subject and dispatches Reviewer Fork Runner workflow', async () => {
    const validBundle = encodeDsseBundle({
      predicate: {
        buildDefinition: {
          internalParameters: {
            github: {
              job_workflow_ref: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
              runner_environment: 'github-hosted',
              sha: SHA_1,
            },
          },
        },
      },
    });

    const sigRes = await fetchGithubDynamicAttestation({
      owner: 'example-lab',
      repo: 'clean-paper',
      commitSha: SHA_1,
      subjectSha256: 'e'.repeat(64),
      fetchImpl: async (url) => {
        if (String(url).includes('/attestations/')) {
          return new Response(JSON.stringify({ attestations: [{ bundle: validBundle }] }), {
            status: 200,
          });
        }
        return new Response('{}', { status: 404 });
      },
    });
    expect(sigRes.attestation).toBeUndefined();
    expect(sigRes.provenanceNote).toContain('none matched');

    // Reviewer Fork dispatch
    let capturedUrl = '';
    const forkRes = await dispatchReviewerForkVerification({
      forkRepo: 'alice/cleansheet-runner',
      targetOwner: 'example-lab',
      targetRepo: 'clean-paper',
      commitSha: SHA_1,
      pat: 'ghp_test',
      fetchImpl: async (url) => {
        capturedUrl = String(url);
        return new Response(null, { status: 204 });
      },
    });
    expect(forkRes.ok).toBe(true);
    expect(capturedUrl).toBe(
      'https://api.github.com/repos/alice/cleansheet-runner/actions/workflows/cleansheet-verify.yml/dispatches',
    );
  });
});
