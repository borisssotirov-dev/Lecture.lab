// Text utilities: cleaning extracted lecture text, keyword scoring, chunking,
// offline card generation and a tiny safe Markdown renderer.
// Pure functions only, so everything here is unit-tested in Node.

const STOPWORDS = new Set(
  (
    // English
    'a an the and or but if then else of to in on at by for with from as is are was were be been being ' +
    'this that these those it its we you they he she i me my our your their them his her not no yes ' +
    'can could should would will shall may might must do does did done have has had having so such than ' +
    'too very also just only into over under about after before between each other some any all more most ' +
    'which who whom whose what when where why how there here one two three e.g i.e etc via per using use used ' +
    'example examples slide slides lecture page chapter figure fig see note let thus hence therefore ' +
    // German
    'der die das den dem des ein eine einer eines einem einen und oder aber wenn dann sonst von zu im in an ' +
    'auf bei für mit aus als ist sind war waren sein wird werden wurde wurden dies diese dieser dieses es wir ' +
    'sie er ich du nicht kein keine ja kann können soll sollte muss müssen hat haben hatte auch nur über unter ' +
    'nach vor zwischen jede jeder jedes alle mehr welche welcher was wann wo warum wie hier dort zum zur beispiel ' +
    'folie vorlesung seite kapitel abbildung bzw usw z.b d.h'
  ).split(/\s+/)
);

