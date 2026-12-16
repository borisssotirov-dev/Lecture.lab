// LectureLab UI: a small hash-routed single-page app written in plain JavaScript (no framework, no build step).

import * as db from './db.js';
import { readLectureFile, download } from './files.js';
import { PROVIDERS, LANGUAGES, AIError, generateSummary, generateCards, generateQuiz, askLecture, complete } from './ai.js';
import { escapeHtml as h, renderMarkdown, normalizeText, definitionCards, clozeCards, keywords, wordCount, readingMinutes } from './text.js';
import { newSrs, review, previewDelays, buildQueue, isNew, stage, dayKey, streak, GRADES } from './srs.js';

const view = document.getElementById('view');
let settings = db.loadSettings();
let cleanup = null; // per-view teardown (e.g. keyboard handlers)
let installPrompt = null;

// ---------- small helpers ----------

const $ = (sel, root = view) => root.querySelector(sel);
const $$ = (sel, root = view) => [...root.querySelectorAll(sel)];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function toast(message, kind = 'info') {
  const box = document.getElementById('toasts');
  if ([...box.children].some((t) => t.textContent === message && !t.classList.contains('out'))) return;
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), kind === 'error' ? 6000 : 3000);
  setTimeout(() => el.remove(), kind === 'error' ? 6500 : 3500);
}

function errorMessage(e) {
  if (e instanceof AIError) return e.hint ? `${e.message} ${e.hint}` : e.message;
  return e && e.message ? e.message : String(e);
}

/** Run an async job while a button shows progress; re-enables it afterwards. */
async function busy(button, label, job) {
  const original = button.innerHTML;
  button.disabled = true;
  button.classList.add('is-busy');
  const set = (text) => (button.innerHTML = `<span class="spinner" aria-hidden="true"></span>${h(text)}`);
  set(label);
  try {
    return await job(set);
  } catch (e) {
    if (e && e.name !== 'AbortError') toast(errorMessage(e), 'error');
    return undefined;
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.classList.remove('is-busy');
      button.innerHTML = original;
    }
  }
}

function hasAI() {
  return Boolean(settings.apiKey) || settings.provider === 'custom';
}

