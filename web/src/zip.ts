// A streaming ZIP writer: files are stored as they are (no compression, so nothing waits on the
// CPU and already-compressed files don't grow), with the CRC worked out while the bytes go by.
// Zip64 records are written only when a file or the archive passes 4 GiB, so small archives stay
// readable by every unzip. Names are UTF-8 (flag bit 11).

export interface ZipEntry {
  /** Path inside the archive, '/'-separated. A trailing '/' makes it a folder. */
  name: string;
  /** Exact size in bytes (0 for folders). Used to decide on zip64 before the bytes arrive. */
  size: number;
  /** Last modified, ms since the epoch. */
  mtime: number;
  /** The file's bytes, in order. Not called for folders. */
  data?: () => AsyncIterable<Uint8Array>;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const MAX32 = 0xffffffff;
const te = new TextEncoder();

class Buf {
  private u: Uint8Array;
  private v: DataView;
  private o = 0;
  constructor(n: number) {
    this.u = new Uint8Array(n);
    this.v = new DataView(this.u.buffer);
  }
  u16(x: number) { this.v.setUint16(this.o, x, true); this.o += 2; return this; }
  u32(x: number) { this.v.setUint32(this.o, x >>> 0, true); this.o += 4; return this; }
  u64(x: number) { this.v.setBigUint64(this.o, BigInt(x), true); this.o += 8; return this; }
  bytes(b: Uint8Array) { this.u.set(b, this.o); this.o += b.length; return this; }
  get out() { return this.u; }
}

function dosTime(ms: number): { time: number; date: number } {
  const d = new Date(ms);
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

interface Written { name: Uint8Array; dir: boolean; crc: number; size: number; offset: number; time: number; date: number; zip64: boolean }

/**
 * Writes a ZIP of entries to sink, one piece at a time. progress gets the bytes of file data
 * written so far. Throws whatever the sink or an entry's data throws (the archive is then incomplete).
 */
export async function writeZip(entries: ZipEntry[], sink: (b: Uint8Array) => Promise<void> | void, progress?: (done: number) => void, signal?: AbortSignal): Promise<number> {
  let offset = 0;
  let done = 0;
  const put = async (b: Uint8Array) => { await sink(b); offset += b.length; };
  const written: Written[] = [];

  for (const e of entries) {
    signal?.throwIfAborted();
    const dir = e.name.endsWith('/');
    const name = te.encode(e.name);
    const { time, date } = dosTime(e.mtime);
    const zip64 = e.size >= MAX32;
    const start = offset;
    const local = new Buf(30 + name.length + (zip64 ? 20 : 0))
      .u32(0x04034b50).u16(zip64 ? 45 : 20).u16(0x0808).u16(0).u16(time).u16(date)
      .u32(0).u32(zip64 ? MAX32 : 0).u32(zip64 ? MAX32 : 0)
      .u16(name.length).u16(zip64 ? 20 : 0).bytes(name);
    if (zip64) local.u16(0x0001).u16(16).u64(0).u64(0);
    await put(local.out);

    let crc = 0;
    let size = 0;
    if (!dir && e.data) {
      for await (const part of e.data()) {
        signal?.throwIfAborted();
        crc = crc32(part, crc);
        size += part.length;
        await put(part);
        done += part.length;
        progress?.(done);
      }
    }
    if (size !== e.size) throw new Error(`${e.name}: expected ${e.size} bytes, got ${size}`);
    const desc = new Buf(zip64 ? 24 : 16).u32(0x08074b50).u32(crc);
    if (zip64) desc.u64(size).u64(size); else desc.u32(size).u32(size);
    await put(desc.out);
    written.push({ name, dir, crc, size, offset: start, time, date, zip64 });
  }

  const cdStart = offset;
  for (const w of written) {
    const bigSize = w.size >= MAX32;
    const bigOffset = w.offset >= MAX32;
    const extraLen = bigSize || bigOffset ? 4 + (bigSize ? 16 : 0) + (bigOffset ? 8 : 0) : 0;
    const needs = w.zip64 || bigOffset ? 45 : 20;
    const c = new Buf(46 + w.name.length + extraLen)
      .u32(0x02014b50).u16((3 << 8) | 45).u16(needs).u16(0x0808).u16(0).u16(w.time).u16(w.date)
      .u32(w.crc).u32(bigSize ? MAX32 : w.size).u32(bigSize ? MAX32 : w.size)
      .u16(w.name.length).u16(extraLen).u16(0).u16(0).u16(0)
      .u32(w.dir ? ((0o40755 << 16) | 0x10) : (0o100644 << 16))
      .u32(bigOffset ? MAX32 : w.offset).bytes(w.name);
    if (extraLen) {
      c.u16(0x0001).u16(extraLen - 4);
      if (bigSize) c.u64(w.size).u64(w.size);
      if (bigOffset) c.u64(w.offset);
    }
    await put(c.out);
  }
  const cdSize = offset - cdStart;
  const count = written.length;

  if (count >= 0xffff || cdStart >= MAX32 || cdSize >= MAX32) {
    const z64 = offset;
    await put(new Buf(56).u32(0x06064b50).u64(44).u16((3 << 8) | 45).u16(45).u32(0).u32(0)
      .u64(count).u64(count).u64(cdSize).u64(cdStart).out);
    await put(new Buf(20).u32(0x07064b50).u32(0).u64(z64).u32(1).out);
  }
  await put(new Buf(22).u32(0x06054b50).u16(0).u16(0)
    .u16(Math.min(count, 0xffff)).u16(Math.min(count, 0xffff))
    .u32(Math.min(cdSize, MAX32)).u32(Math.min(cdStart, MAX32)).u16(0).out);
  return offset;
}

/** Makes a name safe as one path segment inside an archive. */
export function zipSegment(name: string): string {
  const s = name.replace(/[\\/\x00-\x1f]+/g, '_').trim();
  return s === '' || s === '.' || s === '..' ? '_' : s;
}

/** Adds " (2)", " (3)"… before the extension until the path is free. */
export function uniquePath(path: string, used: Set<string>): string {
  if (!used.has(path.toLowerCase())) { used.add(path.toLowerCase()); return path; }
  const dir = path.endsWith('/');
  const base = dir ? path.slice(0, -1) : path;
  const slash = base.lastIndexOf('/') + 1;
  const dot = base.lastIndexOf('.');
  const cut = !dir && dot > slash ? dot : base.length;
  for (let n = 2; ; n++) {
    const p = `${base.slice(0, cut)} (${n})${base.slice(cut)}${dir ? '/' : ''}`;
    if (!used.has(p.toLowerCase())) { used.add(p.toLowerCase()); return p; }
  }
}