// Slide headings that look like "Term: ..." lines but are not terms worth a flashcard.
const NOT_TERMS = new Set(
  'today|agenda|outline|overview|contents|content|summary|recap|note|notes|example|examples|exercise|task|goal|goals|learning goals|objectives|reading|literature|source|sources|lecture|slide|question|questions|answer|solution|hint|remember|heute|inhalt|gliederung|zusammenfassung|beispiel|aufgabe|übung|ziel|ziele|lernziele|literatur|quelle|hinweis|frage|lösung'.split('|')
);

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Clean text extracted from PDFs: fix hyphenation, ligatures, page noise and spacing. */
export function normalizeText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ﬀ-ﬆ]/g, (c) => ({ 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' })[c])
    .replace(/[ \t]+/g, ' ')
    .replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2') // join words hyphenated across lines
    .replace(/^\s*(page\s*)?\d+\s*(\/\s*\d+)?\s*$/gim, '') // bare page numbers
    .replace(/[ ]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const BULLET = /^[\s•\-*–▪●◦‣·]+/u;

/**
 * Split into sentences. Slide text has bullets and headings on their own lines, so a line break
 * before a bullet or a capital letter is a boundary; other line breaks are PDF wrapping and are joined.
 */
export function splitSentences(text) {
  return String(text)
    .split(/\n(?=\s*[•\-*–▪●◦‣]|\s*\p{Lu})|\n\s*\n/u)
    .flatMap((block) => block.replace(/\s*\n\s*/g, ' ').split(/(?<=[.!?])\s+(?=[\p{Lu}\d"(])/u))
    .map((s) => s.replace(BULLET, '').trim())
    .filter((s) => s.length > 0);
}

export function tokenize(text) {
  return (String(text).toLowerCase().match(/[\p{L}][\p{L}\p{N}\-']*/gu) || []).filter(
    (w) => w.length > 2 && !STOPWORDS.has(w)
  );
}

/** Top keywords by frequency, with a bonus for multi-word technical terms. */
export function keywords(text, k = 12) {
  const counts = new Map();
  for (const w of tokenize(text)) counts.set(w, (counts.get(w) || 0) + 1);
  return [...counts.entries()]
    .filter(([w, c]) => c > 1 || w.length > 7)
    .sort((a, b) => b[1] * Math.log(b[0].length + 1) - a[1] * Math.log(a[0].length + 1) || a[0].localeCompare(b[0]))
    .slice(0, k)
    .map(([w]) => w);
}

/** Split long text into chunks under maxChars, preferring paragraph then sentence boundaries. */
export function chunkText(text, maxChars = 12000) {
  const paras = String(text).split(/\n\s*\n/);
  const chunks = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) chunks.push(cur.trim());
    cur = '';
  };
  for (const p of paras) {
    const pieces = p.length > maxChars ? splitSentences(p) : [p];
    for (let piece of pieces) {
      while (piece.length > maxChars) {
        push();
        chunks.push(piece.slice(0, maxChars));
        piece = piece.slice(maxChars);
      }
      if (cur.length + piece.length + 2 > maxChars) push();
      cur += (cur ? '\n\n' : '') + piece;
    }
  }
  push();
  return chunks;
}

/**
 * Offline cards from explicit definitions in the text:
 *   "Term: definition", "Term - definition", "X is a/an/the ...", "X ist ein ...".
 */
export function definitionCards(text, max = 30) {
  const cards = [];
  const seen = new Set();
  const add = (front, back) => {
    front = capitalize(front.replace(/^[\s•\-*–▪●◦‣\d.)]+/u, '').trim());
    back = capitalize(back.trim().replace(/\s+/g, ' '));
    const key = front.toLowerCase();
    if (front.length < 2 || front.length > 60 || back.length < 12 || back.length > 300 || seen.has(key)) return;
    if (/^(http|www\.)/i.test(front) || !/\p{L}/u.test(front)) return;
    if (NOT_TERMS.has(key)) return;
    seen.add(key);
    cards.push({ front, back, kind: 'definition' });
  };

  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*(?:[•\-*–▪●◦‣]\s*)?([^:–—]{2,60}?)\s*(?::|\s[–—-]\s)\s*(.{12,})$/u);
    if (m && m[1].split(/\s+/).length <= 6) add(m[1], m[2]);
  }
  for (const s of splitSentences(text)) {
    const m = s.match(/^((?:an?|the|der|die|das|ein|eine)?\s*[\p{L}\p{N}\- ]{2,40}?)\s+(is|are|refers to|means|ist|sind|bezeichnet)\s+((?:an?|the|ein|eine|einen|der|die|das)\s.{8,})$/iu);
    if (m && m[1].split(/\s+/).length <= 5) {
      const term = m[1].replace(/^(an?|the|der|die|das|ein|eine)\s+/i, '');
      add(term, `${m[3].replace(/[.]$/, '')}.`);
    }
    if (cards.length >= max) break;
  }
  return cards.slice(0, max);
}

/** Offline fill-in-the-blank cards: blank out a keyword in information-dense sentences. */
export function clozeCards(text, n = 15) {
  const kws = keywords(text, 40);
  const kwRank = new Map(kws.map((w, i) => [w, kws.length - i]));
  const scored = [];
  for (const s of splitSentences(text)) {
    if (s.length < 40 || s.length > 260) continue;
    if (/^[^:–—]{2,60}(?::|\s[–—-]\s)/u.test(s)) continue; // already covered by definitionCards
    if (/^(?:an?|the|der|die|das|ein|eine)?\s*[\p{L}\p{N}\- ]{2,40}?\s+(?:is|are|ist|sind)\s+(?:an?|the|ein|eine|einen)\s/iu.test(s)) continue;
    const toks = tokenize(s);
    let best = null;
    let score = 0;
    for (const t of toks) {
      const r = kwRank.get(t) || 0;
      score += r;
      if (r && (!best || r > kwRank.get(best))) best = t;
    }
    if (best) scored.push({ s, best, score: score / Math.sqrt(toks.length + 1) });
  }
  scored.sort((a, b) => b.score - a.score);
  const used = new Set();
  const out = [];
  for (const { s, best } of scored) {
    if (used.has(best)) continue;
    const re = new RegExp(`(^|[^\\p{L}])(${escapeRegExp(best)})(?=[^\\p{L}]|$)`, 'iu');
    const m = s.match(re);
    if (!m) continue;
    used.add(best);
    out.push({ front: s.replace(re, '$1_____'), back: m[2], kind: 'cloze' });
    if (out.length >= n) break;
  }
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function wordCount(text) {
  return (String(text).match(/\S+/g) || []).length;
}

/** Estimated reading time in minutes at ~200 words per minute (technical text). */
export function readingMinutes(text) {
  return Math.max(1, Math.round(wordCount(text) / 200));
}

/**
 * Minimal Markdown to HTML. Escapes everything first, so model output can never inject markup.
 * Supports headings, bullet and numbered lists, bold, italic, inline code, code blocks and paragraphs.
 */
export function renderMarkdown(md) {
  const lines = escapeHtml(String(md || '')).split('\n');
  const html = [];
  let list = null;
  let para = [];
  let code = null;

  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  const flushPara = () => {
    if (para.length) html.push(`<p>${inline(para.join(' '))}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) html.push(`</${list}>`);
    list = null;
  };

  for (const line of lines) {
    if (code !== null) {
      if (/^```/.test(line)) {
        html.push(`<pre><code>${code.join('\n')}</code></pre>`);
        code = null;
      } else code.push(line);
      continue;
    }
    if (/^```/.test(line)) {
      flushPara();
      closeList();
      code = [];
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) {
      flushPara();
      closeList();
      const level = Math.min(4, h[1].length + 1); // # -> h2, page owns h1
      html.push(`<h${level}>${inline(h[2])}</h${level}>`);
    } else if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (list !== tag) {
        closeList();
        html.push(`<${tag}>`);
        list = tag;
      }
      html.push(`<li>${inline((ul || ol)[1])}</li>`);
    } else if (!line.trim()) {
      flushPara();
      closeList();
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  if (code !== null) html.push(`<pre><code>${code.join('\n')}</code></pre>`);
  flushPara();
  closeList();
  return html.join('\n');
}