function relTime(t) {
  const d = Math.round((Date.now() - t) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  return new Date(t).toLocaleDateString();
}

// Review log: {dayKey: count}, and the number of new cards started today.
function getLog() {
  try {
    return JSON.parse(localStorage.getItem('lecturelab.log') || '{}');
  } catch {
    return {};
  }
}
function logReview(wasNew) {
  const log = getLog();
  const k = dayKey();
  log[k] = (log[k] || 0) + 1;
  localStorage.setItem('lecturelab.log', JSON.stringify(log));
  if (wasNew) {
    const n = newToday() + 1;
    localStorage.setItem('lecturelab.new', JSON.stringify({ day: k, n }));
  }
}
function newToday() {
  try {
    const v = JSON.parse(localStorage.getItem('lecturelab.new') || '{}');
    return v.day === dayKey() ? v.n : 0;
  } catch {
    return 0;
  }
}
const newAllowed = () => Math.max(0, Number(settings.dailyNew) - newToday());

async function updateBadge() {
  const cards = await db.all('cards');
  const n = buildQueue(cards, Date.now(), newAllowed()).length;
  const badge = document.getElementById('due-badge');
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n === 0;
}

function makeCard(lectureId, front, back, kind = 'ai', i = 0) {
  const now = Date.now();
  return { id: db.uid(), lectureId, front, back, kind, createdAt: now + i, srs: newSrs(now) };
}

// ---------- router ----------

const routes = [
  [/^#?\/?$/, homeView],
  [/^#\/add$/, addView],
  [/^#\/l\/([^/]+)(?:\/(notes|cards|quiz|ask|text))?$/, lectureView],
  [/^#\/review(?:\/([^/]+))?$/, reviewView],
  [/^#\/quiz\/([^/]+)$/, quizView],
  [/^#\/settings$/, settingsView],
];

async function route() {
  if (cleanup) cleanup();
  cleanup = null;
  const hash = location.hash || '#/';
  const match = routes.map(([re, fn]) => [hash.match(re), fn]).find(([m]) => m);
  const [m, fn] = match || [[], notFoundView];
  $$('.tabbar a', document).forEach((a) => {
    const target = a.getAttribute('href');
    const active = target === '#/' ? /^#?\/?$|^#\/(l|add|quiz)/.test(hash) : hash.startsWith(target);
    a.toggleAttribute('aria-current', active);
    if (active) a.setAttribute('aria-current', 'page');
  });
  try {
    await fn(...m.slice(1));
  } catch (e) {
    console.error(e);
    view.innerHTML = `<section class="empty"><h1>Something went wrong</h1><p>${h(errorMessage(e))}</p><a class="btn" href="#/">Back to library</a></section>`;
  }
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  updateBadge();
}

function notFoundView() {
  view.innerHTML = `<section class="empty"><h1>Page not found</h1><a class="btn" href="#/">Back to library</a></section>`;
}

// ---------- library ----------

async function homeView() {
  const [lectures, cards] = await Promise.all([db.all('lectures'), db.all('cards')]);
  const now = Date.now();
  const queue = buildQueue(cards, now, newAllowed());
  const log = getLog();
  const today = log[dayKey()] || 0;
  const days = streak(log);
  const courses = [...new Set(lectures.map((l) => l.course).filter(Boolean))].sort();
  let filter = sessionStorage.getItem('lecturelab.course') || '';
  if (filter && !courses.includes(filter)) filter = '';

  const byLecture = new Map();
  for (const c of cards) {
    const s = byLecture.get(c.lectureId) || { total: 0, due: 0, mastered: 0 };
    s.total++;
    if (c.srs.due <= now) s.due++;
    if (stage(c.srs) === 'mastered') s.mastered++;
    byLecture.set(c.lectureId, s);
  }
  const shown = lectures
    .filter((l) => !filter || l.course === filter)
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));

  const reviewCount = queue.filter((c) => !isNew(c.srs)).length;
  const newCount = queue.length - reviewCount;

  view.innerHTML = `
    <section class="today">
      <h1 class="today-title">${queue.length ? `${plural(queue.length, 'card')} to review` : cards.length ? 'All caught up' : 'Your lectures, ready to study'}</h1>
      <p class="today-meta">${
        queue.length
          ? `${[reviewCount && plural(reviewCount, 'review'), newCount && plural(newCount, 'new card')].filter(Boolean).join(' and ')}.`
          : cards.length
            ? 'Nothing is due right now. Come back later, or add another lecture.'
            : 'Upload lecture slides, then turn them into notes, flashcards and quizzes.'
      }${today ? ` You reviewed ${today} today.` : ''}${days > 1 ? ` ${days}-day streak.` : ''}</p>
      <div class="actions">
        ${queue.length ? `<a class="btn btn-primary" href="#/review">Start review</a>` : ''}
        <a class="btn ${queue.length ? '' : 'btn-primary'}" href="#/add">Add lecture</a>
      </div>
    </section>

    ${
      courses.length > 1
        ? `<div class="chips" role="group" aria-label="Filter by course">
            <button class="chip" data-course="" aria-pressed="${!filter}">All</button>
            ${courses.map((c) => `<button class="chip" data-course="${h(c)}" aria-pressed="${filter === c}">${h(c)}</button>`).join('')}
          </div>`
        : ''
    }

    ${
      shown.length
        ? `<ul class="lecture-list">${shown
            .map((l) => {
              const s = byLecture.get(l.id) || { total: 0, due: 0, mastered: 0 };
              const pct = s.total ? Math.round((s.mastered / s.total) * 100) : 0;
              return `<li><a class="lecture-row" href="#/l/${l.id}">
                <span class="lecture-title">${h(l.title)}</span>
                <span class="lecture-meta">${l.course ? `${h(l.course)}, ` : ''}${s.total ? `${plural(s.total, 'card')}${s.due ? `, <mark>${s.due} due</mark>` : ''}` : 'no cards yet'}</span>
                ${s.total ? `<span class="meter" role="img" aria-label="${pct}% mastered"><span style="width:${pct}%"></span></span>` : ''}
              </a></li>`;
            })
            .join('')}</ul>`
        : lectures.length
          ? ''
          : `<section class="empty-hint">
              <p>Start with one lecture. A PDF of the slides works best; you can also paste notes as text.</p>
              <p>Without an AI key you still get flashcards made from the definitions in your slides. With a free Gemini key, LectureLab also writes notes, flashcards and quizzes.</p>
            </section>`
    }
  `;

  $$('.chip').forEach((b) =>
    b.addEventListener('click', () => {
      sessionStorage.setItem('lecturelab.course', b.dataset.course);
      homeView();
    })
  );
}

// ---------- add lecture ----------

async function addView() {
  const lectures = await db.all('lectures');
  const courses = [...new Set(lectures.map((l) => l.course).filter(Boolean))].sort();
  const lastCourse = sessionStorage.getItem('lecturelab.course') || '';

  view.innerHTML = `
    <a class="backlink" href="#/">Library</a>
    <h1>Add a lecture</h1>
    <form id="add-form" class="stack">
      <label class="field">
        <span>Course</span>
        <input name="course" list="courses" placeholder="e.g. Programming 1" value="${h(lastCourse)}" autocomplete="off">
        <datalist id="courses">${courses.map((c) => `<option value="${h(c)}">`).join('')}</datalist>
      </label>

      <label class="drop" id="drop">
        <input type="file" id="file" accept=".pdf,.txt,.md,application/pdf,text/plain" multiple>
        <strong>Choose lecture files</strong>
        <span>PDF slides or text files. You can pick several at once.</span>
      </label>
      <p class="progress" id="progress" aria-live="polite"></p>

      <details class="paste">
        <summary>Paste text instead</summary>
        <label class="field"><span>Title</span><input name="title" placeholder="e.g. Week 5: Recursion"></label>
        <label class="field"><span>Lecture text</span><textarea name="text" rows="10" placeholder="Paste slide text or your notes"></textarea></label>
        <button class="btn btn-primary" type="submit">Save lecture</button>
      </details>
    </form>`;

  const form = $('#add-form');
  const progress = $('#progress');
  const course = () => form.course.value.trim();

  async function save(items) {
    const now = Date.now();
    const saved = items.map((it, i) => ({
      id: db.uid(),
      title: it.title || 'Untitled lecture',
      course: course(),
      text: it.text,
      pages: it.pages || null,
      source: it.source || null,
      createdAt: now + i,
      updatedAt: now + i,
    }));
    await db.put('lectures', saved);
    if (course()) sessionStorage.setItem('lecturelab.course', course());
    return saved;
  }

  async function handleFiles(files) {
    if (!files.length) return;
    const read = [];
    for (const f of files) {
      try {
        read.push(await readLectureFile(f, (msg) => (progress.textContent = `${f.name}: ${msg}`)));
      } catch (e) {
        toast(errorMessage(e), 'error');
      }
    }
    progress.textContent = '';
    if (!read.length) return;
    const saved = await save(read);
    toast(saved.length === 1 ? 'Lecture added' : `${saved.length} lectures added`, 'ok');
    location.hash = saved.length === 1 ? `#/l/${saved[0].id}` : '#/';
  }

  $('#file').addEventListener('change', (e) => handleFiles([...e.target.files]));
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((t) =>
    drop.addEventListener(t, (e) => {
      e.preventDefault();
      drop.classList.add('over');
    })
  );
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    handleFiles([...e.dataTransfer.files]);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = normalizeText(form.text.value);
    if (wordCount(text) < 20) return toast('Paste at least a few sentences of lecture text.', 'error');
    const [l] = await save([{ title: form.title.value.trim() || text.split('\n')[0].slice(0, 60), text, source: 'pasted' }]);
    toast('Lecture added', 'ok');
    location.hash = `#/l/${l.id}`;
  });
}

// ---------- lecture ----------

async function lectureView(id, tab = 'notes') {
  const lecture = await db.get('lectures', id);
  if (!lecture) return notFoundView();
  const [cards, quizzes] = await Promise.all([db.byIndex('cards', 'lectureId', id), db.byIndex('quizzes', 'lectureId', id)]);
  const due = buildQueue(cards, Date.now()).length;
  const tabs = [
    ['notes', 'Notes'],
    ['cards', `Cards${cards.length ? ` (${cards.length})` : ''}`],
    ['quiz', 'Quiz'],
    ['ask', 'Ask'],
    ['text', 'Text'],
  ];

  view.innerHTML = `
    <a class="backlink" href="#/">Library</a>
    <header class="lecture-head">
      <h1 contenteditable="plaintext-only" spellcheck="false" id="title" aria-label="Lecture title">${h(lecture.title)}</h1>
      <p class="lecture-sub">
        <input id="course" class="inline-input" value="${h(lecture.course || '')}" placeholder="Add course" aria-label="Course">
        <span>${lecture.pages ? `${plural(lecture.pages, 'page')}, ` : ''}${wordCount(lecture.text).toLocaleString()} words, ${readingMinutes(lecture.text)} min read</span>
      </p>
      ${due ? `<a class="btn btn-primary" href="#/review/${id}">Review ${plural(due, 'card')}</a>` : ''}
    </header>
    <nav class="tabs" aria-label="Lecture sections">
      ${tabs.map(([k, label]) => `<a href="#/l/${id}/${k}" ${k === tab ? 'aria-current="page"' : ''}>${label}</a>`).join('')}
    </nav>
    <section id="panel" class="panel"></section>`;

  const title = $('#title');
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      title.blur();
    }
  });
  title.addEventListener('blur', async () => {
    const t = title.textContent.trim();
    if (!t) return (title.textContent = lecture.title);
    if (t !== lecture.title) {
      lecture.title = t;
      lecture.updatedAt = Date.now();
      await db.put('lectures', lecture);
      toast('Title saved', 'ok');
    }
  });
  $('#course').addEventListener('change', async (e) => {
    lecture.course = e.target.value.trim();
    await db.put('lectures', lecture);
    toast('Course saved', 'ok');
  });

  const panel = $('#panel');
  const panels = { notes: notesPanel, cards: cardsPanel, quiz: quizPanel, ask: askPanel, text: textPanel };
  await panels[tab](panel, lecture, { cards, quizzes });
}

