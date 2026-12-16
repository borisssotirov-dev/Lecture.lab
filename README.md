# LectureLab

**Turn lecture slides into study notes, flashcards and practice quizzes, then review them with spaced repetition. Runs in the browser, installs on your phone, works offline.**

![LectureLab on a phone: library, AI study notes, a flashcard review, and a quiz question](docs/screenshots.png)

**Live app:** https://YOUR-USERNAME.github.io/lecturelab/

LectureLab started in my first semester of the AI bachelor's at Technische Hochschule Deggendorf. My lectures come as PDF slides, and I wanted one place to turn each set of slides into something I can practise with on my phone, on the bus or between classes.

## What it does

- **Upload lecture slides** (PDF or text). The text is extracted in the browser with pdf.js. The title is taken from the first slide when the file name is a code like `VL_03.pdf`.
- **Study notes**: an overview, the key concepts, the formulas and likely exam questions.
- **Flashcards, two ways:**
  - *With AI*: question-and-answer cards that test understanding, not just recall.
  - *Without AI, fully offline*: a small rule-based NLP pipeline finds explicit definitions ("Term: explanation", "X is a ...") and builds fill-in-the-blank cards from the most information-dense sentences.
- **Spaced repetition review**: an SM-2 scheduler (the algorithm family behind Anki) decides when each card comes back. Each answer button shows when the card would return.
- **Practice quizzes**: multiple-choice questions with explanations. You can turn the questions you got wrong into flashcards with one tap.
- **Ask the lecture**: ask a question, and the most relevant part of the lecture is found by simple lexical retrieval and sent to the model with it.
- **Installable and offline**: it is a Progressive Web App, so you can add it to the home screen and it opens without internet.
- **Your data stays yours**: everything lives in the browser (IndexedDB). You can back it up to a JSON file and restore it on another device, or export cards to Anki.

## Using AI

LectureLab has no server. AI features call the provider directly from your browser with **your own API key**, which is stored only on your device.

| Provider | Cost | Notes |
| --- | --- | --- |
| Google Gemini | Free tier available | Easiest start: get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| Anthropic Claude | Paid | Key from the Anthropic Console |
| OpenAI | Paid | Key from the OpenAI platform |
| Any OpenAI-compatible server | Free if local | For example [Ollama](https://ollama.com) on your own computer, OpenRouter or Groq |

Open **Settings**, choose a provider, paste the key and tap **Test connection**. The default models are `gemini-3.8-flash`, `claude-haiku-5-5` and `gpt-4.1-mini`. Providers rename models often, so you can type any model name in Settings (for example `gemini-3.5-flash-lite` if you hit the free-tier rate limit). Notes and cards can be written in the lecture's own language, in English, German or Bulgarian.

Without a key, everything except AI generation still works: offline cards, manual cards, review, backups.

## Install on your phone

1. Open the live app in your phone's browser.
2. **Android (Chrome):** menu ⋮ → *Install app* (or *Add to Home screen*).
   **iPhone (Safari):** Share → *Add to Home Screen*.
3. It opens full screen like a normal app and works offline after the first visit.

## How it works

```
index.html          app shell
css/style.css       design: cool paper, graphite ink, one highlighter yellow
js/app.js           UI: hash router and views (library, lecture, review, quiz, settings)
js/srs.js           spaced-repetition scheduler, review queue, streaks       (pure, tested)
js/text.js          text cleaning, keywords, chunking, offline cards, Markdown (pure, tested)
js/ai.js            providers, prompts, JSON repair and validation           (pure, tested)
js/db.js            IndexedDB storage, backup and restore
js/files.js         PDF and text import
sw.js               service worker for offline use
vendor/pdfjs/       Mozilla pdf.js 4.10.38
tests/              unit tests (node:test) and an end-to-end browser test (Playwright)
```

A few decisions worth explaining:

- **No framework, no build step.** It is plain ES modules, so the repository *is* the deployed site. The logic that matters (scheduling, text processing, parsing model output) lives in pure modules with no DOM access, so it can be unit-tested in Node.
- **Model output is treated as untrusted.** Replies are parsed with a tolerant JSON extractor that handles code fences, chatty text and braces inside strings. Every card and quiz question is then validated: answers given as an index, a letter or the option text are normalised, and malformed items are dropped. If the JSON is broken, the request is retried once. Markdown is rendered only after escaping all HTML, so a model reply can never inject markup.
- **Long lectures are chunked** on paragraph and sentence boundaries. Notes use map-reduce (one set of notes per chunk, then a merge step), and card and quiz counts are spread across the chunks.
- **Spaced repetition** uses SM-2 with four grades (Again, Hard, Good, Easy). Ease is clamped between 1.3 and 3.0, intervals are capped at a year, and there is a daily limit on new cards so reviews don't pile up.
- **Privacy:** fonts and pdf.js are self-hosted, so nothing is loaded from third-party CDNs. The only outside requests are the AI calls you start yourself.

## Publish your own copy

1. Create an empty public repository called `lecturelab` on GitHub and push this folder to it.
2. In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. The next push to `main` publishes the app at `https://<your-username>.github.io/lecturelab/`.
4. Replace `YOUR-USERNAME` in this README and in `index.html` (the `repository` meta tag) with your GitHub username.

## Run it locally

```bash
git clone https://github.com/YOUR-USERNAME/lecturelab.git
cd lecturelab
npm start                    # serves the app at http://localhost:8080
```

Any static file server works. A server is needed (not `file://`) because of ES modules and the service worker.

## Tests

```bash
npm test                     # 34 unit tests: scheduler, text processing, AI parsing and requests
npm install
npx playwright install chromium
npm run test:e2e             # full flow in a real browser, with mocked AI replies
```

The end-to-end test uploads `tests/fixtures/sample-lecture.pdf`, writes notes, makes offline and AI cards, reviews every card, takes a quiz, asks a question, reloads to check the data persisted, and finally reloads offline. Both suites run on every push with GitHub Actions.

## Ideas for later

- Read text from scanned slides with OCR (Tesseract.js)
- Images from slides on the cards
- Sync between devices
- Statistics: retention over time, the hardest cards

## License

MIT, see [LICENSE](LICENSE). pdf.js is Apache 2.0; the fonts are under the SIL Open Font License.
