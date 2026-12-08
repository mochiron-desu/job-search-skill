#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--dry-run" || k === "--allow-questionnaire") {
      args[k.slice(2)] = true;
    } else if (k.startsWith("--") && i + 1 < argv.length) {
      args[k.slice(2)] = argv[++i];
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const inputPath = args.input;
const trackerPath = (args.tracker || path.join(os.homedir(), ".config", "job-search", "applied_jobs.json"))
  .replace(/^~(?=\/|$)/, os.homedir());
const minScore = Number(args["min-score"] ?? 35);
const maxApply = Number(args["max-apply"] ?? 10);
const dryRun = Boolean(args["dry-run"]);
const allowQuestionnaire = Boolean(args["allow-questionnaire"]);
const port = args.port || "9222";

if (!inputPath) {
  console.error(
    "Usage: node naukri_auto_apply.mjs --input <RANKED_JSON> [--tracker ~/.config/job-search/applied_jobs.json] [--min-score 35] [--max-apply 10] [--dry-run] [--allow-questionnaire] [--port 9222]"
  );
  process.exit(1);
}

const jobs = JSON.parse(fs.readFileSync(inputPath, "utf8"));
if (!Array.isArray(jobs)) {
  console.error("Input must be a JSON array exported by score_jobs.py --export-json");
  process.exit(1);
}

function loadTracker(fp) {
  if (!fs.existsSync(fp)) return { applied: [] };
  try {
    const data = JSON.parse(fs.readFileSync(fp, "utf8"));
    return Array.isArray(data) ? { applied: data } : { applied: data.applied || [], ...data };
  } catch {
    return { applied: [] };
  }
}

function saveTracker(fp, tracker) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, JSON.stringify(tracker, null, 2));
}

const tracker = loadTracker(trackerPath);
const trackedIds = new Set(tracker.applied.map((x) => String(x.jobId || x.id || "")));

const res = await fetch(`http://127.0.0.1:${port}/json`);
const targets = await res.json();
const page =
  targets.find((t) => t.type === "page" && t.url.includes("naukri.com")) ||
  targets.find((t) => t.type === "page");

if (!page) {
  console.error("No open browser page target found on CDP port", port);
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let msgId = 1;
function sendCdp(method, params = {}) {
  const id = msgId++;
  return new Promise((resolve, reject) => {
    const handler = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id === id) {
        ws.removeEventListener("message", handler);
        if (msg.error) return reject(new Error(JSON.stringify(msg.error)));
        resolve(msg.result);
      }
    };
    ws.addEventListener("message", handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function evalInPage(expression) {
  return sendCdp("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })
    .then((r) => r?.result?.value);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = {
  applied: [],
  already_applied: [],
  dry_run_eligible: [],
  skipped_external: [],
  skipped_questionnaire: [],
  needs_manual: [],
  blocked: [],
};

let applyCount = 0;

for (const job of jobs) {
  const jid = String(job.id || job.jobId || "");
  const url = String(job.url || "");
  const score = Number(job.score ?? 0);
  const applyType = job.apply_type || "unknown";

  if (!url.includes("naukri.com/job-listings-")) continue;
  if (score < minScore) continue;
  if (jid && trackedIds.has(jid)) {
    results.already_applied.push({ id: jid, title: job.title, company: job.company, score, url });
    continue;
  }
  if (applyType === "external" || applyType === "walkin") {
    results.skipped_external.push({ id: jid, title: job.title, company: job.company, score, applyType, url });
    continue;
  }
  if (applyType === "internal_questionnaire" && !allowQuestionnaire) {
    results.skipped_questionnaire.push({ id: jid, title: job.title, company: job.company, score, url });
    continue;
  }
  if (applyCount >= maxApply) break;

  await sendCdp("Page.navigate", { url });
  await sleep(3000);

  let state = null;
  for (let i = 0; i < 6; i++) {
    const raw = await evalInPage(`(() => {
      const text = document.body?.innerText || "";
      const applyBtn = document.querySelector("#apply-button");
      const extBtn = document.querySelector("#company-site-button");
      const loginModal = document.querySelector("[class*='login-layer'], [id*='loginModal']");
      const captcha = /verify you are human|captcha|access denied/i.test(text);
      const isApplied = /\\bApplied\\b/.test(text.slice(0, 1200)) && !applyBtn;
      return JSON.stringify({
        href: location.href,
        hasApplyBtn: Boolean(applyBtn),
        applyText: applyBtn ? (applyBtn.innerText || "").trim() : "",
        hasExtBtn: Boolean(extBtn),
        extText: extBtn ? (extBtn.innerText || "").trim() : "",
        isApplied,
        hasLogin: Boolean(loginModal),
        captcha,
      });
    })()`);
    state = JSON.parse(raw || "{}");
    if (state.hasApplyBtn || state.hasExtBtn || state.isApplied || state.captcha || state.hasLogin) break;
    await sleep(1000);
  }

  if (state.captcha || state.hasLogin) {
    results.blocked.push({ id: jid, title: job.title, company: job.company, score, reason: state.captcha ? "captcha" : "login_required", url });
    break;
  }

  if (state.isApplied) {
    const entry = { jobId: jid, title: job.title, company: job.company, score, url, status: "already_applied", recordedAt: new Date().toISOString() };
    tracker.applied.push(entry);
    trackedIds.add(jid);
    saveTracker(trackerPath, tracker);
    results.already_applied.push(entry);
    continue;
  }

  if (state.hasExtBtn || !state.hasApplyBtn || /company site|external/i.test(state.applyText)) {
    results.skipped_external.push({ id: jid, title: job.title, company: job.company, score, applyType: "external_dom", url });
    continue;
  }

  if (dryRun) {
    results.dry_run_eligible.push({ id: jid, title: job.title, company: job.company, score, applyText: state.applyText, url });
    continue;
  }

  await evalInPage(`document.querySelector("#apply-button")?.click()`);
  await sleep(3500);

  const afterRaw = await evalInPage(`(() => {
    const text = document.body?.innerText || "";
    const applyBtn = document.querySelector("#apply-button");
    const chatbot = document.querySelector("[class*='chatbot'], [class*='questionnaire'], [id*='chatbot']");
    const appliedOk = /successfully applied|already applied|\\bapplied\\b/i.test(text.slice(0, 1500)) && !applyBtn;
    return JSON.stringify({
      href: location.href,
      appliedOk,
      hasChatbot: Boolean(chatbot),
      stillHasApplyBtn: Boolean(applyBtn),
    });
  })()`);
  const after = JSON.parse(afterRaw || "{}");

  if (after.appliedOk && after.href.includes("naukri.com")) {
    applyCount++;
    const entry = {
      jobId: jid,
      title: job.title,
      company: job.company,
      score,
      url,
      status: "applied",
      appliedAt: new Date().toISOString(),
    };
    tracker.applied.push(entry);
    trackedIds.add(jid);
    saveTracker(trackerPath, tracker);
    results.applied.push(entry);
  } else {
    results.needs_manual.push({
      id: jid,
      title: job.title,
      company: job.company,
      score,
      reason: after.hasChatbot ? "questionnaire_opened" : (!after.href.includes("naukri.com") ? "redirected_external" : "unconfirmed"),
      url,
    });
  }
}

ws.close();
console.log(JSON.stringify(results, null, 2));