function aiMissing(what) {
  return `<p class="note">To ${what}, add an AI key in <a href="#/settings">Settings</a>. Google Gemini has a free tier.</p>`;
}

async function notesPanel(panel, lecture) {
  const kws = keywords(lecture.text, 14);
  panel.innerHTML = `
    ${
      lecture.summary
        ? `<article class="prose" id="summary">${renderMarkdown(lecture.summary)}</article>
           <p class="fine">Written by AI ${relTime(lecture.summaryAt)}. Check it against the slides before an exam.</p>`
        : `<p class="lead">Get study notes: an overview, the key concepts, the formulas and likely exam questions.</p>`
    }
    <div class="actions">
      <button class="btn ${lecture.summary ? '' : 'btn-primary'}" id="gen" ${hasAI() ? '' : 'disabled'}>${lecture.summary ? 'Rewrite notes' : 'Write notes'}</button>
      ${lecture.summary ? `<button class="btn btn-ghost" id="copy">Copy notes</button>` : ''}
    </div>
    ${hasAI() ? '' : aiMissing('write notes')}
    ${kws.length ? `<h2 class="small-head">Most frequent terms</h2><p class="terms">${kws.map((k) => `<span>${h(k)}</span>`).join('')}</p>` : ''}`;

  $('#gen', panel)?.addEventListener('click', (e) =>
    busy(e.currentTarget, 'Writing notes', async (set) => {
      const md = await generateSummary(lecture, settings, { onProgress: set });
      lecture.summary = md.trim();
      lecture.summaryAt = Date.now();
      await db.put('lectures', lecture);
      notesPanel(panel, lecture);
      toast('Notes written', 'ok');
    })
  );
  $('#copy', panel)?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(lecture.summary);
      toast('Notes copied', 'ok');
    } catch {
      toast('Copying is blocked in this browser.', 'error');
    }
  });
}

