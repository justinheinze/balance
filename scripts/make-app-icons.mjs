// `node scripts/make-app-icons.mjs` draws the installed-app icons, the Apple
// touch icon and the iPhone launch screens from the two pans mark, using the
// Playwright browser. Run it again after changing the mark or the colors;
// the PNGs it writes are committed, so a normal build never needs it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

// Playwright isn't a dependency of the app: use a global install (`npm i -g playwright`).
const { chromium } = createRequire(import.meta.url)("playwright");

const OUT = "public/app";
mkdirSync(`${OUT}/splash`, { recursive: true });

// The same shapes as BrandMark in src/components/ui.tsx and src/app/icon.svg, on a 100 x 100 tile:
// the tile, and the two half circles cut out of it.
const TILE = "M23 0H77A23 23 0 0 1 100 23V77A23 23 0 0 1 77 100H23A23 23 0 0 1 0 77V23A23 23 0 0 1 23 0Z";
const HALVES = "M15.84 48.04A28 28 0 0 1 71.84 48.04ZM28.16 51.96A28 28 0 0 0 84.16 51.96Z";
/** The tile with the halves as holes. */
const mark = (color, size) =>
  `<svg viewBox="0 0 100 100" width="${size}" height="${size}" fill="${color}" style="display:block"><path fill-rule="evenodd" d="${TILE}${HALVES}"/></svg>`;
/** The halves alone, for icons whose square is the tile. */
const halves = (color, size) =>
  `<svg viewBox="0 0 100 100" width="${size}" height="${size}" fill="${color}" style="display:block"><path d="${HALVES}"/></svg>`;

// The logo's own ink and paper, and the app's ground in light and dark (globals.css).
const INK = "#0b0d12";
const PAPER = "#ffffff";
const LIGHT = { ground: "#f3f6f9", ink: "#121c26" };
const DARK = { ground: "#0a0f15", ink: "#eef2f6" };

const font = readFileSync("src/app/fonts/Inter-latin.woff2").toString("base64");
const page0 = (body, w, h) => `<!doctype html><html><head><style>
  @font-face { font-family: "Inter"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; }
  html, body { margin: 0; width: ${w}px; height: ${h}px; overflow: hidden; }
  body { display: grid; place-items: center; font-family: "Inter", sans-serif; }
</style></head><body>${body}</body></html>`;

const browser = await chromium.launch();
const shot = async (file, w, h, body, scale = 1) => {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  await page.setContent(page0(body, w, h));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/${file}`, omitBackground: true });
  await page.close();
};

// "any" icons: the white tile with the halves cut out in ink, corners clear.
for (const size of [192, 512]) {
  await shot(`icon-${size}.png`, size, size,
    `<div style="width:${size}px;height:${size}px;border-radius:${size * 0.23}px;background:${PAPER}">${halves(INK, size)}</div>`);
}
// Maskable: the square is the tile (the device rounds it), so only the halves are drawn.
await shot("maskable-512.png", 512, 512, `<div style="width:512px;height:512px;background:${PAPER}">${halves(INK, 512)}</div>`);
// iOS takes this one picture and makes its own Dark, Tinted and Clear versions of it: a white ground is
// swapped for a dark one and the artwork keeps its colour, so ink halves on white vanish. Ink ground with
// white halves (the logo as drawn in light) reads in every style, because the mark is the only light part.
await shot("../../src/app/apple-icon.png", 180, 180, `<div style="width:180px;height:180px;background:${INK}">${halves(PAPER, 180)}</div>`);
// Android's themed (monochrome) icon: the shape only.
await shot("monochrome-512.png", 512, 512, `<div>${halves("#000", 512)}</div>`);

// iPhone launch screens, portrait: CSS width x height at the device's pixel ratio.
const SPLASH = [
  [440, 956, 3], [402, 874, 3], [420, 912, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3],
  [390, 844, 3], [375, 812, 3], [414, 896, 3], [414, 896, 2], [375, 667, 2],
];
for (const [w, h, r] of SPLASH) {
  for (const [name, c] of [["light", LIGHT], ["dark", DARK]]) {
    await shot(`splash/${w}x${h}@${r}-${name}.png`, w, h,
      `<div style="background:${c.ground};width:${w}px;height:${h}px;display:grid;place-items:center">
        <div style="display:flex;align-items:center;gap:.31em;color:${c.ink};font-size:32px;font-weight:600;letter-spacing:-.035em;line-height:1">
          ${mark(c.ink, 43)}two pans</div></div>`, r);
  }
}
await browser.close();
// The layout reads this list to write one launch-screen link per size.
writeFileSync("src/app/splash-screens.json", JSON.stringify(SPLASH) + "\n");
console.log(`Wrote icons and ${SPLASH.length * 2} launch screens to ${OUT}/`);
