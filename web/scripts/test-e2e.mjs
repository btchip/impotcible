// End-to-end test in a real browser (Chromium via Playwright): parse and
// verify 2D-Docs, prove, verify, share as an image and read it back, and
// reject tampered proofs. The checks themselves are in e2e-browser.js.
// Payloads come from the Python decoder:
//   node scripts/test-e2e.mjs ../samples/2024_1.png ../samples/Avis_2026.pdf
// BROWSER=webkit or BROWSER=firefox to test another engine (default chromium).
import { execFileSync } from 'node:child_process';
import { createServer } from 'vite';
import * as playwright from 'playwright';

const py = new URL('../../.venv/bin/python', import.meta.url).pathname;
const tools = new URL('../../tools', import.meta.url).pathname;
const files = process.argv.slice(2);
if (!files.length) {
  console.log('usage: node scripts/test-e2e.mjs <tax notice image or PDF>...');
  process.exit(2);
}
const samples = files.map((name) => ({
  name,
  hex: execFileSync(py, ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(tools)}); import twoddoc; print(twoddoc.decode_image(sys.argv[1])[0].hex())`, name])
    .toString()
    .trim(),
}));

const server = await createServer({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', server: { port: 0 } });
await server.listen();
const url = server.resolvedUrls.local[0];
const engine = process.env.BROWSER || 'chromium';
const browser = await playwright[engine].launch();
console.log(`${engine} ${browser.version()}`);
let code = 1;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('page error:', e.message));
  await page.goto(url);
  console.log('cross-origin isolated:', await page.evaluate(() => crossOriginIsolated), '| threads:', await page.evaluate(() => navigator.hardwareConcurrency));
  const { lines, failures } = await page.evaluate((s) => import('/scripts/e2e-browser.js').then((m) => m.run(s)), samples);
  console.log(lines.join('\n'));
  console.log(failures ? `${failures} FAILED` : 'all good');
  code = failures ? 1 : 0;
} finally {
  await browser.close();
  await server.close();
}
process.exit(code);