async function cardsPanel(panel, lecture, ctx) {
  const cards = ctx.cards.sort((a, b) => a.createdAt - b.createdAt);
  const existing = new Set(cards.map((c) => c.front.toLowerCase()));

  panel.innerHTML = `
    <div class="actions">
      <button class="btn ${cards.length ? '' : 'btn-primary'}" id="ai-cards" ${hasAI() ? '' : 'disabled'}>Make ${settings.cardCount} cards with AI</button>
      <button class="btn" id="offline-cards">Make cards from definitions</button>
      <button class="btn btn-ghost" id="add-card">Add a card</button>
    </div>
    ${hasAI() ? '' : aiMissing('make cards with AI')}
    <form id="card-form" class="card-form" hidden>
      <label class="field"><span>Question</span><textarea name="front" rows="2" required></textarea></label>
      <label class="field"><span>Answer</span><textarea name="back" rows="3" required></textarea></label>
      <div class="actions"><button class="btn btn-primary" type="submit">Save card</button><button class="btn btn-ghost" type="button" id="cancel-card">Cancel</button></div>
    </form>
    ${
      cards.length
        ? `<ul class="card-list">${cards
            .map(
              (c) => `<li data-id="${c.id}">
                <div class="qa"><p class="q">${h(c.front)}</p><p class="a">${h(c.back)}</p></div>
                <span class="stage stage-${stage(c.srs)}">${{ new: 'New', learning: 'Learning', mastered: 'Mastered' }[stage(c.srs)]}</span>
                <span class="row-actions">
                  <button class="btn-icon" data-act="edit" aria-label="Edit card">Edit</button>
                  <button class="btn-icon" data-act="del" aria-label="Delete card">Delete</button>
                </span>
              </li>`
            )
            .join('')}</ul>`
        : `<p class="lead">No cards yet. Cards from definitions work offline; they pick up lines like “Term: explanation” and fill-in-the-blank sentences.</p>`
    }`;

  const reload = async () => {
    const y = window.scrollY;
    await lectureView(lecture.id, 'cards'); // also refreshes the tab count and the review button
    window.scrollTo(0, y);
    updateBadge();
  };
  const addNew = async (list, kind) => {
    const fresh = list.filter((c) => !existing.has(c.front.toLowerCase()));
    await db.put('cards', fresh.map((c, i) => makeCard(lecture.id, c.front, c.back, kind, i)));
    lecture.updatedAt = Date.now();
    await db.put('lectures', lecture);
    return fresh.length;
  };

  $('#ai-cards', panel).addEventListener('click', (e) =>
    busy(e.currentTarget, 'Making cards', async (set) => {
      const list = await generateCards(lecture, settings, Number(settings.cardCount) || 12, { onProgress: set });
      const n = await addNew(list, 'ai');
      toast(n ? `${plural(n, 'card')} added` : 'No new cards: they were all duplicates.', n ? 'ok' : 'info');
      reload();
    })
  );
  $('#offline-cards', panel).addEventListener('click', async () => {
    const list = [...definitionCards(lecture.text), ...clozeCards(lecture.text)];
    const n = await addNew(list, 'offline');
    toast(n ? `${plural(n, 'card')} added. Edit or delete any that read badly.` : 'No definitions found in this text. Try the AI cards or add cards by hand.', n ? 'ok' : 'info');
    reload();
  });

  const form = $('#card-form', panel);
  let editing = null;
  const openForm = (card) => {
    editing = card;
    form.hidden = false;
    form.front.value = card ? card.front : '';
    form.back.value = card ? card.back : '';
    form.querySelector('[type=submit]').textContent = card ? 'Save changes' : 'Save card';
    form.front.focus();
  };
  $('#add-card', panel).addEventListener('click', () => openForm(null));
  $('#cancel-card', panel).addEventListener('click', () => (form.hidden = true));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const front = form.front.value.trim();
    const back = form.back.value.trim();
    if (!front || !back) return;
    if (editing) await db.put('cards', { ...editing, front, back });
    else await db.put('cards', makeCard(lecture.id, front, back, 'manual'));
    toast(editing ? 'Card saved' : 'Card added', 'ok');
    reload();
  });

  $$('.card-list li', panel).forEach((li) => {
    const card = cards.find((c) => c.id === li.dataset.id);
    li.querySelector('[data-act=edit]').addEventListener('click', () => openForm(card));
    li.querySelector('[data-act=del]').addEventListener('click', async () => {
      await db.remove('cards', card.id);
      toast('Card deleted');
      reload();
    });
  });
}

