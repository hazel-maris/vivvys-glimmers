// Make the two display copies of a photo. sharp leaves out EXIF (and so
// GPS) unless told otherwise; the original file is never changed.

import sharp from "sharp";

const MAX_PIXELS = 220_000_000; // phones go up to 200 megapixels
sharp.cache(false);

async function make(input, failOn) {
  const open = () => sharp(input, { failOn, limitInputPixels: MAX_PIXELS, animated: false }).autoOrient().toColourspace("srgb");
  const preview = await open().resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  const thumb = await sharp(preview).resize(480, 480, { fit: "cover" }).webp({ quality: 74 }).toBuffer();
  return { preview, thumb };
}

// Returns { status: "ready", thumb, preview } or { status: "unsupported" | "failed" }.
export async function derive(input, ext) {
  let format;
  try { format = (await sharp(input, { limitInputPixels: MAX_PIXELS }).metadata()); } catch { format = null; }
  // The prebuilt sharp can't decode iPhone-style HEIC (patented codec).
  if ((ext === "heic" || ext === "heif") && (!format || format.compression === "hevc")) return { status: "unsupported" };
  if (!format) return { status: "failed" };
  try {
    return { status: "ready", ...await make(input, "warning") };
  } catch {
    // Slightly damaged photos can often still be shown.
    try { return { status: "ready", ...await make(input, "none") }; } catch {
      return { status: ext === "heic" || ext === "heif" ? "unsupported" : "failed" };
    }
  }
}
