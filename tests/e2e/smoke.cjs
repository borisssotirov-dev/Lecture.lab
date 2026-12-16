// End-to-end smoke test in a real browser (Chromium via Playwright), on a phone-sized screen.
// It serves the app locally, uploads a sample PDF, and walks through notes, cards, review, quiz,
// questions, persistence and offline mode. AI replies are mocked, so no API key is needed.
//
//   npm install && npx playwright install chromium
//   npm run test:e2e

const { chromium, devices } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '../..');
const PDF = path.join(ROOT, 'tests/fixtures/sample-lecture.pdf');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(ROOT, url.endsWith('/') ? `${url}index.html` : url);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

/** Fake Gemini replies, chosen by what the prompt asks for. */
function mockReply(prompt) {
  if (/single word/.test(prompt)) return 'ready';
  if (/flashcards/.test(prompt)) {
    return '```json\n{"cards":[{"front":"Why does a recursive function need a base case?","back":"Without it the calls never stop."},{"front":"What does a stack frame hold?","back":"Local variables and the return address."}]}\n```';
  }
  if (/multiple-choice/.test(prompt)) {
    return JSON.stringify({
      questions: [
        { question: 'What stops a recursion?', options: ['The base case', 'The call stack', 'Memoization', 'A loop'], answer: 0, explanation: 'The base case returns directly.' },
        { question: 'Default recursion limit in Python?', options: ['100', 'About 1000', '10 000', 'Unlimited'], answer: 'B', explanation: 'About 1000 frames.' },
      ],
    });
  }
  if (/Question from the student/.test(prompt)) return 'Each **frame** holds local variables and the return address.';
  return '## Overview\nRecursion and the call stack.\n\n## Key concepts\n- **Recursion**: a function calls itself.\n- **Base case**: stops the recursion.';
}

(async () => {
  const server = await serve();
  const BASE = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await ctx.route('**/generativelanguage.googleapis.com/**', (r) => {
    const prompt = JSON.parse(r.request().postData()).messages[1].content;
    r.fulfill({ json: { choices: [{ message: { content: mockReply(prompt) } }] } });
  });
  const step = (name) => console.log(`- ${name}`);

  step('empty library');
  await page.goto(BASE);
  await page.waitForSelector('.today');

  step('settings: save key and test the connection');
  await page.goto(`${BASE}#/settings`);
  await page.fill('input[name=apiKey]', 'test-key');
  await page.locator('input[name=apiKey]').dispatchEvent('change');
  await page.click('#test');
  await page.waitForSelector('.toast-ok >> text=/Connected/');

  step('upload a PDF');
  await page.goto(`${BASE}#/add`);
  await page.fill('input[name=course]', 'Programming 1');
  await page.setInputFiles('#file', PDF);
  await page.waitForURL(/#\/l\//);
  assert.equal((await page.textContent('#title')).trim(), 'Lecture 5: Recursion');
  assert.match(await page.textContent('.lecture-sub'), /4 pages/);

  step('write notes');
  await page.click('#gen');
  await page.waitForSelector('#summary h3');

  step('make cards offline and with AI');
  await page.click('.tabs a:has-text("Cards")');
  await page.click('#offline-cards');
  await page.waitForSelector('.card-list li');
  const offline = await page.locator('.card-list li').count();
  assert.ok(offline >= 5, `expected offline cards, got ${offline}`);
  await page.click('#ai-cards');
  await page.waitForFunction((n) => document.querySelectorAll('.card-list li').length === n + 2, offline);

  step('review every due card');
  await page.goto(`${BASE}#/review`);
  await page.waitForSelector('.index-card');
  const next = () => page.waitForSelector('.done, #grades[hidden]', { state: 'attached' });
  let reviewed = 0;
  while ((await page.locator('.index-card').count()) && reviewed < 50) {
    await page.keyboard.press('Space');
    await page.waitForSelector('#grades:not([hidden])');
    await page.keyboard.press(reviewed === 0 ? '1' : '3'); // first card "Again", then "Good"
    await next();
    reviewed++;
  }
  assert.equal(reviewed, offline + 2 + 1, 'every card once, plus the "Again" card a second time');
  await page.waitForSelector('.done');

  step('take a quiz and turn mistakes into cards');
  await page.goto(BASE);
  await page.click('.lecture-row');
  await page.click('.tabs a:has-text("Quiz")');
  await page.click('#new-quiz');
  await page.waitForURL(/#\/quiz\//);
  await page.locator('.option').nth(0).click();
  await page.click('#next');
  await page.locator('.option').nth(0).click(); // wrong: the answer is B
  await page.click('#next');
  assert.equal((await page.textContent('.done h1')).trim(), '1 of 2 correct');
  await page.click('#to-cards');
  await page.waitForSelector('#to-cards:has-text("Added")');

  step('ask a question');
  await page.goto(BASE);
  await page.click('.lecture-row');
  await page.click('.tabs a:has-text("Ask")');
  await page.fill('textarea[name=q]', 'What is in a stack frame?');
  await page.click('#ask [type=submit]');
  await page.waitForSelector('.answer strong');

  step('data survives a reload');
  await page.goto(BASE);
  await page.reload();
  assert.match(await page.textContent('.lecture-row'), /Programming 1, \d+ cards, 1 due/);

  step('works offline');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('.lecture-row');

  await browser.close();
  server.close();
  assert.deepEqual(errors, [], 'no errors in the browser console');
  console.log('All end-to-end checks passed.');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
