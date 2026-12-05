import { describe, expect, it } from 'vitest';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { analyzeSnapshot } from '../src/core';
import { extractCompanionTexUpload, fetchCompanionArxiv, normalizeArxivId } from '../src/github/arxiv';
import { loadLocalZipSnapshot } from '../src/github/local-zip';
import { extractTexFromArxivPayload } from '../src/github/tar-tex';

/** Helper creating a valid minimal POSIX USTAR tar buffer in memory. */
function makeTar(files: Record<string, Uint8Array>): Uint8Array {
  const blocks: Uint8Array[] = [];
  const enc = new TextEncoder();

  for (const [name, data] of Object.entries(files)) {
    const header = new Uint8Array(512);
    header.set(enc.encode(name).subarray(0, 100), 0);
    header.set(enc.encode('0000644\0'), 100);
    header.set(enc.encode('0000000\0'), 108);
    header.set(enc.encode('0000000\0'), 116);
    header.set(enc.encode(`${data.length.toString(8).padStart(11, '0')}\0`), 124);
    header.set(enc.encode('00000000000\0'), 136);
    header.set(enc.encode('        '), 148);
    header[156] = 48; // '0' regular file
    header.set(enc.encode('ustar\0'), 257);
    header.set(enc.encode('00'), 263);

    let chksum = 0;
    for (let i = 0; i < 512; i++) chksum += header[i]!;
    header.set(enc.encode(`${chksum.toString(8).padStart(6, '0')}\0 `), 148);

    blocks.push(header);
    const paddedLen = Math.ceil(data.length / 512) * 512;
    const padded = new Uint8Array(paddedLen);
    padded.set(data, 0);
    blocks.push(padded);
  }
  blocks.push(new Uint8Array(1024)); // EOF zero blocks

  const total = blocks.reduce((acc, b) => acc + b.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const b of blocks) {
    out.set(b, offset);
    offset += b.length;
  }
  return out;
}

describe('Local / double-blind .zip archive loader', () => {
  it('strips common wrapper directory, ignores __MACOSX, and grades locally without network', () => {
    const zipped = zipSync({
      'submission-anon/lean-toolchain': strToU8('leanprover/lean4:v4.14.0\n'),
      'submission-anon/lakefile.toml': strToU8('name = "anon"\n[[lean_lib]]\nname = "Anon"\n'),
      'submission-anon/Anon/Main.lean': strToU8(
        'theorem main : True := trivial\n#print axioms main\n',
      ),
      'submission-anon/paper/main.tex': strToU8('\\begin{theorem}Main\\end{theorem}\n'),
      '__MACOSX/submission-anon/._Main.lean': strToU8('junk'),
    });

    const snapshot = loadLocalZipSnapshot(zipped, 'openreview-supp.zip');
    expect(snapshot.sourceKind).toBe('local-zip');
    expect(snapshot.allPaths).toContain('lean-toolchain');
    expect(snapshot.allPaths).toContain('Anon/Main.lean');
    expect(snapshot.allPaths.some((p) => p.includes('__MACOSX'))).toBe(false);

    const report = analyzeSnapshot(snapshot, '2026-11-28T00:00:00.000Z');
    expect(report.summary.tier).toBe('Gold');
    expect(report.target.permalink).toBeUndefined();
  });

  it('decodes companion SCOPE.md / AUDIT.md inside local .zip archives for Category 6 checks', () => {
    const zipped = zipSync({
      'anon/lean-toolchain': strToU8('leanprover/lean4:v4.14.0\n'),
      'anon/lakefile.toml': strToU8('name = "anon"\n[[lean_lib]]\nname = "Anon"\n'),
      'anon/Anon/Main.lean': strToU8('theorem main : True := trivial\n#print axioms main\n'),
      'anon/README.md': strToU8('# Anonymous Supplement\nSee `SCOPE.md`.\n'),
      'anon/SCOPE.md': strToU8(
        '| Theorem | Lean |\n|---|---|\n| Theorem 1 | `main` in `Anon/Main.lean` |\nScope: all finite cases.\n',
      ),
      'anon/AUDIT.md': strToU8('AI-assisted with Gemini; all statements human-audited.\n'),
      'anon/LICENSE': strToU8('BSD 3-Clause'),
    });

    const snapshot = loadLocalZipSnapshot(zipped, 'anon-scope.zip');
    expect(snapshot.files['SCOPE.md']).toContain('Theorem 1');
    expect(snapshot.files['AUDIT.md']).toContain('Gemini');

    const report = analyzeSnapshot(snapshot, '2026-12-01T00:00:00.000Z');
    const cat6 = report.categories.find((c) => c.id === 6)!;
    expect(cat6.status).toBe('Pass');
    expect(cat6.metrics['hasCorrespondenceTable']).toBe(true);
    expect(cat6.metrics['hasScopeNote']).toBe(true);
    expect(cat6.metrics['hasAiDisclosure']).toBe(true);
  });
});

describe('arXiv ID normalization, tar.gz .tex-only stripping, and Worker lookup', () => {
  it('normalizes raw IDs, arXiv: prefixes, and full arxiv.org URLs', () => {
    expect(normalizeArxivId('2611.18455')).toBe('2611.18455');
    expect(normalizeArxivId('arXiv:2611.18455v2')).toBe('2611.18455v2');
    expect(normalizeArxivId('https://arxiv.org/abs/2611.18455')).toBe('2611.18455');
    expect(normalizeArxivId('https://arxiv.org/pdf/2611.18455.pdf')).toBe('2611.18455');
    expect(() => normalizeArxivId('not-an-arxiv-id')).toThrow(/Invalid arXiv/i);
  });

  it('extracts ONLY .tex files from arXiv .tar.gz while stripping figures/PDFs and detecting PDF-only', () => {
    const tar = makeTar({
      'main.tex': strToU8('\\inputleannode{Opt.main}\\begin{theorem}T1\\end{theorem}'),
      'figures/plot.pdf': strToU8('%PDF-1.7 binary image'),
      'figures/graph.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    const targz = gzipSync(tar);

    const extracted = extractTexFromArxivPayload(targz);
    expect(extracted.kind).toBe('tex');
    expect(Object.keys(extracted.texFiles)).toEqual(['main.tex']);
    expect(extracted.texFiles['main.tex']).toContain('\\inputleannode{Opt.main}');

    const uploaded = extractCompanionTexUpload(targz, '2611.18455.tar.gz');
    expect(Object.keys(uploaded)).toEqual(['main.tex']);

    const pdfOnly = extractTexFromArxivPayload(strToU8('%PDF-1.5 ...'));
    expect(pdfOnly.kind).toBe('pdf-only');
    expect(pdfOnly.texFiles).toEqual({});
  });

  it('calls Worker /arxiv/:id and degrades gracefully when workerUrl is unset', async () => {
    await expect(fetchCompanionArxiv('2611.18455', {})).rejects.toThrow(/VITE_WORKER_URL/i);

    const res = await fetchCompanionArxiv('https://arxiv.org/abs/2611.18455', {
      workerUrl: 'https://worker.example.workers.dev/',
      fetchImpl: async (url) => {
        expect(url).toBe('https://worker.example.workers.dev/arxiv/2611.18455');
        return new Response(
          JSON.stringify({
            arxivId: '2611.18455',
            source: 'e-print',
            texFiles: { 'main.tex': '\\begin{theorem}Ok\\end{theorem}' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    expect(res.source).toBe('e-print');
    expect(res.texFiles['main.tex']).toContain('\\begin{theorem}');
  });
});