async function quizPanel(panel, lecture, ctx) {
  const quizzes = ctx.quizzes.sort((a, b) => b.createdAt - a.createdAt);
  panel.innerHTML = `
    <p class="lead">Practice with exam-style multiple-choice questions, each with an explanation.</p>
    <div class="actions"><button class="btn btn-primary" id="new-quiz" ${hasAI() ? '' : 'disabled'}>Make a ${settings.quizCount}-question quiz</button></div>
    ${hasAI() ? '' : aiMissing('make quizzes')}
    ${
      quizzes.length
        ? `<ul class="quiz-list">${quizzes
            .map((q) => {
              const best = (q.attempts || []).reduce((m, a) => Math.max(m, a.score), -1);
              return `<li><a href="#/quiz/${q.id}">
                <span>Quiz from ${relTime(q.createdAt)}</span>
                <span class="lecture-meta">${plural(q.questions.length, 'question')}${best >= 0 ? `, best ${best} of ${q.questions.length}` : ', not taken yet'}</span>
              </a><button class="btn-icon" data-del="${q.id}" aria-label="Delete quiz">Delete</button></li>`;
            })
            .join('')}</ul>`
        : ''
    }`;
  $('#new-quiz', panel).addEventListener('click', (e) =>
    busy(e.currentTarget, 'Writing questions', async (set) => {
      const questions = await generateQuiz(lecture, settings, Number(settings.quizCount) || 8, { onProgress: set });
      const quiz = { id: db.uid(), lectureId: lecture.id, createdAt: Date.now(), questions, attempts: [] };
      await db.put('quizzes', quiz);
      location.hash = `#/quiz/${quiz.id}`;
    })
  );
  $$('[data-del]', panel).forEach((b) =>
    b.addEventListener('click', async () => {
      await db.remove('quizzes', b.dataset.del);
      ctx.quizzes = ctx.quizzes.filter((q) => q.id !== b.dataset.del);
      quizPanel(panel, lecture, ctx);
    })
  );
}

async function askPanel(panel, lecture) {
  panel.innerHTML = `
    <form id="ask" class="stack">
      <label class="field"><span>Ask about this lecture</span>
        <textarea name="q" rows="3" placeholder="e.g. What is the difference between a list and a tuple?" ${hasAI() ? '' : 'disabled'}></textarea>
      </label>
      <div class="actions"><button class="btn btn-primary" type="submit" ${hasAI() ? '' : 'disabled'}>Ask</button></div>
    </form>
    ${hasAI() ? '' : aiMissing('ask questions')}
    <div id="answers"></div>`;
  const form = $('#ask', panel);
  const answers = $('#answers', panel);
  form.q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = form.q.value.trim();
    if (!q) return;
    busy(form.querySelector('[type=submit]'), 'Thinking', async () => {
      const a = await askLecture(lecture, settings, q);
      const item = document.createElement('article');
      item.className = 'answer';
      item.innerHTML = `<p class="q">${h(q)}</p><div class="prose">${renderMarkdown(a)}</div>`;
      answers.prepend(item);
      form.q.value = '';
    });
  });
}

