import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  CITATION_META,
  formatBibtexCitation,
  formatPlainTextCitation,
  GRADING_CATEGORIES,
  TOOL_META,
} from '../src/core/metadata';

describe('M0 bootstrap smoke checks', () => {
  it('exposes consistent tool and citation metadata across metadata.ts, README.md, and CITATION.cff', () => {
    expect(TOOL_META.name).toBe('cLEANsheet');
    expect(TOOL_META.schemaVersion).toBe('cleansheet-report.v1');
    expect(TOOL_META.studyRepoUrl).toBe('https://github.com/ANRGUSC/lean-engineering-study');
    expect(TOOL_META.proofRosettaRepoUrl).toBe('https://github.com/ANRGUSC/proof-rosetta');
    expect(TOOL_META.citeUrl).toBe('https://anrgusc.github.io/cLEANsheet/?cite=1');
    expect(GRADING_CATEGORIES).toHaveLength(6);

    const bib = formatBibtexCitation();
    expect(bib).toContain('@misc{moeller2026lean_engineering,');
    expect(bib).toContain(CITATION_META.shortTitle);
    expect(bib).toContain(CITATION_META.paperUrl);
    expect(bib).toContain(`eprint        = {${CITATION_META.arxivId}}`);

    const plain = formatPlainTextCitation();
    expect(plain).toContain(CITATION_META.authors);
    expect(plain).toContain(CITATION_META.title);
    expect(plain).toContain(CITATION_META.paperUrl);

    const readme = readFileSync(resolve(process.cwd(), 'README.md'), 'utf8');
    expect(readme.replace(/\r\n/g, '\n')).toContain(bib);

    const cff = readFileSync(resolve(process.cwd(), 'CITATION.cff'), 'utf8');
    expect(cff).toContain('cff-version: 1.2.0');
    expect(cff).toContain(`title: "${CITATION_META.title}"`);
    expect(cff).toContain(`url: "${CITATION_META.paperUrl}"`);
    expect(cff).toContain(`license: ${TOOL_META.license}`);
    expect(cff).toContain(`version: "${TOOL_META.version}"`);
  });

  it('parses lakefile.toml snippets cleanly with smol-toml', () => {
    const parsed = parseToml('name = "demo"\n[[require]]\nname = "mathlib"\n');
    expect(parsed.name).toBe('demo');
    expect(Array.isArray(parsed.require)).toBe(true);
  });

  it('round-trips in-memory zip archives with fflate', () => {
    const zipped = zipSync({ 'Main.lean': strToU8('theorem t : True := trivial\n') });
    const unzipped = unzipSync(zipped);
    expect(new TextDecoder().decode(unzipped['Main.lean'])).toBe('theorem t : True := trivial\n');
  });
});
