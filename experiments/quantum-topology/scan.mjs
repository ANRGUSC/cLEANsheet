import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

// Resolve extensionless TypeScript imports as Vite would, without changing the scanner.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (fs.existsSync(url)) return next(url.href, context);
      }
    }
    return next(specifier, context);
  },
});

const [checker, repo] = process.argv.slice(2);
const core = file => import(pathToFileURL(path.resolve(checker, 'src/core', file)));
const { scanLeanCorpus } = await core('scanners/lean-files.ts');
const { stripLeanComments, scanTotalizationHazardsInFile, buildLineIndex } =
  await core('lexer/lean.ts');

const packaging = {
  declaredLibRoots: ['Canon'], ciSignals: [], comparatorSpecs: [], hasMathlibDep: true,
};
const positiveOrBenign = new Set(['printAxiomsHits', 'collectAxiomsHits', 'benignNotationHits']);

function scanFile(file, code) {
  const workspace = {
    ownedLeanPaths: [file],
    subdirPrefix: '',
    comparatorConfigPaths: [],
    readmePaths: [],
    excludedLeanFiles: [],
    hasChallengeFile: false,
    hasSolutionFile: false,
    hasBlueprintDir: false,
  };
  const scan = scanLeanCorpus({ files: { [file]: code } }, workspace, packaging);
  const hits = [];
  for (const [key, values] of Object.entries({ ...scan.soundness, ...scan.metaprog })) {
    if (!Array.isArray(values) || positiveOrBenign.has(key)) continue;
    for (const hit of values) hits.push([key, hit.line]);
  }

  // The summary caps examples per kind. Recover every hit and check the total.
  const clean = stripLeanComments(code);
  const hazards = scanTotalizationHazardsInFile(
    clean, code.split(/\r?\n/), buildLineIndex(clean), file, false,
  );
  assert.equal(hazards.length, scan.semantics.totalizationHazards.totalHits, file);
  for (const hazard of hazards) hits.push([hazard.kind, hazard.line]);

  // The same declaration can be indexed under multiple namespace suffixes.
  const byLine = new Map();
  for (const decl of scan.declarations.values()) {
    if (decl) byLine.set(decl.line, decl.name);
  }
  const decls = [...byLine].sort(([a], [b]) => a - b);
  return { hits, decls, lines: clean.split('\n').length };
}

const probe = [
  '-- sorry',
  'axiom a : True',
  'theorem b : True := by sorry',
  'def d (a b : Nat) := a / b',
].join('\n');
assert.deepEqual(scanFile('Canon/Probe.lean', probe).hits.sort(), [
  ['customAxiomHits', 2], ['division', 4], ['sorryHits', 3],
]);

const output = {};
for (const file of JSON.parse(fs.readFileSync(0, 'utf8'))) {
  output[file] = scanFile(file, fs.readFileSync(path.join(repo, 'library', file), 'utf8'));
}
console.log(JSON.stringify(output));
