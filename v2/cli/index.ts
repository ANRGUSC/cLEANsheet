#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyDynamicAttestation,
  buildDynamicBadgeEndpointJson,
  locateClaimDeclarations,
  parseDynamicReportV2,
  parseSemanticEvidence,
  TOOL_META,
  type DynamicAttestationSource,
  type DynamicRunnerEnvironment,
  type DynamicVerificationReportV2,
  type ScorecardReportV1,
  type StaticPreGateResult,
} from '../../src/core';
import {
  DEFAULT_MAX_READ_BYTES,
  MAX_ALLOWED_READ_BYTES,
  resolveMaxReadBytes,
  runLocalStaticAudit,
} from './snapshot-fs';

export interface CliVerifyOptions {
  command: 'static' | 'verify' | 'help';
  repoDir: string;
  subdir: string;
  owner: string;
  repo: string;
  commitSha: string;
  image: string;
  cacheDir: string;
  timeout: number;
  cpus: string;
  memory: string;
  pidsLimit: number;
  runnerEnv: DynamicRunnerEnvironment;
  workflowRef: string;
  force: boolean;
  runComparator: boolean;
  requireComparator: boolean;
  nanoda: boolean;
  theorems: string[];
  challengeExport: string;
  replayEnv: string;
  outPath: string;
  staticOutPath: string;
  badgeOutPath: string;
  lakeTargets: string[];
  modulePrefixes: string[];
  maxReadBytes?: number;
  semanticEvidencePath?: string;
}

