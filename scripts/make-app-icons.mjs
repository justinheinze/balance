// `node scripts/make-app-icons.mjs` draws the installed-app icons and the
// iPhone launch screens into public/app/ from the three-stones mark, using
// the Playwright browser. Run it again after changing the mark or the colors;
// the PNGs it writes are committed, so a normal build never needs it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

// Playwright isn't a dependency of the app: use a global install (`npm i -g playwright`).
const { chromium } = createRequire(import.meta.url)("playwright");

const OUT = "public/app";
mkdirSync(`${OUT}/splash`, { recursive: true });

// The same path as BrandMark in src/components/ui.tsx and src/app/icon.svg.
const STONES =
  "M11.00 47.00a21.00 8.80 0 1 0 42.00 0a21.00 8.80 0 1 0 -42.00 0ZM14.20 46.02a18.20 6.28 0 1 0 36.40 0a18.20 6.28 0 1 0 -36.40 0ZM15.60 31.20a15.20 7.00 0 1 0 30.40 0a15.20 7.00 0 1 0 -30.40 0ZM18.60 30.29a12.60 4.66 0 1 0 25.20 0a12.60 4.66 0 1 0 -25.20 0ZM23.20 18.40a10.00 5.40 0 1 0 20.00 0a10.00 5.40 0 1 0 -20.00 0ZM25.90 17.59a7.70 3.33 0 1 0 15.40 0a7.70 3.33 0 1 0 -15.40 0Z";
const mark = (color, size) =>
  `<svg viewBox="10.5 12.5 43 43.8" width="${size}" height="${size}" fill="${color}"><path fill-rule="evenodd" d="${STONES}"/></svg>`;

// Harbor palette (globals.css): accent and canvas, light and dark.
const ACCENT = "#2b5f8e";
const LIGHT = { ground: "#fbfcfd", ink: "#1b2a38", mark: "#2b5f8e" };
const DARK = { ground: "#10171f", ink: "#e8edf2", mark: "#7fb0dc" };

const font = readFileSync("src/app/fonts/NunitoSans-latin.woff2").toString("base64");
const page0 = (body, w, h) => `<!doctype html><html><head><style>
  @font-face { font-family: "Nunito Sans"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 200 1000; }
  html, body { margin: 0; width: ${w}px; height: ${h}px; overflow: hidden; }
  body { display: grid; place-items: center; font-family: "Nunito Sans", sans-serif; }
</style></head><body>${body}</body></html>`;

const browser = await chromium.launch();
const shot = async (file, w, h, body, scale = 1) => {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  await page.setContent(page0(body, w, h));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/${file}`, omitBackground: true });
  await page.close();
};

// "any" icons: the rounded square from icon.svg, stones at the same size as apple-icon.png.
for (const size of [192, 512]) {
  await shot(`icon-${size}.png`, size, size,
    `<div style="width:${size}px;height:${size}px;border-radius:${size * 0.22}px;background:${ACCENT};display:grid;place-items:center">${mark("#fff", size * 0.56)}</div>`);
}
// Maskable: full bleed, stones inside the 80% safe circle.
await shot("maskable-512.png", 512, 512, `<div style="width:512px;height:512px;background:${ACCENT};display:grid;place-items:center">${mark("#fff", 250)}</div>`);
// Android's themed (monochrome) icon: the shape only.
await shot("monochrome-512.png", 512, 512, `<div style="display:grid;place-items:center">${mark("#000", 250)}</div>`);

// iPhone launch screens, portrait: CSS width x height at the device's pixel ratio.
const SPLASH = [
  [440, 956, 3], [402, 874, 3], [420, 912, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3],
  [390, 844, 3], [375, 812, 3], [414, 896, 3], [414, 896, 2], [375, 667, 2],
];
for (const [w, h, r] of SPLASH) {
  for (const [name, c] of [["light", LIGHT], ["dark", DARK]]) {
    await shot(`splash/${w}x${h}@${r}-${name}.png`, w, h,
      `<div style="background:${c.ground};width:${w}px;height:${h}px;display:grid;place-items:center">
        <div style="display:flex;align-items:baseline;gap:.3em;color:${c.ink};font-size:34px;font-weight:500;letter-spacing:.01em;line-height:1">
          <span style="display:block;height:1.25em;margin-bottom:-.1em">${mark(c.mark, 42)}</span>balance</div></div>`, r);
  }
}
await browser.close();
// The layout reads this list to write one launch-screen link per size.
writeFileSync("src/app/splash-screens.json", JSON.stringify(SPLASH) + "\n");
console.log(`Wrote icons and ${SPLASH.length * 2} launch screens to ${OUT}/`);
