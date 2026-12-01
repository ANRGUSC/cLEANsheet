import { describe, expect, it } from 'vitest';
import { disambiguateTreeRefAndSubdir, parseGithubInput } from '../src/github/url-parser';
import { planTreeFetch, suggestLeanSubdirs, type GitTreeEntry } from '../src/github/budget';
import { MemoryBlobCache } from '../src/github/cache';

describe('GitHub URL parser', () => {
  it('parses owner/repo shorthand and standard URLs', () => {
    expect(parseGithubInput('ANRGUSC/cLEANsheet')).toEqual({
      owner: 'ANRGUSC',
      repo: 'cLEANsheet',
    });
    expect(parseGithubInput('https://github.com/ANRGUSC/cLEANsheet.git')).toEqual({
      owner: 'ANRGUSC',
      repo: 'cLEANsheet',
    });
  });

  it('extracts ref and subdir from /tree/ and /blob/ URLs and disambiguates slash branches', () => {
    const parsed = parseGithubInput(
      'https://github.com/org/mono/tree/feature/lean-v2/papers/2026-foo',
    );
    expect(parsed.owner).toBe('org');
    expect(parsed.repo).toBe('mono');
    expect(parsed.treePathSegments).toEqual(['feature', 'lean-v2', 'papers', '2026-foo']);

    const resolved = disambiguateTreeRefAndSubdir(parsed.treePathSegments!, [
      'main',
      'feature/lean-v2',
    ]);
    expect(resolved).toEqual({ ref: 'feature/lean-v2', subdir: 'papers/2026-foo' });

    const blobParsed = parseGithubInput('https://github.com/org/repo/blob/main/Src/Main.lean');
    expect(blobParsed.ref).toBe('main');
    expect(blobParsed.subdir).toBe('Src');
  });

  it('rejects non-GitHub URLs', () => {
    expect(() => parseGithubInput('https://gitlab.com/org/repo')).toThrow(/github\.com/i);
  });
});

