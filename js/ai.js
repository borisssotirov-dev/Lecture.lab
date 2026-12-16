// AI layer: provider presets, prompt building, robust JSON parsing and validation.
// Calls go straight from the browser to the provider with the user's own key;
// there is no backend. `fetchImpl` is injectable so the request logic is testable.

import { chunkText, tokenize } from './text.js';

export const PROVIDERS = {
  gemini: {
    label: 'Google Gemini (free tier available)',
    kind: 'openai',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-3.8-flash',
    keyHelp: 'https://aistudio.google.com/apikey',
  },
  anthropic: {
    label: 'Anthropic Claude',
    kind: 'anthropic',
    url: 'https://api.anthropic.com/v1/messages',
    model: 'claude-haiku-5-5',
    keyHelp: 'https://console.anthropic.com/settings/keys',
  },
  openai: {
    label: 'OpenAI',
    kind: 'openai',
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4.1-mini',
    keyHelp: 'https://platform.openai.com/api-keys',
  },
  custom: {
    label: 'Other OpenAI-compatible server (Ollama, OpenRouter, Groq…)',
    kind: 'openai',
    url: 'http://localhost:11434/v1/chat/completions',
    model: 'llama3.2',
    keyHelp: '',
  },
};

export const LANGUAGES = {
  auto: 'the same language as the lecture',
  en: 'English',
  de: 'German',
  bg: 'Bulgarian',
};

export class AIError extends Error {
  constructor(message, { status, hint } = {}) {
    super(message);
    this.name = 'AIError';
    this.status = status;
    this.hint = hint;
  }
}

const SYSTEM = `You are a precise university study assistant. You only use facts from the lecture material you are given.
If the material is unclear or incomplete, say so instead of inventing details. Keep formulas exact.`;

function langLine(lang) {
  return `Write everything in ${LANGUAGES[lang] || LANGUAGES.auto}.`;
}

export function buildPrompt(kind, material, opts = {}) {
  const lang = langLine(opts.language);
  const title = opts.title ? `Lecture title: ${opts.title}\n` : '';
  const body = `${title}<lecture>\n${material}\n</lecture>`;
  switch (kind) {
    case 'summary':
      return `${body}

Write study notes for this lecture in Markdown. ${lang}
Structure:
## Overview (2-3 sentences: what the lecture is about and why it matters)
## Key concepts (each concept in **bold** followed by a short, exact explanation)
## Formulas and definitions (only if the lecture has any; keep notation exact)
## Likely exam questions (3-5 questions a professor could ask about this material)
Be concise. Do not add facts that are not in the lecture.`;
    case 'summary-merge':
      return `Below are partial study notes for consecutive parts of one lecture.
Merge them into one set of study notes with the same Markdown structure
(## Overview, ## Key concepts, ## Formulas and definitions, ## Likely exam questions).
Remove duplicates and keep it concise. ${lang}

${material}`;
    case 'cards':
      return `${body}

Create ${opts.count || 12} flashcards that test understanding of the most important ideas. ${lang}
Rules: one idea per card; the front is a clear question; the back is a short exact answer (max 2 sentences);
prefer "why" and "how" questions over trivia; no duplicate cards.
Reply with JSON only, no other text, in this shape:
{"cards":[{"front":"question","back":"answer"}]}`;
    case 'quiz':
      return `${body}

Write ${opts.count || 8} multiple-choice exam questions about this lecture. ${lang}
Rules: exactly 4 options each; exactly one correct option; wrong options must be plausible;
mix definition, application and comparison questions; add a one-sentence explanation of the right answer.
Reply with JSON only, no other text, in this shape:
{"questions":[{"question":"...","options":["...","...","...","..."],"answer":0,"explanation":"..."}]}
"answer" is the zero-based index of the correct option.`;
    case 'ask':
      return `${body}

Question from the student: ${opts.question}

Answer using the lecture. ${lang} If the lecture does not cover it, say that first, then give a short general answer and mark it as not from the lecture. Use Markdown, keep it short.`;
    default:
      throw new Error(`Unknown prompt kind: ${kind}`);
  }
}