async function textPanel(panel, lecture) {
  panel.innerHTML = `
    <p class="fine">This is the text LectureLab works from. Fix extraction errors or remove noise like headers and footers here.</p>
    <textarea id="text" class="text-edit" rows="20" spellcheck="false">${h(lecture.text)}</textarea>
    <div class="actions">
      <button class="btn btn-primary" id="save-text">Save text</button>
      <button class="btn btn-danger" id="delete">Delete lecture</button>
    </div>`;
  $('#save-text', panel).addEventListener('click', async () => {
    lecture.text = normalizeText($('#text', panel).value);
    lecture.updatedAt = Date.now();
    await db.put('lectures', lecture);
    toast('Text saved', 'ok');
  });
  $('#delete', panel).addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (!b.dataset.confirm) {
      b.dataset.confirm = '1';
      b.textContent = 'Tap again to delete the lecture, its cards and quizzes';
      return;
    }
    await db.removeLecture(lecture.id);
    toast('Lecture deleted');
    location.hash = '#/';
  });
}

// ---------- review session ----------

async function reviewView(lectureId) {
  const all = lectureId ? await db.byIndex('cards', 'lectureId', lectureId) : await db.all('cards');
  const lectures = new Map((await db.all('lectures')).map((l) => [l.id, l]));
  const queue = buildQueue(all, Date.now(), lectureId ? Infinity : newAllowed());
  const back = lectureId ? `#/l/${lectureId}/cards` : '#/';
  let done = 0;
  let again = 0;
  let flipped = false;
  let saving = false; // true while a grade is being written, so keys cannot act on the old card

  if (!queue.length) {
    view.innerHTML = `<section class="empty"><h1>Nothing to review</h1><p>New and forgotten cards come back here when they are due.</p><a class="btn btn-primary" href="${back}">Back</a></section>`;
    return;
  }

  function finish() {
    const log = getLog();
    view.innerHTML = `<section class="empty done">
      <h1>Session done</h1>
      <p>${plural(done, 'card')} reviewed${again ? `, ${again} to see again soon` : ''}. ${streak(log) > 1 ? `That is a ${streak(log)}-day streak.` : 'Come back tomorrow to keep it going.'}</p>
      <a class="btn btn-primary" href="${back}">Done</a>
    </section>`;
    updateBadge();
  }

  function show() {
    if (!queue.length) return finish();
    const card = queue[0];
    const lecture = lectures.get(card.lectureId);
    const labels = previewDelays(card.srs);
    flipped = false;
    view.innerHTML = `
      <div class="review-top">
        <a class="backlink" href="${back}">End session</a>
        <span class="count" aria-live="polite">${queue.length} left</span>
      </div>
      <div class="review-progress"><span style="width:${Math.round((done / (done + queue.length)) * 100)}%"></span></div>
      <button class="index-card" id="card" aria-label="Show answer">
        <span class="card-source">${h(lecture ? lecture.title : '')}</span>
        <span class="card-face front">${h(card.front)}</span>
        <span class="card-face back" hidden>${h(card.back)}</span>
        <span class="card-hint">Tap or press space to show the answer</span>
      </button>
      <div class="grades" id="grades" hidden>
        ${['Again', 'Hard', 'Good', 'Easy']
          .map((g, i) => `<button class="grade grade-${i}" data-grade="${i}"><strong>${g}</strong><small>${labels[i]}</small></button>`)
          .join('')}
      </div>`;
    $('#card').addEventListener('click', flip);
    $$('.grade').forEach((b) => b.addEventListener('click', () => grade(Number(b.dataset.grade))));
  }

  function flip() {
    if (flipped || saving) return;
    flipped = true;
    const c = $('#card');
    c.classList.add('is-flipped');
    c.setAttribute('aria-label', 'Answer shown');
    $('.back', c).hidden = false;
    $('.card-hint', c).textContent = 'How well did you know it?';
    $('#grades').hidden = false;
    $('.grade-2').focus();
  }

  async function grade(g) {
    if (!flipped || saving || !queue.length) return;
    saving = true; // a double tap cannot grade twice
    const card = queue.shift();
    const wasNew = isNew(card.srs);
    card.srs = review(card.srs, g);
    try {
      await db.put('cards', card);
    } finally {
      saving = false;
    }
    logReview(wasNew);
    done++;
    if (g === GRADES.AGAIN) {
      again++;
      queue.push(card); // see it again before the session ends
    }
    show();
  }

  const onKey = (e) => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === ' ' || e.key === 'Enter') {
      if (!flipped) {
        e.preventDefault();
        flip();
      }
    } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
      grade(Number(e.key) - 1);
    }
  };
  document.addEventListener('keydown', onKey);
  cleanup = () => document.removeEventListener('keydown', onKey);
  show();
}

