// Thumbnail tests. Need sharp: cd aws/worker && npm install
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { derive } from "../worker/derive.mjs";

const sharp = createRequire(new URL("../worker/index.mjs", import.meta.url))("sharp");
const photo = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: "#80618e" } });

test("display copies are turned upright, smaller, and hold no EXIF or GPS", async () => {
  const input = await photo(3000, 2000).withExif({ IFD0: { Make: "Phone", Orientation: "6" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "40/1 1/1 1/1" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  assert.ok((await sharp(input).metadata()).exif);
  const out = await derive(input, "jpg");
  assert.equal(out.status, "ready");
  const [thumb, preview] = await Promise.all([sharp(out.thumb).metadata(), sharp(out.preview).metadata()]);
  assert.deepEqual([thumb.format, thumb.width, thumb.height], ["webp", 480, 480]);
  assert.deepEqual([preview.width, preview.height], [1365, 2048], "portrait, as it was taken");
  for (const m of [thumb, preview]) assert.ok(!m.exif && !m.xmp && !m.iptc && !m.orientation);
});
test("small photos aren't enlarged", async () => {
  const out = await derive(await photo(300, 200).png().toBuffer(), "png");
  const preview = await sharp(out.preview).metadata();
  assert.deepEqual([preview.width, preview.height], [300, 200]);
});
test("unreadable files and HEIC are reported, not hidden", async () => {
  assert.equal((await derive(Buffer.from("\xff\xd8\xffnope", "latin1"), "jpg")).status, "failed");
  assert.equal((await derive(Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic", "latin1"), "heic")).status, "unsupported");
});
test("a photo cut short is still shown if it can be", async () => {
  const noise = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#fff", noise: { type: "gaussian", mean: 128, sigma: 60 } } }).jpeg().toBuffer();
  assert.equal((await derive(noise.subarray(0, noise.length * 0.7), "jpg")).status, "ready");
});
