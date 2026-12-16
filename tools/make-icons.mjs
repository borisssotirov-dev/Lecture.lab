// Renders icons/icon.svg to the PNG sizes the web manifest needs.
// Usage: node tools/make-icons.mjs   (requires Playwright)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const svg = await readFile(`${root}icons/icon.svg`, 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage();

async function render(size, file, { maskable = false } = {}) {
  await page.setViewportSize({ width: size, height: size });
  // Maskable icons need the artwork inside the central 80% safe zone and a full-bleed background.
  const inner = maskable ? `<div style="width:100%;height:100%;background:#E9EDF3;display:grid;place-items:center"><div style="width:78%;height:78%">${svg}</div></div>` : svg;
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{width:100%;height:100%;display:block}</style>${inner}`);
  await page.screenshot({ path: `${root}icons/${file}`, omitBackground: !maskable });
}

await render(192, 'icon-192.png');
await render(512, 'icon-512.png');
await render(512, 'icon-maskable-512.png', { maskable: true });
await browser.close();
console.log('Icons written to icons/');