/** Pull the first JSON object or array out of a model reply (handles code fences and chatter). */
export function extractJson(reply) {
  const text = String(reply || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced && fenced[1], text];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      /* fall through */
    }
    const start = c.search(/[[{]/);
    if (start === -1) continue;
    const open = c[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < c.length; i++) {
      const ch = c[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        try {
          return JSON.parse(c.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  throw new AIError('The AI reply was not valid JSON.', { hint: 'Try again; smaller models sometimes break the format.' });
}

const str = (x) => (typeof x === 'string' ? x.trim() : '');

export function validateCards(data) {
  const list = Array.isArray(data) ? data : data && data.cards;
  if (!Array.isArray(list)) throw new AIError('The AI reply had no "cards" list.');
  const seen = new Set();
  return list
    .map((c) => ({ front: str(c && (c.front || c.question || c.q)), back: str(c && (c.back || c.answer || c.a)) }))
    .filter((c) => c.front && c.back && !seen.has(c.front.toLowerCase()) && seen.add(c.front.toLowerCase()));
}

export function validateQuiz(data) {
  const list = Array.isArray(data) ? data : data && data.questions;
  if (!Array.isArray(list)) throw new AIError('The AI reply had no "questions" list.');
  return list
    .map((q) => {
      if (!q || !Array.isArray(q.options)) return null;
      const options = q.options.map(str).filter(Boolean);
      let answer = q.answer;
      if (typeof answer === 'string') {
        const letter = answer.trim().match(/^[A-Da-d]$/);
        answer = letter ? letter[0].toUpperCase().charCodeAt(0) - 65 : options.indexOf(answer.trim());
      }
      if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) return null;
      if (options.length < 2 || !str(q.question)) return null;
      return { question: str(q.question), options, answer, explanation: str(q.explanation) };
    })
    .filter(Boolean);
}

/** Send one prompt to the configured provider and return the reply text. */
export async function complete(settings, prompt, { fetchImpl = globalThis.fetch, maxTokens = 4096, signal } = {}) {
  const preset = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  const url = settings.url || preset.url;
  const model = settings.model || preset.model;
  const key = (settings.apiKey || '').trim();
  if (!key && settings.provider !== 'custom') {
    throw new AIError('No API key set.', { hint: 'Add your key in Settings. It stays on this device.' });
  }

  let req;
  if (preset.kind === 'anthropic') {
    req = {
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: { model, max_tokens: maxTokens, system: SYSTEM, messages: [{ role: 'user', content: prompt }] },
    };
  } else {
    const headers = { 'content-type': 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    req = {
      headers,
      body: {
        model,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: prompt },
        ],
      },
    };
  }

  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new AIError('Could not reach the AI provider.', { hint: 'Check your internet connection or the server address in Settings.' });
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const msg = (data && (data.error?.message || data.message || (Array.isArray(data) && data[0]?.error?.message))) || res.statusText;
    const hints = {
      400: 'Check the model name in Settings.',
      401: 'Your API key was rejected. Check it in Settings.',
      403: 'Your API key does not have access to this model.',
      404: 'Model or address not found. Check the model name and server address.',
      429: 'Rate limit reached. Wait a minute and try again.',
    };
    throw new AIError(`AI request failed (${res.status}): ${msg}`, { status: res.status, hint: hints[res.status] || '' });
  }

  const text =
    preset.kind === 'anthropic'
      ? (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('')
      : data.choices?.[0]?.message?.content ?? '';
  if (!text) throw new AIError('The AI returned an empty reply.', { hint: 'Try again or choose another model.' });
  return text;
}

/** Spread `total` items over `parts` chunks as evenly as possible. */
export function distribute(total, parts) {
  const base = Math.floor(total / parts);
  return Array.from({ length: parts }, (_, i) => base + (i < total % parts ? 1 : 0));
}

function chunksFor(text, settings) {
  const limit = Math.max(4000, Number(settings.chunkChars) || 24000);
  return chunkText(text, limit).slice(0, 6);
}

export async function generateSummary(lecture, settings, opts = {}) {
  const chunks = chunksFor(lecture.text, settings);
  const po = { language: settings.language, title: lecture.title };
  if (chunks.length === 1) return complete(settings, buildPrompt('summary', chunks[0], po), opts);
  const parts = [];
  for (let i = 0; i < chunks.length; i++) {
    opts.onProgress?.(`Reading part ${i + 1} of ${chunks.length}`);
    parts.push(`### Part ${i + 1}\n${await complete(settings, buildPrompt('summary', chunks[i], po), opts)}`);
  }
  opts.onProgress?.('Combining notes');
  return complete(settings, buildPrompt('summary-merge', parts.join('\n\n'), po), opts);
}

async function generateList(kind, validate, lecture, settings, count, opts) {
  const chunks = chunksFor(lecture.text, settings);
  const counts = distribute(count, chunks.length);
  const out = [];
  for (let i = 0; i < chunks.length; i++) {
    if (!counts[i]) continue;
    if (chunks.length > 1) opts.onProgress?.(`Part ${i + 1} of ${chunks.length}`);
    const prompt = buildPrompt(kind, chunks[i], { language: settings.language, title: lecture.title, count: counts[i] });
    let items;
    try {
      items = validate(extractJson(await complete(settings, prompt, opts)));
    } catch (e) {
      if (!(e instanceof AIError) || e.status) throw e;
      // One retry for malformed JSON.
      items = validate(extractJson(await complete(settings, prompt + '\nReturn valid JSON only.', opts)));
    }
    out.push(...items);
  }
  if (!out.length) throw new AIError('The AI did not produce any usable items.', { hint: 'Try again or use a larger model.' });
  return out;
}

export const generateCards = (lecture, settings, count = 12, opts = {}) =>
  generateList('cards', validateCards, lecture, settings, count, opts);

export const generateQuiz = (lecture, settings, count = 8, opts = {}) =>
  generateList('quiz', validateQuiz, lecture, settings, count, opts);

/** Pick the chunk that shares the most words with the question (simple lexical retrieval). */
export function bestChunk(chunks, question) {
  const q = new Set(tokenize(question));
  let best = 0;
  let bestScore = -1;
  chunks.forEach((c, i) => {
    const score = tokenize(c).reduce((n, w) => n + (q.has(w) ? 1 : 0), 0);
    if (score > bestScore) [best, bestScore] = [i, score];
  });
  return chunks[best];
}

export function askLecture(lecture, settings, question, opts = {}) {
  const material = bestChunk(chunksFor(lecture.text, settings), question);
  return complete(settings, buildPrompt('ask', material, { language: settings.language, title: lecture.title, question }), opts);
}
