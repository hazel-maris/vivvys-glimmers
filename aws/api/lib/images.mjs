// Recognise an image from its own bytes (never from its name) and read
// its size in pixels from the start of the file. No decoding here: the
// thumbnail worker does the full decode.

export const TYPES = {
  jpg: { mime: "image/jpeg", sniff: "jpeg" },
  png: { mime: "image/png", sniff: "png" },
  webp: { mime: "image/webp", sniff: "webp" },
  heic: { mime: "image/heic", sniff: "heif" },
  heif: { mime: "image/heif", sniff: "heif" }
};

const ascii = (b, from, to) => b.toString("latin1", from, to);
const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

function jpegSize(b) {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) };
    }
    if (marker === 0xda || marker === 0xd9) return null;
    at += 2 + b.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(b) {
  const kind = ascii(b, 12, 16);
  if (b.length < 30) return null;
  if (kind === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (kind === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}

// HEIF lists the size of the picture and of each tile: take the largest.
function heifSize(b) {
  let best = null;
  for (let at = b.indexOf("ispe"); at >= 0 && at + 16 <= b.length; at = b.indexOf("ispe", at + 4)) {
    const width = b.readUInt32BE(at + 8);
    const height = b.readUInt32BE(at + 12);
    if (!best || width * height > best.width * best.height) best = { width, height };
  }
  return best;
}

// Returns { kind, width, height } (size may be null if it lies further
// into the file) or null when it isn't a supported image.
export function inspectImage(b) {
  let kind = null;
  let size = null;
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { kind = "jpeg"; size = jpegSize(b); }
  else if (b.length >= 24 && ascii(b, 0, 8) === "\x89PNG\r\n\x1a\n" && ascii(b, 12, 16) === "IHDR") {
    kind = "png"; size = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  } else if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") { kind = "webp"; size = webpSize(b); }
  else if (b.length >= 16 && ascii(b, 4, 8) === "ftyp") {
    const end = Math.min(b.readUInt32BE(0), b.length, 128);
    for (let at = 8; at + 4 <= end; at += 4) if (HEIF_BRANDS.has(ascii(b, at, at + 4))) kind = "heif";
    if (kind) size = heifSize(b);
  }
  if (!kind) return null;
  if (size && (!size.width || !size.height)) return null;
  return { kind, width: size?.width ?? null, height: size?.height ?? null };
}