export function parseCliArgs(argv: string[]): CliVerifyOptions {
  const opts: CliVerifyOptions = {
    command: 'help',
    repoDir: '',
    subdir: '',
    owner: '',
    repo: '',
    commitSha: '',
    image: process.env['CLEANSHEET_SANDBOX_IMAGE'] || TOOL_META.sandboxImage,
    cacheDir: process.env['CLEANSHEET_CACHE_DIR'] || '',
    timeout: 780,
    cpus: '2',
    memory: '8g',
    pidsLimit: 256,
    runnerEnv: 'local',
    workflowRef: process.env['GITHUB_WORKFLOW_REF'] || '',
    force: false,
    runComparator: false,
    requireComparator: false,
    nanoda: false,
    theorems: [],
    challengeExport: '',
    replayEnv: '',
    outPath: '',
    staticOutPath: '',
    badgeOutPath: '',
    lakeTargets: [],
    modulePrefixes: [],
  };

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return opts;
  }

  let idx = 0;
  const first = argv[0]!;
  if (first === 'static' || first === 'verify' || first === 'help') {
    opts.command = first;
    idx = 1;
  } else {
    opts.command = 'verify';
  }

  while (idx < argv.length) {
    const arg = argv[idx]!;
    const next = argv[idx + 1];
    switch (arg) {
      case '--repo-dir':
        if (next) {
          opts.repoDir = next;
          idx += 2;
        } else {
          throw new Error('--repo-dir requires a value');
        }
        break;
      case '--subdir':
        if (next !== undefined) {
          opts.subdir = next;
          idx += 2;
        } else {
          throw new Error('--subdir requires a value');
        }
        break;
      case '--owner':
        if (next) {
          opts.owner = next;
          idx += 2;
        } else {
          throw new Error('--owner requires a value');
        }
        break;
      case '--repo':
        if (next) {
          opts.repo = next;
          idx += 2;
        } else {
          throw new Error('--repo requires a value');
        }
        break;
      case '--commit-sha':
        if (next) {
          opts.commitSha = next;
          idx += 2;
        } else {
          throw new Error('--commit-sha requires a value');
        }
        break;
      case '--image':
        if (next) {
          opts.image = next;
          idx += 2;
        } else {
          throw new Error('--image requires a value');
        }
        break;
      case '--cache-dir':
        if (next) {
          opts.cacheDir = next;
          idx += 2;
        } else {
          throw new Error('--cache-dir requires a value');
        }
        break;
      case '--timeout':
        if (next) {
          opts.timeout = Number.parseInt(next, 10) || 780;
          idx += 2;
        } else {
          throw new Error('--timeout requires a value');
        }
        break;
      case '--cpus':
        if (next) {
          opts.cpus = next;
          idx += 2;
        } else {
          throw new Error('--cpus requires a value');
        }
        break;
      case '--memory':
        if (next) {
          opts.memory = next;
          idx += 2;
        } else {
          throw new Error('--memory requires a value');
        }
        break;
      case '--pids-limit':
        if (next) {
          opts.pidsLimit = Number.parseInt(next, 10) || 256;
          idx += 2;
        } else {
          throw new Error('--pids-limit requires a value');
        }
        break;
      case '--runner-env':
        if (next === 'github-hosted' || next === 'self-hosted' || next === 'local') {
          opts.runnerEnv = next;
          idx += 2;
        } else {
          throw new Error('--runner-env must be github-hosted | self-hosted | local');
        }
        break;
      case '--workflow-ref':
        if (next !== undefined) {
          opts.workflowRef = next;
          idx += 2;
        } else {
          throw new Error('--workflow-ref requires a value');
        }
        break;
      case '--out':
        if (next) {
          opts.outPath = next;
          idx += 2;
        } else {
          throw new Error('--out requires a value');
        }
        break;
      case '--static-out':
        if (next) {
          opts.staticOutPath = next;
          idx += 2;
        } else {
          throw new Error('--static-out requires a value');
        }
        break;
      case '--badge-out':
        if (next) {
          opts.badgeOutPath = next;
          idx += 2;
        } else {
          throw new Error('--badge-out requires a value');
        }
        break;
      case '--lake-target':
        if (next) {
          opts.lakeTargets.push(next);
          idx += 2;
        } else {
          throw new Error('--lake-target requires a value');
        }
        break;
      case '--module-prefix':
        if (next) {
          opts.modulePrefixes.push(next);
          idx += 2;
        } else {
          throw new Error('--module-prefix requires a value');
        }
        break;
      case '--force':
        opts.force = true;
        idx += 1;
        break;
      case '--replay-env':
        if (!next) throw new Error('--replay-env requires a variable name');
        opts.replayEnv = next;
        idx += 2;
        break;
      case '--nanoda':
        opts.nanoda = true;
        idx += 1;
        break;
      case '--theorem':
      case '--challenge-export':
        if (!next || next.startsWith('--')) throw new Error('Expected a theorem name or challenge export path');
        if (argv[idx] === '--theorem') opts.theorems.push(next);
        else opts.challengeExport = path.resolve(next);
        idx += 2;
        break;
      case '--run-comparator':
        opts.runComparator = true;
        idx += 1;
        break;
      case '--require-comparator':
        opts.requireComparator = true;
        idx += 1;
        break;
      case '--semantic-evidence':
        if (opts.command !== 'static') throw new Error('--semantic-evidence requires the static command');
        if (!next || next.startsWith('-')) throw new Error('--semantic-evidence requires a file');
        if (opts.semanticEvidencePath) throw new Error('Pass --semantic-evidence only once');
        opts.semanticEvidencePath = next;
        idx += 2;
        break;
      case '--max-read-bytes':
        if (!next || !/^\d+$/.test(next)) {
          throw new Error(
            `--max-read-bytes must be an integer between 1 and ${MAX_ALLOWED_READ_BYTES.toLocaleString()}`,
          );
        }
        opts.maxReadBytes = resolveMaxReadBytes(Number.parseInt(next, 10));
        idx += 2;
        break;
      default:
        if (!arg.startsWith('-') && !opts.repoDir) {
          opts.repoDir = arg;
          idx += 1;
        } else {
          throw new Error(`Unknown CLI argument: ${arg}`);
        }
    }
  }

  return opts;
}