describe('Pre-download fetch budget & monorepo subdir suggester', () => {
  it('excludes .lake/ and vendor/ before counting budget and suggests ranked Lean package subdirs', () => {
    const entries: GitTreeEntry[] = [
      { path: 'lean-toolchain', type: 'blob', sha: '1', size: 25 },
      { path: 'README.md', type: 'blob', sha: '2', size: 400 },
      { path: '.github/workflows/ci.yml', type: 'blob', sha: '3', size: 500 },
      { path: 'papers/alpha/lakefile.toml', type: 'blob', sha: '4', size: 120 },
      { path: 'papers/alpha/lean-toolchain', type: 'blob', sha: '5', size: 25 },
      ...Array.from({ length: 12 }, (_, i) => ({
        path: `papers/alpha/Alpha/F${i}.lean`,
        type: 'blob' as const,
        sha: `a${i}`,
        size: 1000,
      })),
      ...Array.from({ length: 30 }, (_, i) => ({
        path: `papers/alpha/.lake/packages/mathlib/M${i}.lean`,
        type: 'blob' as const,
        sha: `m${i}`,
        size: 5000,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        path: `misc/M${i}.lean`,
        type: 'blob' as const,
        sha: `x${i}`,
        size: 1000,
      })),
    ];

    const plan = planTreeFetch(entries, {
      budget: {
        softMaxLeanFiles: 10,
        softMaxBytes: 1_000_000,
        hardMaxLeanFiles: 100,
        hardMaxBytes: 10_000_000,
        maxSingleFileBytes: 1_000_000,
      },
    });

    // Only the 12 alpha + 5 misc .lean files count (30 .lake files excluded!)
    expect(plan.ownedLeanCount).toBe(17);
    expect(plan.exceedsSoftBudget).toBe(true);
    expect(plan.candidateSubdirs[0]!.subdir).toBe('papers/alpha');
    expect(plan.candidateSubdirs[0]!.hasLakefile).toBe(true);

    // Scoping to papers/alpha stays within budget and still includes root CI + README
    const scoped = planTreeFetch(entries, { subdir: 'papers/alpha' });
    expect(scoped.ownedLeanCount).toBe(12);
    expect(scoped.pathsToFetch).toContain('.github/workflows/ci.yml');
    expect(scoped.pathsToFetch).toContain('README.md');
    expect(scoped.pathsToFetch.some((p) => p.includes('.lake'))).toBe(false);

    const suggestions = suggestLeanSubdirs(entries);
    expect(suggestions[0]!.subdir).toBe('papers/alpha');
  });

  it('fetches nested lean/ build files and skips references/*.tex on repo-root scans', () => {
    const entries: GitTreeEntry[] = [
      { path: 'README.md', type: 'blob', sha: '1', size: 300 },
      { path: 'LICENSE', type: 'blob', sha: '2', size: 100 },
      { path: 'lean/lean-toolchain', type: 'blob', sha: '3', size: 25 },
      { path: 'lean/lakefile.toml', type: 'blob', sha: '4', size: 150 },
      { path: 'lean/lake-manifest.json', type: 'blob', sha: '5', size: 400 },
      { path: 'lean/Main.lean', type: 'blob', sha: '6', size: 500 },
      { path: 'paper/main.tex', type: 'blob', sha: '7', size: 1200 },
      { path: 'references/1008.0200v1/cited.tex', type: 'blob', sha: '8', size: 1200 },
    ];

    const plan = planTreeFetch(entries);
    expect(plan.pathsToFetch).toContain('lean/lean-toolchain');
    expect(plan.pathsToFetch).toContain('lean/lakefile.toml');
    expect(plan.pathsToFetch).toContain('lean/lake-manifest.json');
    expect(plan.pathsToFetch).toContain('paper/main.tex');
    expect(plan.pathsToFetch).not.toContain('references/1008.0200v1/cited.tex');
  });

  it('fetches LICENSE-MIT, comparator.json, and caps Comparator/*.json fan-out', () => {
    const entries: GitTreeEntry[] = [
      { path: 'LICENSE-MIT', type: 'blob', sha: '1', size: 100 },
      { path: 'lean/lean-toolchain', type: 'blob', sha: '2', size: 25 },
      { path: 'lean/lakefile.toml', type: 'blob', sha: '3', size: 120 },
      { path: 'lean/comparator.json', type: 'blob', sha: '4', size: 200 },
      { path: 'lean/Main.lean', type: 'blob', sha: '5', size: 300 },
      ...Array.from({ length: 30 }, (_, i) => ({
        path: `lean/Comparator/spec_${i}.json`,
        type: 'blob' as const,
        sha: `c${i}`,
        size: 150,
      })),
    ];

    const plan = planTreeFetch(entries);
    expect(plan.pathsToFetch).toContain('LICENSE-MIT');
    expect(plan.pathsToFetch).toContain('lean/comparator.json');
    const fetchedCompJsons = plan.pathsToFetch.filter((p) => p.startsWith('lean/Comparator/'));
    expect(fetchedCompJsons.length).toBeLessThanOrEqual(20);
  });

  it('fetches root, docs/, and nested companion documentation files (SCOPE.md, THEOREMS.md, etc.)', () => {
    const entries: GitTreeEntry[] = [
      { path: 'README.md', type: 'blob', sha: '1', size: 200 },
      { path: 'SCOPE.md', type: 'blob', sha: '2', size: 400 },
      { path: 'docs/REPRODUCIBILITY.md', type: 'blob', sha: '3', size: 300 },
      { path: 'docs/unrelated.md', type: 'blob', sha: '4', size: 300 },
      { path: 'lean/lean-toolchain', type: 'blob', sha: '5', size: 25 },
      { path: 'lean/lakefile.toml', type: 'blob', sha: '6', size: 120 },
      { path: 'lean/THEOREMS.md', type: 'blob', sha: '7', size: 350 },
      { path: 'lean/Main.lean', type: 'blob', sha: '8', size: 500 },
    ];

    const plan = planTreeFetch(entries);
    expect(plan.pathsToFetch).toContain('SCOPE.md');
    expect(plan.pathsToFetch).toContain('docs/REPRODUCIBILITY.md');
    expect(plan.pathsToFetch).toContain('lean/THEOREMS.md');
    expect(plan.pathsToFetch).not.toContain('docs/unrelated.md');
  });
});

describe('MemoryBlobCache LRU eviction', () => {
  it('evicts oldest keys when maxChars is exceeded', async () => {
    const cache = new MemoryBlobCache(10);
    await cache.set('k1', '123456');
    await cache.set('k2', 'abcdef');
    expect(await cache.get('k1')).toBeUndefined();
    expect(await cache.get('k2')).toBe('abcdef');
  });
});