// ---------- quiz ----------

async function quizView(id) {
  const quiz = await db.get('quizzes', id);
  if (!quiz) return notFoundView();
  const lecture = await db.get('lectures', quiz.lectureId);
  const back = `#/l/${quiz.lectureId}/quiz`;
  let i = 0;
  let score = 0;
  const wrong = [];

  function show() {
    const q = quiz.questions[i];
    view.innerHTML = `
      <div class="review-top"><a class="backlink" href="${back}">${h(lecture ? lecture.title : 'Back')}</a><span class="count">Question ${i + 1} of ${quiz.questions.length}</span></div>
      <div class="review-progress"><span style="width:${Math.round((i / quiz.questions.length) * 100)}%"></span></div>
      <h1 class="question">${h(q.question)}</h1>
      <ol class="options">${q.options.map((o, k) => `<li><button class="option" data-k="${k}">${h(o)}</button></li>`).join('')}</ol>
      <div id="feedback" aria-live="polite"></div>`;
    $$('.option').forEach((b) => b.addEventListener('click', () => answer(Number(b.dataset.k))));
  }

  function answer(k) {
    const q = quiz.questions[i];
    const right = k === q.answer;
    if (right) score++;
    else wrong.push(i);
    $$('.option').forEach((b) => {
      const n = Number(b.dataset.k);
      b.disabled = true;
      if (n === q.answer) b.classList.add('is-right');
      else if (n === k) b.classList.add('is-wrong');
    });
    const last = i === quiz.questions.length - 1;
    $('#feedback').innerHTML = `
      <p class="verdict ${right ? 'ok' : 'bad'}">${right ? 'Correct.' : 'Not quite.'}</p>
      ${q.explanation ? `<p>${h(q.explanation)}</p>` : ''}
      <button class="btn btn-primary" id="next">${last ? 'See result' : 'Next question'}</button>`;
    $('#next').focus();
    $('#next').addEventListener('click', () => (last ? finish() : (i++, show())));
  }

  async function finish() {
    quiz.attempts = [...(quiz.attempts || []), { at: Date.now(), score, total: quiz.questions.length }];
    await db.put('quizzes', quiz);
    const pct = Math.round((score / quiz.questions.length) * 100);
    view.innerHTML = `
      <section class="empty done">
        <h1>${score} of ${quiz.questions.length} correct</h1>
        <p>${pct >= 80 ? 'Strong result.' : pct >= 50 ? 'Good base. Review the ones you missed.' : 'Worth another pass through the notes.'}</p>
        <div class="actions">
          ${wrong.length ? `<button class="btn btn-primary" id="to-cards">Turn ${plural(wrong.length, 'mistake')} into cards</button>` : ''}
          <button class="btn" id="retry">Retake quiz</button>
          <a class="btn btn-ghost" href="${back}">Back to lecture</a>
        </div>
      </section>`;
    $('#retry').addEventListener('click', () => {
      i = 0;
      score = 0;
      wrong.length = 0;
      show();
    });
    $('#to-cards')?.addEventListener('click', async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      const cards = wrong.map((k, n) => {
        const q = quiz.questions[k];
        const ans = q.options[q.answer] + (q.explanation ? `\n\n${q.explanation}` : '');
        return makeCard(quiz.lectureId, q.question, ans, 'quiz', n);
      });
      await db.put('cards', cards);
      button.textContent = 'Added to your cards';
      updateBadge();
    });
  }

  show();
}

// ---------- settings ----------

