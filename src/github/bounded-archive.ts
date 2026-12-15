import { Gunzip, Unzip, UnzipInflate } from 'fflate';

const MB = 1024 * 1024;

function feed(input: Uint8Array, stream: Unzip | Gunzip): void {
  if (!input.length || input.length > 64 * MB) throw new Error('Invalid archive or compressed input over 64 MiB.');
  // Bound the output allocated between callbacks even with inaccurate ZIP sizes.
  for (let i = 0; i < input.length; i += 4096) {
    stream.push(input.subarray(i, i + 4096), i + 4096 >= input.length);
  }
}

function join(parts: Uint8Array[], size: number): Uint8Array {
  const output = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

export function boundedGunzip(input: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  feed(input, new Gunzip(data => {
    size += data.byteLength;
    if (size > 32 * MB) throw new Error('Expanded manuscript archive exceeds 32 MiB.');
    parts.push(data);
  }));
  return join(parts, size);
}

export function readZip(input: Uint8Array, select: (name: string) => boolean,
  fileLimit = 4 * MB, totalLimit = 32 * MB): Record<string, Uint8Array> {
  const entries: Record<string, Uint8Array> = Object.create(null);
  let count = 0;
  let total = 0;
  let pending = 0;
  const zip = new Unzip(file => {
    const name = file.name;
    if (++count > 8000) throw new Error('ZIP entry limit exceeded (8000). Remove build artifacts.');
    if (Object.hasOwn(entries, name)) throw new Error('Duplicate ZIP entry: ' + name);
    entries[name] = new Uint8Array();
    if (name.endsWith('/') || !select(name)) return;
    const check = (size: number) => {
      if (size > fileLimit || total + size > totalLimit) throw new Error('ZIP expansion limit exceeded at ' + name);
    };
    check(file.originalSize ?? 0);
    let size = 0;
    const parts: Uint8Array[] = [];
    pending++;
    file.ondata = (error, data, final) => {
      if (error) throw error;
      size += data.byteLength;
      check(size);
      if (data.length) parts.push(data);
      if (final) {
        pending--;
        total += size;
        entries[name] = join(parts, size);
      }
    };
    file.start();
  });
  zip.register(UnzipInflate);
  feed(input, zip);
  if (pending || !count) throw new Error('Incomplete or empty ZIP archive.');
  return entries;
}
