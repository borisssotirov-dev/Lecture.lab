import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, splitSentences, tokenize, keywords, chunkText, definitionCards, clozeCards, renderMarkdown, escapeHtml, wordCount } from '../js/text.js';

const LECTURE = `Introduction to Machine Learning

Supervised learning: learning a function from labelled input-output pairs.
Unsupervised learning: finding structure in data without any labels.
Overfitting - when a model memorises the training data and fails on new data.

A neural network is a model made of layers of connected neurons that transform inputs.
Gradient descent updates the weights of a neural network in the direction that reduces the loss.
The learning rate controls how large each gradient descent step is.
Regularization reduces overfitting by penalising large weights in the neural network.
Cross-validation estimates how well a model generalises by training on several splits of the data.`;

test('normalizeText fixes hyphenation, ligatures and page numbers', () => {
  const raw = 'The algo-\nrithm uses ﬁve layers.\n\n\n\n12\nNext   slide';
  assert.equal(normalizeText(raw), 'The algorithm uses five layers.\n\nNext slide');
});

test('splitSentences keeps abbreviations-free sentences apart', () => {
  assert.deepEqual(splitSentences('One idea. Two ideas! Three? yes'), ['One idea.', 'Two ideas!', 'Three? yes']);
});

test('tokenize drops English and German stopwords', () => {
  assert.deepEqual(tokenize('The network is der Algorithmus und the loss'), ['network', 'algorithmus', 'loss']);
});

test('keywords finds the main topics', () => {
  const k = keywords(LECTURE, 6);
  assert.ok(k.includes('neural'), k.join());
  assert.ok(k.includes('network'), k.join());
});

test('chunkText respects the size limit and loses no text', () => {
  const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ${'word '.repeat(30)}`).join('\n\n');
  const chunks = chunkText(text, 1000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 1000, `chunk of ${c.length}`);
  assert.equal(wordCount(chunks.join(' ')), wordCount(text));
  assert.deepEqual(chunkText('short', 1000), ['short']);
});

test('chunkText splits a single huge paragraph', () => {
  const chunks = chunkText('x'.repeat(2500), 1000);
  assert.deepEqual(chunks.map((c) => c.length), [1000, 1000, 500]);
});

test('definitionCards picks up "Term: definition" lines and "X is a" sentences', () => {
  const cards = definitionCards(LECTURE);
  const fronts = cards.map((c) => c.front);
  assert.ok(fronts.includes('Supervised learning'), fronts.join(' | '));
  assert.ok(fronts.includes('Overfitting'), fronts.join(' | '));
  assert.ok(fronts.includes('Neural network'), fronts.join(' | '));
  const nn = cards.find((c) => c.front === 'Neural network');
  assert.match(nn.back, /^A model made of layers/);
  assert.equal(new Set(fronts.map((f) => f.toLowerCase())).size, fronts.length, 'no duplicates');
});

test('definitionCards ignores URLs and number-only fronts', () => {
  assert.deepEqual(definitionCards('https: //example.com is the course page for everything\n2024: the year that everything changed a lot'), []);
});

test('clozeCards blanks a keyword that is the answer', () => {
  const cards = clozeCards(LECTURE, 5);
  assert.ok(cards.length >= 2);
  for (const c of cards) {
    assert.match(c.front, /_____/);
    assert.ok(c.back.length > 2);
  }
  assert.equal(new Set(cards.map((c) => c.back.toLowerCase())).size, cards.length, 'each keyword used once');
});

test('renderMarkdown renders structure and escapes HTML', () => {
  const html = renderMarkdown('## Key concepts\n- **Loss**: error\n- `x<y`\n\n1. one\n2. two\n\nPlain *text* <script>alert(1)</script>');
  assert.match(html, /<h3>Key concepts<\/h3>/);
  assert.match(html, /<ul>\n<li><strong>Loss<\/strong>: error<\/li>\n<li><code>x&lt;y<\/code><\/li>\n<\/ul>/);
  assert.match(html, /<ol>\n<li>one<\/li>\n<li>two<\/li>\n<\/ol>/);
  assert.match(html, /<em>text<\/em>/);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
});

test('renderMarkdown handles code blocks', () => {
  assert.equal(renderMarkdown('```py\nprint("<hi>")\n```'), '<pre><code>print(&quot;&lt;hi&gt;&quot;)</code></pre>');
});

test('escapeHtml escapes quotes and ampersands', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('pickTitle prefers the first slide line over coded file names', async () => {
  const { pickTitle } = await import('../js/files.js');
  assert.equal(pickTitle('VL_03_final', 'Lecture 3: Sorting\nMore text'), 'Lecture 3: Sorting');
  assert.equal(pickTitle('Week 3 Sorting', 'Lecture 3: Sorting'), 'Week 3 Sorting');
  assert.equal(pickTitle('lecture5', 'This is a full sentence.\nx'), 'lecture5');
  assert.equal(pickTitle('notes', '12\n'), 'notes');
});

test('definitionCards skips slide headings like "Today:"', () => {
  assert.deepEqual(definitionCards('Today: recursion, base cases and the call stack').map((c) => c.front), []);
});