async function settingsView() {
  const p = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  const [lectures, cards] = await Promise.all([db.all('lectures'), db.all('cards')]);

  view.innerHTML = `
    <h1>Settings</h1>
    <form id="settings" class="stack">
      <h2>AI provider</h2>
      <p class="fine">Your key is stored only in this browser and sent only to the provider you choose.</p>
      <label class="field"><span>Provider</span>
        <select name="provider">${Object.entries(PROVIDERS)
          .map(([k, v]) => `<option value="${k}" ${k === settings.provider ? 'selected' : ''}>${h(v.label)}</option>`)
          .join('')}</select>
      </label>
      <label class="field"><span>API key</span>
        <input name="apiKey" type="password" autocomplete="off" value="${h(settings.apiKey)}" placeholder="Paste your key">
        ${p.keyHelp ? `<small><a href="${p.keyHelp}" target="_blank" rel="noopener">Get a key from ${h(p.label.split(' (')[0])}</a></small>` : ''}
      </label>
      <label class="field"><span>Model</span><input name="model" value="${h(settings.model)}" placeholder="${h(p.model)}"></label>
      ${settings.provider === 'custom' ? `<label class="field"><span>Server address</span><input name="url" value="${h(settings.url)}" placeholder="${h(p.url)}"></label>` : ''}
      <label class="field"><span>Write notes and cards in</span>
        <select name="language">${Object.entries(LANGUAGES)
          .map(([k, v]) => `<option value="${k}" ${k === settings.language ? 'selected' : ''}>${k === 'auto' ? 'Same language as the lecture' : v}</option>`)
          .join('')}</select>
      </label>
      <div class="actions"><button type="button" class="btn" id="test">Test connection</button><span id="saved" class="saved" role="status"></span></div>

      <h2>Studying</h2>
      <div class="grid-3">
        <label class="field"><span>Cards per lecture</span><input name="cardCount" type="number" min="3" max="60" value="${settings.cardCount}"></label>
        <label class="field"><span>Quiz questions</span><input name="quizCount" type="number" min="3" max="30" value="${settings.quizCount}"></label>
        <label class="field"><span>New cards per day</span><input name="dailyNew" type="number" min="1" max="500" value="${settings.dailyNew}"></label>
      </div>
    </form>

    <h2>Your data</h2>
    <p class="fine">${plural(lectures.length, 'lecture')} and ${plural(cards.length, 'card')} are saved on this device. Back up to move them to another device.</p>
    <div class="actions">
      <button class="btn" id="export">Download backup</button>
      <label class="btn">Restore backup<input type="file" id="import" accept="application/json,.json" hidden></label>
      <button class="btn" id="anki" ${cards.length ? '' : 'disabled'}>Export cards for Anki</button>
      ${installPrompt ? `<button class="btn btn-primary" id="install">Install app</button>` : ''}
      <button class="btn btn-danger" id="wipe">Delete all data</button>
    </div>
    <p class="fine about">LectureLab is open source. <a href="https://github.com/" id="repo-link" target="_blank" rel="noopener">View the code on GitHub</a>.</p>`;

  const form = $('#settings');
  form.addEventListener('change', (e) => {
    const f = new FormData(form);
    const prevProvider = settings.provider;
    settings = { ...settings, ...Object.fromEntries(f.entries()) };
    for (const k of ['cardCount', 'quizCount', 'dailyNew']) settings[k] = Math.max(1, Number(settings[k]) || db.DEFAULT_SETTINGS[k]);
    if (settings.provider !== prevProvider) {
      settings.model = '';
      settings.url = '';
    }
    db.saveSettings(settings);
    if (e.target && e.target.name === 'provider') return settingsView();
    const status = $('#saved');
    status.textContent = 'Saved';
    clearTimeout(status._t);
    status._t = setTimeout(() => (status.textContent = ''), 2000);
  });

  $('#test').addEventListener('click', (e) =>
    busy(e.currentTarget, 'Testing', async () => {
      const reply = await complete(settings, 'Reply with the single word: ready', { maxTokens: 20 });
      toast(`Connected. The model replied: “${reply.trim().slice(0, 40)}”`, 'ok');
    })
  );
  $('#export').addEventListener('click', async () => {
    download(`lecturelab-backup-${dayKey()}.json`, JSON.stringify(await db.exportAll(), null, 2));
  });
  $('#import').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const r = await db.importAll(JSON.parse(await file.text()));
      toast(`Restored ${plural(r.lectures, 'lecture')} and ${plural(r.cards, 'card')}`, 'ok');
      settingsView();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  });
  $('#anki').addEventListener('click', async () => {
    const lecturesById = new Map(lectures.map((l) => [l.id, l]));
    const clean = (s) => String(s).replace(/\t/g, ' ').replace(/\n/g, '<br>');
    const rows = cards.map((c) => {
      const l = lecturesById.get(c.lectureId);
      const tag = ((l && (l.course || l.title)) || 'lecturelab').replace(/\s+/g, '_');
      return `${clean(c.front)}\t${clean(c.back)}\t${clean(tag)}`;
    });
    download(`lecturelab-anki-${dayKey()}.txt`, `#separator:tab\n#html:true\n#tags column:3\n${rows.join('\n')}\n`, 'text/plain');
  });
  $('#install')?.addEventListener('click', async () => {
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    settingsView();
  });
  $('#wipe').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (!b.dataset.confirm) {
      b.dataset.confirm = '1';
      b.textContent = 'Tap again to delete every lecture and card';
      return;
    }
    await db.wipe();
    toast('All data deleted');
    settingsView();
  });
  const repo = document.querySelector('meta[name="repository"]')?.content;
  if (repo) $('#repo-link').href = repo;
}

// ---------- start ----------

window.addEventListener('hashchange', route);
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker not registered', e));
}
route();
