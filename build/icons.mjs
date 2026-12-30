// Makes every icon from icon.svg. Run "node build/icons.mjs" after changing it. It needs Playwright.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const rounded = readFileSync(new URL('icon.svg', import.meta.url), 'utf8');
// Phones cut the corners themselves, so theirs fills the whole square and keeps the ninja clear of the edge.
const square = rounded.replace(' rx="112"', '').replace('<g id="ninja">', '<g id="ninja" transform="translate(256 256) scale(.86) translate(-256 -269)">');
const browser = await chromium.launch();
const page = await browser.newPage();

async function png(svg, size, see = true) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  return page.screenshot({ omitBackground: see });
}
/** One picture inside an .ico: rows from the bottom up, then an empty mask. The largest stays a PNG. */
async function entry(size) {
  const data = await png(rounded, size);
  if (size === 256) return data;
  const pixels = Buffer.from(await page.evaluate(async ([src, n]) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const g = Object.assign(document.createElement('canvas'), { width: n, height: n }).getContext('2d');
    g.drawImage(img, 0, 0);
    return [...g.getImageData(0, 0, n, n).data];
  }, [`data:image/png;base64,${data.toString('base64')}`, size]));
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0); head.writeInt32LE(size, 4); head.writeInt32LE(size * 2, 8); head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14);
  const rows = [];
  for (let y = size - 1; y >= 0; y--) for (let x = 0; x < size; x++) { const i = (y * size + x) * 4; rows.push(pixels[i + 2], pixels[i + 1], pixels[i], pixels[i + 3]); }
  return Buffer.concat([head, Buffer.from(rows), Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}

const save = (file, data) => writeFileSync(new URL(file, import.meta.url), data);
save('icon.png', await png(rounded, 1024));
save('../src/ui/logo.png', await png(rounded, 256));
save('../src/ui/touch-icon.png', await png(square, 180, false));
save('../src/ui/phone-icon.png', await png(square, 512, false));

// Linux takes a folder with one picture for each size.
mkdirSync(new URL('icons', import.meta.url), { recursive: true });
for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) save(`icons/${s}x${s}.png`, await png(rounded, s));

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const pictures = [];
for (const s of sizes) pictures.push(await entry(s));
const list = Buffer.alloc(6 + 16 * sizes.length);
list.writeUInt16LE(1, 2);
list.writeUInt16LE(sizes.length, 4);
let at = list.length;
sizes.forEach((s, i) => {
  const o = 6 + 16 * i;
  list[o] = s % 256; list[o + 1] = s % 256;
  list.writeUInt16LE(1, o + 4); list.writeUInt16LE(32, o + 6); list.writeUInt32LE(pictures[i].length, o + 8); list.writeUInt32LE(at, o + 12);
  at += pictures[i].length;
});
save('icon.ico', Buffer.concat([list, ...pictures]));
await browser.close();
