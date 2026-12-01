# Margin — Autonomous Code Review Agent

A small web app that reviews pasted or uploaded code. Click **Analyze** and it:

1. **Checks real syntax** — runs an actual language parser (`node --check` for
   JavaScript, `python3 -m py_compile` for Python), not just an AI guess. This
   catches every syntax error reliably, because it's a real parser doing the
   check, not a model reasoning about text.
2. **Runs the code** — actually executes it (via `node` / `python3`) with an
   8-second timeout, and shows you stdout, stderr, the exit code, and whether
   it crashed. This surfaces runtime errors (exceptions, crashes, bad exit
   codes) that only show up when the code actually runs.
3. **Reviews it with AI** (Google Gemini, two chained calls: scan →
   synthesize) — finds bugs/quality issues and style/convention issues beyond
   what the syntax check and run already caught, and produces an overall risk
   score and summary.

> ⚠️ **Security note:** step 2 actually executes whatever code you give it,
> directly on your machine, with your user permissions and no sandboxing.
> Only run this locally, only with code you trust, and never deploy it
> somewhere public — an exposed `/api/run` endpoint would let anyone who
> finds the URL run arbitrary code on your server.

Everything lives flat in this one folder — no `server/`/`public/` split, no
build step, and no external frontend framework loaded from a CDN.

```
code-review-agent/
├── index.js          Express server — API key, syntax check, code execution
├── index.html         )
├── app.js             ) frontend, plain JS, no build step
├── style.css           )
├── package.json
└── .env.example
```

Your Google API key never reaches the browser. The frontend calls your own
server, and the server calls Gemini using a key that only it knows.

---

## Get a Google API key

1. Go to [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey) and sign in with a Google account.
2. Click **Create API key**, and pick or create a Google Cloud project when prompted (no billing account required for the free tier).
3. Copy the key — it starts with `AIza`.
4. **Restrict the key to the Gemini API.** Google now blocks unrestricted keys from working with the Gemini API. On the API Keys page, find your key, click **Add restrictions**, choose **Restrict to Gemini API only**, and save.
5. Paste it into `.env` as `GOOGLE_API_KEY=...` (see below).

Treat this key like a password — never commit it to git or put it in frontend code. This app is already structured so the key only ever lives on the server (`index.js`), never in the browser.

## Run it locally

```bash
cp .env.example .env      # then paste your key into GOOGLE_API_KEY=
npm install
npm start
```

Open **http://localhost:3000**.

If that port is taken, set a different `PORT=` in `.env`.

---

## Notes

- **Syntax check & run currently support JavaScript (`.js`) and Python (`.py`) only.**
  Pick the language explicitly in the dropdown if your filename doesn't have
  a recognizable extension (e.g. when pasting code with a generic filename).
  Other languages skip straight to the AI review — the model will still flag
  obvious syntax issues, just without the 100%-reliable guarantee a real
  parser gives you.
- Running code requires `node` (already on your machine, since you're running
  this app) and `python3` (pre-installed on macOS and most Linux distros) to
  be on your `PATH`.
- Model used: `gemini-3.8-flash` by default. Change via `GEMINI_MODEL` in
  `.env` if you want a different Gemini model.
- Uses Google's official `@google/genai` SDK (`ai.models.generateContent`) —
  the stable, production-recommended API. (Google also has a newer
  `interactions` API in Beta; this app intentionally doesn't use it yet.)
- No auth or rate-limiting is included. **Do not deploy this publicly** — see
  the security note above about the `/api/run` endpoint.
- The full pipeline (syntax check → run → AI scan → AI synthesize) happens
  per click of **Analyze**.
