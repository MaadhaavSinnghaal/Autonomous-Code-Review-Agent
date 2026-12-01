import express from "express";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { spawn } from "child_process";
import { mkdtemp, writeFile, rm } from "fs/promises";
import { GoogleGenAI } from "@google/genai";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json({ limit: "2mb" }));

const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";

if (!GOOGLE_API_KEY) {
  console.warn(
    "[warn] GOOGLE_API_KEY is not set. Create .env from .env.example and add your key."
  );
}

const ai = new GoogleGenAI({ apiKey: GOOGLE_API_KEY });

async function callGemini(system, userPrompt, maxOutputTokens = 1200) {
  const response = await ai.models.generateContent({
    model: MODEL,
    contents: userPrompt,
    config: {
      systemInstruction: system,
      maxOutputTokens,
    },
  });
  return response.text || "";
}

/* ------------------------------------------------------------------ *
 * Language detection + real syntax checking / execution.
 * This runs your code locally via `node` / `python3`. Only use this
 * app locally, with code you trust — never expose it on a public URL.
 * ------------------------------------------------------------------ */

const LANGUAGE_BY_EXT = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
};

const EXT_BY_LANGUAGE = {
  javascript: "js",
  python: "py",
};

function detectLanguage(filename, explicit) {
  if (explicit && EXT_BY_LANGUAGE[explicit]) return explicit;
  const ext = (filename || "").split(".").pop()?.toLowerCase();
  return LANGUAGE_BY_EXT[ext] || null;
}

async function withTempFile(code, ext, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "margin-"));
  const file = path.join(dir, `snippet.${ext}`);
  await writeFile(file, code, "utf8");
  try {
    return await fn(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runProcess(cmd, args, { input = "", timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args);
    } catch (err) {
      resolve({ stdout: "", stderr: err.message, exitCode: null, timedOut: false, spawnFailed: true });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const MAX = 20000;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      if (stdout.length < MAX) stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < MAX) stderr += d.toString();
    });

    child.stdin.on("error", () => {}); // ignore EPIPE if process exits before stdin write finishes
    child.stdin.write(input || "");
    child.stdin.end();

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        stdout: stdout.slice(0, MAX),
        stderr: stderr.slice(0, MAX),
        exitCode: code,
        timedOut,
        spawnFailed: false,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr + `\n${err.message}`, exitCode: null, timedOut: false, spawnFailed: true });
    });
  });
}

app.post("/api/syntax-check", async (req, res) => {
  const { code, filename, language: explicitLanguage } = req.body || {};
  if (!code || !code.trim()) {
    return res.status(400).json({ error: "'code' is required." });
  }
  const language = detectLanguage(filename, explicitLanguage);
  if (!language) {
    return res.json({ supported: false, language: null });
  }

  try {
    if (language === "javascript") {
      const result = await withTempFile(code, "js", (file) =>
        runProcess("node", ["--check", file], { timeoutMs: 8000 })
      );
      return res.json({
        supported: true,
        language,
        valid: result.exitCode === 0 && !result.spawnFailed,
        raw: result.stderr,
        toolMissing: result.spawnFailed,
      });
    }
    if (language === "python") {
      const result = await withTempFile(code, "py", (file) =>
        runProcess("python3", ["-m", "py_compile", file], { timeoutMs: 8000 })
      );
      return res.json({
        supported: true,
        language,
        valid: result.exitCode === 0 && !result.spawnFailed,
        raw: result.stderr,
        toolMissing: result.spawnFailed,
      });
    }
    return res.json({ supported: false, language });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.post("/api/run", async (req, res) => {
  const { code, filename, language: explicitLanguage, stdin } = req.body || {};
  if (!code || !code.trim()) {
    return res.status(400).json({ error: "'code' is required." });
  }
  const language = detectLanguage(filename, explicitLanguage);
  if (!language) {
    return res.json({ supported: false, language: null });
  }

  try {
    let result;
    if (language === "javascript") {
      result = await withTempFile(code, "js", (file) =>
        runProcess("node", [file], { input: stdin, timeoutMs: 8000 })
      );
    } else if (language === "python") {
      result = await withTempFile(code, "py", (file) =>
        runProcess("python3", [file], { input: stdin, timeoutMs: 8000 })
      );
    } else {
      return res.json({ supported: false, language });
    }
    return res.json({ supported: true, language, ...result });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

/* ------------------------------------------------------------------ *
 * AI review pipeline (scan -> synthesize)
 * ------------------------------------------------------------------ */

const SCAN_SYSTEM = `You are a meticulous code reviewer. Given a code file (and optionally the results of a real syntax check and a real execution run), find concrete bugs/quality issues and style/convention issues.
Respond with ONLY a JSON array (no prose, no markdown fences). Each item:
{
  "line": <integer line number, best guess, 1 if unknown>,
  "category": "bug" | "style",
  "severity": "critical" | "warning" | "info",
  "title": "<short title, under 8 words>",
  "detail": "<1-2 sentence explanation>",
  "suggestion": "<1-2 sentence concrete fix>"
}
Return at most 10 of the most important issues. If a syntax error or crash was already reported by the real syntax check / execution run, don't duplicate it as its own issue — focus on things beyond that. If the code has no real issues, return [].`;

const SYNTHESIZE_SYSTEM = `You are a senior engineer summarizing a code review for a teammate.
Given the original code, a JSON list of found issues, and optionally real syntax-check / execution results, respond with ONLY JSON (no prose, no markdown fences):
{
  "riskScore": <integer 0-100, higher = riskier. If the syntax check failed or the run crashed, this should be high (80+)>,
  "summary": "<2-3 sentence plain-language summary of the overall state of this code>"
}`;

function parseJsonLoose(text) {
  const cleaned = text.replace(/```json|```/g, "").trim();
  return JSON.parse(cleaned);
}

app.post("/api/review", async (req, res) => {
  const { code, filename, syntaxResult, runResult } = req.body || {};
  if (!code || !code.trim()) {
    return res.status(400).json({ error: "'code' is required." });
  }
  if (!GOOGLE_API_KEY) {
    return res.status(502).json({ error: "Server has no GOOGLE_API_KEY configured." });
  }

  try {
    const context = [
      `Filename: ${filename || "untitled"}`,
      syntaxResult ? `\nReal syntax check result:\n${JSON.stringify(syntaxResult)}` : "",
      runResult ? `\nReal execution result:\n${JSON.stringify(runResult)}` : "",
      `\nCode:\n${code}`,
    ].join("\n");

    const scanRaw = await callGemini(SCAN_SYSTEM, context, 1500);
    let issues = [];
    try {
      issues = parseJsonLoose(scanRaw);
      if (!Array.isArray(issues)) issues = [];
    } catch {
      issues = [];
    }

    const synthPrompt = `${context}\n\nIssues found (JSON):\n${JSON.stringify(issues)}`;
    const synthRaw = await callGemini(SYNTHESIZE_SYSTEM, synthPrompt, 400);
    let synthesis = { riskScore: issues.length ? 50 : 5, summary: "Review complete." };
    try {
      const parsed = parseJsonLoose(synthRaw);
      if (parsed && typeof parsed === "object") synthesis = parsed;
    } catch {
      /* fall back to default synthesis above */
    }

    return res.json({ issues, ...synthesis });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, hasKey: Boolean(GOOGLE_API_KEY) });
});

// Serve the frontend (index.html/app.js/style.css live alongside this file)
app.use(express.static(__dirname));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Code Review Agent running at http://localhost:${PORT}`));
