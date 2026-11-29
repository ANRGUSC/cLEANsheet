import { describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  CITATION_META,
  formatBibtexCitation,
  GRADING_CATEGORIES,
  TOOL_META,
} from '../src/core/metadata';

describe('M0 bootstrap smoke checks', () => {
  it('exposes consistent tool and citation metadata', () => {
    expect(TOOL_META.name).toBe('cLEANsheet');
    expect(TOOL_META.schemaVersion).toBe('cleansheet-report.v1');
    expect(TOOL_META.studyRepoUrl).toBe('https://github.com/ANRGUSC/lean-engineering-study');
    expect(GRADING_CATEGORIES).toHaveLength(6);

    const bib = formatBibtexCitation();
    expect(bib).toContain('@misc{moeller2026lean_engineering,');
    expect(bib).toContain(CITATION_META.shortTitle);
    expect(bib).toContain(CITATION_META.paperPdfUrl);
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