/**
 * Merges static audit summary into a `DynamicVerificationReportV2` emitted by the
 * clean-room sandbox so `cleansheet-dynamic.v2.json` captures both static and dynamic results.
 */
export function attachStaticSummaryToDynamic(
  dynamicReport: DynamicVerificationReportV2,
  staticReport: ScorecardReportV1,
  preGate: StaticPreGateResult,
): DynamicVerificationReportV2 {
  return {
    ...dynamicReport,
    staticSummary: {
      tier: staticReport.summary.tier,
      ownedLoc: staticReport.summary.ownedLoc,
      ownedLeanFiles: staticReport.summary.ownedLeanFiles,
      preGatePassed: preGate.eligible,
      preGateReasons: preGate.reasons,
    },
  };
}

function writeJsonFile(filePath: string, data: unknown): void {
  const dir = path.dirname(path.resolve(filePath));
  mkdirSync(dir, { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function resolveSandboxScript(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../sandbox/run_cleanroom.py'),
    path.resolve(here, '../v2/sandbox/run_cleanroom.py'),
    path.resolve(here, '../../v2/sandbox/run_cleanroom.py'),
    path.resolve(process.cwd(), 'v2/sandbox/run_cleanroom.py'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error(`Could not locate v2/sandbox/run_cleanroom.py (searched: ${candidates.join(', ')})`);
}

function printHelp(): void {
  console.log(`cLEANsheet v${TOOL_META.version} Clean-Room CLI

Usage:
  cleansheet-cli static <repo-dir> [options]
      Run deterministic v1 static hygiene audit + v2 pre-gate check locally.

  cleansheet-cli verify <repo-dir> [options]
      Run v1 static pre-gate + two-phase offline Docker clean-room verification
      (Phase A cache prep -> Phase B --network=none lake build + Lean.collectAxioms)
      and emit combined cleansheet-dynamic.v2.json.

Options:
  --subdir <path>          Subdirectory inside the repository to audit
  --owner <owner>          GitHub owner metadata (optional)
  --repo <name>            GitHub repository name metadata (optional)
  --commit-sha <sha>       Explicit 40-char commit SHA (defaults to git HEAD)
  --image <docker-image>   Sandbox image (default: ${TOOL_META.sandboxImage})
  --cache-dir <dir>        Host cache directory for elan toolchains & Mathlib .oleans
  --timeout <sec>          Phase B build timeout in seconds (default: 780)
  --cpus <n>               Container CPU limit (default: 2)
  --memory <limit>         Container RAM limit (default: 8g)
  --pids-limit <n>         Container PIDs limit (default: 256)
  --runner-env <env>       github-hosted | self-hosted | local (default: local)
  --workflow-ref <ref>     Workflow ref metadata (defaults to GITHUB_WORKFLOW_REF)
  --lake-target <name>     Optional explicit Lake target (repeatable)
  --module-prefix <name>   Optional explicit axiom-audit module prefix (repeatable)
  --replay-env <name>      Rebuild with an admissible CLEANSHEET_INPUT_* variable unset and set to 1
  --theorem <name>         Select a theorem for the static audit template or dynamic replay (repeatable)
  --semantic-evidence <f>  Import reported semantic-evidence.v1 JSON alongside the static audit (unscored)
  --max-read-bytes <n>     Per-file local read limit in bytes (default: ${DEFAULT_MAX_READ_BYTES.toLocaleString()}; max: ${MAX_ALLOWED_READ_BYTES.toLocaleString()})
  --nanoda                 Run bundled Nanoda on the official checker input
  --challenge-export <f>   Use an independently supplied challenge export (works without comparator.json if --theorem is given; requires match)
  --run-comparator         Compare named targets best-effort using pinned Lake exports (unavailable on older toolchains does not fail)
  --require-comparator     Compare named targets and fail unless independent statement comparison confirms a match
  --force                  Bypass v1 static pre-gate (e.g. >15k LoC local verification)
  --out <file>             Write output JSON to file (defaults to stdout)
  --static-out <file>      Also write combined cleansheet-report.v1.json
  --badge-out <file>       Also write Shields.io endpoint cleansheet-badge.json
`);
}

export function runCli(argv: string[]): number {
  let opts: CliVerifyOptions;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  if (opts.command === 'help' || !opts.repoDir) {
    printHelp();
    return opts.command === 'help' ? 0 : 2;
  }

  const { snapshot, report: staticReport, preGate, packageDir } = runLocalStaticAudit({
    repoDir: opts.repoDir,
    owner: opts.owner || undefined,
    repo: opts.repo || undefined,
    commitSha: opts.commitSha || undefined,
    subdir: opts.subdir || undefined,
    requestedTheorems: opts.theorems,
    maxReadBytes: opts.maxReadBytes,
  });

  if (opts.command === 'static') {
    let semanticEvidence;
    if (opts.semanticEvidencePath) {
      try {
        const file = statSync(opts.semanticEvidencePath);
        const limit = resolveMaxReadBytes(opts.maxReadBytes);
        if (!file.isFile() || file.size > limit) throw new Error(`Expected a regular file of at most ${limit} bytes`);
        const bytes = readFileSync(opts.semanticEvidencePath);
        const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const reported = parseSemanticEvidence(json, text => createHash('sha256').update(text).digest('hex'));
        semanticEvidence = {
          trust: 'self-reported',
          inputSha256: createHash('sha256').update(bytes).digest('hex'),
          reported,
          checks: {
            suppliedStatementDigests: 'match',
            declarations: locateClaimDeclarations(snapshot, reported),
          },
        };
      } catch (err) {
        console.error(`Error: --semantic-evidence: ${err instanceof Error ? err.message : String(err)}`);
        return 2;
      }
    }
    const outPayload = {
      report: staticReport,
      semanticEvidence,
      preGate,
    };
    if (opts.outPath) {
      writeJsonFile(opts.outPath, outPayload);
      console.error(
        `[cLEANsheet static] ${staticReport.summary.badgeLabel} (${staticReport.summary.ownedLoc} LoC, preGate=${preGate.eligible ? 'PASS' : 'BLOCKED'}) -> ${opts.outPath}`,
      );
    } else {
      console.log(JSON.stringify(outPayload, null, 2));
    }
    return staticReport.summary.tier === 'Bronze' ? 1 : 0;
  }

  // `verify` command: enforce static pre-gate unless --force is set
  console.error(
    `[cLEANsheet v2] Static audit: ${staticReport.summary.badgeLabel} | ${staticReport.summary.ownedLoc} LoC | pre-gate=${preGate.eligible ? 'PASS' : 'BLOCKED'}`,
  );
  if (!preGate.eligible && !opts.force) {
    console.error('[cLEANsheet v2] Blocked by v1 static pre-gate (pass --force to override locally):');
    for (const r of preGate.reasons) {
      console.error(`  - ${r}`);
    }
    if (opts.staticOutPath) {
      writeJsonFile(opts.staticOutPath, staticReport);
    }
    if (opts.badgeOutPath) {
      writeJsonFile(opts.badgeOutPath, buildDynamicBadgeEndpointJson(staticReport));
    }
    return 2;
  }

  const sandboxScript = resolveSandboxScript();
  const pyArgs = [
    sandboxScript,
    '--repo-dir',
    path.resolve(opts.repoDir),
    '--commit-sha',
    staticReport.target.commitSha,
    '--image',
    opts.image,
    '--timeout',
    String(opts.timeout),
    '--cpus',
    opts.cpus,
    '--memory',
    opts.memory,
    '--pids-limit',
    String(opts.pidsLimit),
    '--runner-env',
    opts.runnerEnv,
  ];
  const effectiveSubdir = opts.subdir || packageDir;
  if (effectiveSubdir && !opts.subdir) {
    console.error(`[cLEANsheet v2] Auto-detected nested Lean package directory: ${effectiveSubdir}`);
  }
  if (effectiveSubdir) pyArgs.push('--subdir', effectiveSubdir);
  if (opts.owner) pyArgs.push('--owner', opts.owner);
  if (opts.repo) pyArgs.push('--repo', opts.repo);
  if (opts.cacheDir) pyArgs.push('--cache-dir', opts.cacheDir);
  if (opts.workflowRef) pyArgs.push('--workflow-ref', opts.workflowRef);
  if (opts.lakeTargets.length > 0) pyArgs.push('--lake-targets', ...opts.lakeTargets);
  if (opts.modulePrefixes.length > 0) pyArgs.push('--module-prefixes', ...opts.modulePrefixes);
  if (opts.replayEnv) pyArgs.push('--replay-env', opts.replayEnv);
  if (opts.nanoda) pyArgs.push('--nanoda');
  if (opts.challengeExport) pyArgs.push('--challenge-export', opts.challengeExport);
  for (const theorem of opts.theorems) pyArgs.push('--theorem', theorem);
  if (opts.runComparator) pyArgs.push('--run-comparator');
  if (opts.requireComparator) pyArgs.push('--require-comparator');

  const tmpOut = opts.outPath || '';
  if (tmpOut) {
    pyArgs.push('--out', tmpOut);
  }

  const proc = spawnSync(process.platform === 'win32' ? 'python' : 'python3', pyArgs, {
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1' },
    stdio: tmpOut ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'inherit'],
  });

  if (proc.error) {
    console.error(`[cLEANsheet v2] Failed to invoke clean-room sandbox: ${proc.error.message}`);
    return 1;
  }

  const rawJson = tmpOut
    ? existsSync(tmpOut)
      ? readFileSync(tmpOut, 'utf8')
      : ''
    : (proc.stdout ?? '');

  if (!rawJson.trim()) {
    console.error('[cLEANsheet v2] Sandbox produced no JSON output.');
    return proc.status ?? 1;
  }

  const parsedDynamic = JSON.parse(rawJson) as DynamicVerificationReportV2;
  // Preserve the requested target.subdir (even when building an auto-detected nested package like `lean/`)
  // so SHA cache keys align with root-level repository URLs.
  const normalizedTargetDynamic: DynamicVerificationReportV2 = {
    ...parsedDynamic,
    target: {
      ...parsedDynamic.target,
      ...(opts.subdir ? { subdir: opts.subdir } : {}),
    },
  };
  if (!opts.subdir) {
    delete normalizedTargetDynamic.target.subdir;
  }
  const combinedDynamic = attachStaticSummaryToDynamic(
    normalizedTargetDynamic,
    staticReport,
    preGate,
  );

  if (opts.outPath) {
    writeJsonFile(opts.outPath, combinedDynamic);
  } else {
    console.log(JSON.stringify(combinedDynamic, null, 2));
  }

  const source: DynamicAttestationSource =
    opts.runnerEnv === 'github-hosted' ? 'github-sigstore-attestation' : 'uploaded-file';
  const att = parseDynamicReportV2(combinedDynamic, source);
  const combinedStaticReport = applyDynamicAttestation(staticReport, att);

  if (opts.staticOutPath) {
    writeJsonFile(opts.staticOutPath, combinedStaticReport);
  }
  if (opts.badgeOutPath) {
    writeJsonFile(
      opts.badgeOutPath,
      buildDynamicBadgeEndpointJson(combinedStaticReport, combinedDynamic),
    );
  }

  console.error(
    `[cLEANsheet v2] Dynamic verdict: build=${combinedDynamic.build.status} axiomsClean=${combinedDynamic.axioms.clean} checkedTheorems=${combinedDynamic.axioms.checkedTheorems} badge="${combinedStaticReport.summary.badgeLabel}"`,
  );

  return proc.status === 0 && combinedDynamic.build.passed && combinedDynamic.axioms.clean ? 0 : 1;
}

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  process.exit(runCli(process.argv.slice(2)));
}
