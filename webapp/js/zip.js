// Reading the images out of a ZIP file, in the browser (js/library.js). Only the list of files at its
// end is read at first; each image is then read from its own part of the file, so a large ZIP is never
// all in memory. Decompression is the browser's own (DecompressionStream, "deflate-raw").
const Zip = (() => {
  const MAX_BYTES = 200 * 1024 * 1024;   // the ZIP itself
  const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // each image in it, as the form's own limit (js/new.js)
  const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

  const isZip = (file) => /\.zip$/i.test(file.name) || /^application\/(x-)?zip(-compressed)?$/.test(file.type);

  async function bytes(file, start, end) {
    return new DataView(await file.slice(start, end).arrayBuffer());
  }

  /** The ZIP's images: { total, others, entries: [{ name, open() -> Promise<File> }] }, in the ZIP's
   * order. others: how many files in it aren't images (or can't be read: encrypted, too large). */
  async function images(file) {
    if (file.size > MAX_BYTES) throw new Error(`${file.name} is over ${MAX_BYTES / 1024 / 1024} MB. Please split it into smaller ZIP files.`);
    if (typeof DecompressionStream === "undefined") throw new Error("This browser can't open ZIP files. Please update it, or add the images one by one.");
    const bad = () => new Error(`Couldn't read ${file.name}. Is it a ZIP file?`);

    // The end of central directory record: in the last 22 bytes, or before a comment (up to 64 KB).
    const tailStart = Math.max(0, file.size - 22 - 0xffff);
    const tail = await bytes(file, tailStart, file.size);
    let eocd = -1;
    for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw bad();
    const count = tail.getUint16(eocd + 10, true);
    const cdSize = tail.getUint32(eocd + 12, true);
    const cdOffset = tail.getUint32(eocd + 16, true);
    if (cdOffset === 0xffffffff || cdOffset + cdSize > file.size) throw bad(); // ZIP64: not for 200 MB

    const cd = await bytes(file, cdOffset, cdOffset + cdSize);
    const entries = [];
    let others = 0;
    for (let i = 0, p = 0; i < count; i++) {
      if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw bad();
      const flags = cd.getUint16(p + 8, true);
      const method = cd.getUint16(p + 10, true);
      const compressed = cd.getUint32(p + 20, true);
      const size = cd.getUint32(p + 24, true);
      const nameLen = cd.getUint16(p + 28, true), extraLen = cd.getUint16(p + 30, true), commentLen = cd.getUint16(p + 32, true);
      const local = cd.getUint32(p + 42, true);
      const path = new TextDecoder().decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
      p += 46 + nameLen + extraLen + commentLen;

      const name = path.split("/").pop();
      if (!name) continue;                                         // a folder
      if (/(^|\/)__MACOSX\//.test(path) || name.startsWith(".")) continue; // macOS' extra files
      const type = TYPES[(name.split(".").pop() || "").toLowerCase()];
      if (!type || flags & 1 || ![0, 8].includes(method) || size > MAX_IMAGE_BYTES) { others++; continue; }
      entries.push({ name, open: () => read(file, { name, type, method, compressed, size, local }) });
    }
    return { total: entries.length, others, entries };
  }

  async function read(file, e) {
    const head = await bytes(file, e.local, e.local + 30);
    if (head.getUint32(0, true) !== 0x04034b50) throw new Error(`Couldn't read ${e.name} in ${file.name}.`);
    const start = e.local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    const data = file.slice(start, start + e.compressed);
    if (e.method === 0) return new File([data], e.name, { type: e.type });
    // Deflated: read up to the size the ZIP says, and no more (a ZIP can lie about it).
    const reader = data.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const parts = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > e.size || total > MAX_IMAGE_BYTES) throw new Error(`${e.name} in ${file.name} is larger than it says.`);
        parts.push(value);
      }
    } catch (err) {
      reader.cancel().catch(() => {});
      throw err.message?.includes(e.name) ? err : new Error(`Couldn't read ${e.name} in ${file.name}.`);
    }
    return new File(parts, e.name, { type: e.type });
  }

  return { MAX_BYTES, isZip, images };
})();
