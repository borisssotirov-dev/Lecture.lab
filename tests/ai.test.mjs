import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, validateCards, validateQuiz, buildPrompt, complete, distribute, bestChunk, generateCards, AIError } from '../js/ai.js';

test('extractJson reads plain, fenced and chatty replies', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('Sure!\n```json\n{"a":[1,2]}\n```\nHope it helps'), { a: [1, 2] });
  assert.deepEqual(extractJson('Here you go: {"t":"brace } in string","n":{"x":1}} thanks'), { t: 'brace } in string', n: { x: 1 } });
  assert.deepEqual(extractJson('[{"front":"q","back":"a"}]'), [{ front: 'q', back: 'a' }]);
  assert.throws(() => extractJson('no json here'), AIError);
});

test('validateCards accepts common key variants and drops bad or duplicate cards', () => {
  const cards = validateCards({
    cards: [
      { front: ' What is a tensor? ', back: 'A multi-dimensional array.' },
      { question: 'Define epoch', answer: 'One pass over the training data.' },
      { front: 'what is a tensor?', back: 'duplicate' },
      { front: '', back: 'empty front' },
      null,
    ],
  });
  assert.deepEqual(cards, [
    { front: 'What is a tensor?', back: 'A multi-dimensional array.' },
    { front: 'Define epoch', back: 'One pass over the training data.' },
  ]);
  assert.throws(() => validateCards({ nope: [] }), AIError);
});

test('validateQuiz normalises answers given as index, letter or text', () => {
  const qs = validateQuiz({
    questions: [
      { question: 'Q1', options: ['a', 'b', 'c', 'd'], answer: 2, explanation: 'because' },
      { question: 'Q2', options: ['a', 'b', 'c', 'd'], answer: 'B' },
      { question: 'Q3', options: ['red', 'green'], answer: 'green' },
      { question: 'Q4', options: ['a', 'b'], answer: 7 },
      { question: '', options: ['a', 'b'], answer: 0 },
      { question: 'Q6', options: 'not a list', answer: 0 },
    ],
  });
  assert.deepEqual(
    qs.map((q) => [q.question, q.answer]),
    [
      ['Q1', 2],
      ['Q2', 1],
      ['Q3', 1],
    ]
  );
  assert.equal(qs[0].explanation, 'because');
});

test('prompts include the material, count and language', () => {
  const p = buildPrompt('cards', 'LECTURE TEXT', { count: 7, language: 'de', title: 'Week 1' });
  assert.match(p, /LECTURE TEXT/);
  assert.match(p, /Create 7 flashcards/);
  assert.match(p, /Write everything in German/);
  assert.match(p, /Lecture title: Week 1/);
  assert.match(buildPrompt('quiz', 'x', {}), /same language as the lecture/);
  assert.throws(() => buildPrompt('poem', 'x'));
});

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const { status = 200, json } = handler(url, init);
    return { ok: status < 400, status, statusText: 'x', json: async () => json };
  };
  fn.calls = calls;
  return fn;
}

test('complete calls OpenAI-compatible providers (Gemini) correctly', async () => {
  const f = fakeFetch(() => ({ json: { choices: [{ message: { content: 'hello' } }] } }));
  const out = await complete({ provider: 'gemini', apiKey: 'k1' }, 'hi', { fetchImpl: f });
  assert.equal(out, 'hello');
  const { url, init, body } = f.calls[0];
  assert.match(url, /generativelanguage\.googleapis\.com/);
  assert.equal(init.headers.authorization, 'Bearer k1');
  assert.equal(body.model, 'gemini-3.8-flash');
  assert.equal(body.messages[1].content, 'hi');
});

test('complete calls Anthropic with the browser access header', async () => {
  const f = fakeFetch(() => ({ json: { content: [{ type: 'text', text: 'hi ' }, { type: 'text', text: 'there' }] } }));
  const out = await complete({ provider: 'anthropic', apiKey: 'k2', model: 'my-model' }, 'q', { fetchImpl: f });
  assert.equal(out, 'hi there');
  const { init, body } = f.calls[0];
  assert.equal(init.headers['x-api-key'], 'k2');
  assert.equal(init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(body.model, 'my-model');
  assert.ok(body.system);
});

test('complete explains errors in plain language', async () => {
  await assert.rejects(complete({ provider: 'openai', apiKey: '' }, 'q', { fetchImpl: fakeFetch(() => ({})) }), /No API key/);
  const f = fakeFetch(() => ({ status: 401, json: { error: { message: 'bad key' } } }));
  await assert.rejects(complete({ provider: 'openai', apiKey: 'x' }, 'q', { fetchImpl: f }), (e) => e.status === 401 && /rejected/.test(e.hint));
  const offline = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(complete({ provider: 'openai', apiKey: 'x' }, 'q', { fetchImpl: offline }), /Could not reach/);
});

test('a local server (custom provider) works without a key', async () => {
  const f = fakeFetch(() => ({ json: { choices: [{ message: { content: 'ok' } }] } }));
  await complete({ provider: 'custom', url: 'http://localhost:11434/v1/chat/completions' }, 'q', { fetchImpl: f });
  assert.equal(f.calls[0].init.headers.authorization, undefined);
});

test('generateCards retries once when the model breaks the JSON format', async () => {
  let n = 0;
  const f = fakeFetch(() => ({
    json: { choices: [{ message: { content: n++ === 0 ? 'oops, not json' : '{"cards":[{"front":"Q","back":"A"}]}' } }] },
  }));
  const cards = await generateCards({ title: 't', text: 'Some lecture text.' }, { provider: 'openai', apiKey: 'x' }, 3, { fetchImpl: f });
  assert.deepEqual(cards, [{ front: 'Q', back: 'A' }]);
  assert.equal(f.calls.length, 2);
});

test('distribute and bestChunk helpers', () => {
  assert.deepEqual(distribute(10, 3), [4, 3, 3]);
  assert.deepEqual(distribute(2, 4), [1, 1, 0, 0]);
  assert.equal(bestChunk(['sorting algorithms and arrays', 'neural network training loss'], 'How is the loss of a network computed?'), 'neural network training loss');
});
