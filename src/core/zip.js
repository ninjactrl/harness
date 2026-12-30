// Reads zip files, which Word, Excel and PowerPoint files are too. Nothing in one is trusted: sizes are capped while unpacking.
import { inflateRawSync } from 'node:zlib';

const MAX_FILES = 5000;
const MAX_TOTAL = 200e6;

/** Lists what is in a zip. Each entry's data() unpacks it. */
export function unzip(zip) {
  const damaged = () => new Error('This zip file is damaged.');
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw damaged();
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff || count > MAX_FILES) throw new Error(`This zip has too many files. The most is ${MAX_FILES}.`);
  const out = [];
  let total = 0;
  try {
    for (let i = 0; i < count; i++) {
      if (zip.readUInt32LE(at) !== 0x02014b50) throw damaged();
      const [flags, method] = [zip.readUInt16LE(at + 8), zip.readUInt16LE(at + 10)];
      const [packed, size] = [zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
      const [nameSize, extra, comment] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
      const start = zip.readUInt32LE(at + 42);
      const raw = zip.subarray(at + 46, at + 46 + nameSize);
      at += 46 + nameSize + extra + comment;
      const name = raw.toString(flags & 0x800 || !raw.some((b) => b > 127) ? 'utf8' : 'latin1').replaceAll('\\', '/');
      if (name.endsWith('/') || /(^|\/)(__MACOSX\/|\.DS_Store$)/.test(name)) continue;
      if (flags & 1) throw new Error('This zip has a password. Unzip it first, then attach the files.');
      if (method !== 0 && method !== 8) throw new Error('This zip is packed in a way the app can\'t open. Unzip it first, then attach the files.');
      total += size;
      if (total > MAX_TOTAL) throw new Error('This zip is too large once unpacked. The most is 200 MB.');
      out.push({
        // Only a label. It never decides where something is written.
        name: name.split('/').filter((p) => p && p !== '.' && p !== '..').join('/'), size,
        data() {
          if (zip.readUInt32LE(start) !== 0x04034b50) throw damaged();
          const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
          const body = zip.subarray(from, from + packed);
          try { return method ? inflateRawSync(body, { maxOutputLength: Math.max(size, 1) }) : Buffer.from(body); } catch { throw damaged(); }
        },
      });
    }
  } catch (err) { throw err instanceof RangeError ? damaged() : err; }
  return out.filter((e) => e.name);
}
