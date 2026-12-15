/** Compact, bounded view for the scorecard. The CLI JSON retains the full export audit. */
export interface VerificationEvidence {
  commitSha: string;
  cacheIdentity: string;
  targets: string[];
  coveredTheorems?: string[];
  sha256?: string;
  targetOrigin?: string;
  proofReplay: CheckOutcome;
  axiomPolicy: CheckOutcome;
  sourceReplay: { status: string; variable?: string; outcomes: Array<{ value: string | null; status: string }> };
  secondChecker: CheckOutcome;
  statementComparison: CheckOutcome;
  packet: Array<{ name: string; type: string; body?: string; observation?: string; source?: string }>;
  assumptions: Array<{ theorem: string; axiom: string; package?: string; module?: string; revision?: string }>;
  constructionUses: Array<{ theorem: string; tactic: string; source?: string; reads: string[] }>;
  omissions: string[];
}
interface CheckOutcome {
  status: string;
  detail?: string;
  tool?: string;
  sha256?: string;
  targets?: string[];
  origin?: string;
  permittedAxioms?: string[];
  challengeDigest?: string;
}

function record(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {};
}
function strings(v: unknown, limit = 32): string[] {
  return Array.isArray(v) ? v.slice(0, limit).filter((x): x is string => typeof x === 'string') : [];
}
function str(v: unknown): string | undefined { return typeof v === 'string' ? v.slice(0, 8192) : undefined; }
const outcomes = new Set(['accepted', 'rejected', 'unavailable', 'inconclusive', 'resource_limit', 'not_requested']);
function outcome(v: unknown): CheckOutcome {
  const obj = record(v);
  return { status: typeof obj.status === 'string' && outcomes.has(obj.status) ? obj.status : 'inconclusive',
    detail: str(obj.detail), tool: str(obj.tool), sha256: str(obj.sha256), targets: strings(obj.targets),
    origin: str(obj.origin), permittedAxioms: strings(obj.permittedAxioms),
    challengeDigest: str(record(obj.challenge).sha256 ?? obj.challengeDigest) };
}

export function parseEvidence(value: unknown, commit: string): VerificationEvidence | undefined {
  const obj = record(value);
  if (obj.commitSha !== commit || typeof obj.cacheIdentity !== 'string' || !/^[a-f0-9]{64}$/.test(obj.cacheIdentity)) return undefined;
  const artifact = record(obj.artifact);
  const sha256 = str(artifact.sha256 ?? obj.sha256);
  const targets = strings(obj.targets);
  const coveredTheorems = strings(artifact.coveredTheorems ?? obj.coveredTheorems);
  const packet = record(obj.readingPacket);
  const entries = Array.isArray(obj.packet) ? obj.packet.map(x => [record(x).name, x] as const)
    : Object.entries(record(packet.declarations));
  const proofReplay = outcome(obj.proofReplay);
  if (proofReplay.status === 'accepted' && (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || !targets.length ||
      !Array.isArray(obj.targets) || obj.targets.length !== targets.length ||
      new Set(targets).size !== targets.length || !targets.every(t => t && coveredTheorems.includes(t)))) {
    proofReplay.status = 'inconclusive';
  }
  const secondChecker = outcome(obj.secondChecker);
  if (secondChecker.status === 'accepted' && (secondChecker.sha256 !== sha256 ||
      JSON.stringify(secondChecker.targets) !== JSON.stringify(targets))) secondChecker.status = 'inconclusive';
  const deps = record(obj.dependencies);
  const used = deps.proofTermAssumptions ?? obj.assumptions;
  const assumptions = (Array.isArray(used) ? used.slice(0, 256) : []).flatMap(raw => {
    const row = record(raw);
    const loc = record(row.definition ?? row);
    return typeof row.theorem === 'string' && typeof row.axiom === 'string'
      ? [{ theorem: row.theorem, axiom: row.axiom, package: str(loc.package), module: str(loc.module), revision: str(loc.revision) }] : [];
  });
  const construction = deps.constructionUses ?? obj.constructionUses;
  const constructionUses = (Array.isArray(construction) ? construction.slice(0, 64) : []).flatMap(raw => {
    const row = record(raw);
    const loc = record(row.location);
    return typeof row.theorem === 'string' && typeof row.tactic === 'string'
      ? [{ theorem: row.theorem, tactic: row.tactic, source: str(loc.url ?? row.source), reads: strings(loc.ambientReads ?? row.reads) }] : [];
  });
  const replay = record(obj.sourceReplay);
  const runs = Array.isArray(replay.outcomes) ? replay.outcomes.slice(0, 2).map(r => ({
    value: str(record(r).value) ?? null, status: str(record(r).status) ?? 'inconclusive' })) : [];
  return { commitSha: commit, axiomPolicy: outcome(obj.axiomPolicy),
    sourceReplay: { status: str(replay.status) ?? 'unverified', variable: str(replay.variable), outcomes: runs }, cacheIdentity: obj.cacheIdentity, sha256, targets, coveredTheorems, proofReplay,
    targetOrigin: str(obj.targetOrigin), assumptions, constructionUses, secondChecker,
    statementComparison: outcome(obj.statementComparison),
    packet: entries.slice(0, 64).flatMap(([name, raw]) => {
      const d = record(raw);
      if (typeof name !== 'string' || typeof d.type !== 'string') return [];
      return [{ name, type: str(d.type)!, body: str(d.body ?? d.bodyStatus), observation: str(d.observation),
        source: str(record(d.source).url ?? d.source) }];
    }), omissions: strings(packet.omissions ?? obj.omissions, 16) };
}

export function rejectedCheck(e?: VerificationEvidence): boolean {
  return !!e && (e.sourceReplay.status === 'different_outcomes' ||
    [e.proofReplay, e.axiomPolicy, e.secondChecker, e.statementComparison].some(c => c.status === 'rejected'));
}

export function acceptedReplay(e?: VerificationEvidence): boolean {
  return Boolean(e && e.proofReplay.status === 'accepted' && e.targets.length &&
    e.targets.every(name => e.coveredTheorems?.includes(name)) && !rejectedCheck(e));
}
