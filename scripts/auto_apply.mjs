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
    "Usage: node auto_apply.mjs --input <RANKED_JSON> [--tracker ~/.config/job-search/applied_jobs.json] [--min-score 35] [--max-apply 10] [--dry-run] [--allow-questionnaire] [--port 9222]"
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

function detectSource(job) {
  if (job.source) return job.source;
  const u = String(job.url || "");
  if (u.includes("naukri.com")) return "naukri";
  if (u.includes("instahyre.com")) return "instahyre";
  if (u.includes("linkedin.com")) return "linkedin";
  return "unknown";
}

const tracker = loadTracker(trackerPath);
const trackedIds = new Set(tracker.applied.map((x) => String(x.jobId || x.id || "")));

const res = await fetch(`http://127.0.0.1:${port}/json`);
const targets = await res.json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectPage(domain) {
  const page =
    targets.find((t) => t.type === "page" && t.url.includes(domain)) ||
    targets.find((t) => t.type === "page");
  if (!page) throw new Error(`No open browser page target found on CDP port ${port}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let msgId = 1;
  const sendCdp = (method, params = {}) => {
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
  };
  const evalInPage = (expression) =>
    sendCdp("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })
      .then((r) => r?.result?.value);
  return { ws, sendCdp, evalInPage };
}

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

function recordApplied(job, source, status) {
  const jid = String(job.id || job.jobId || "");
  const entry = {
    jobId: jid,
    source,
    title: job.title,
    company: job.company,
    score: Number(job.score ?? 0),
    url: job.url,
    status,
    ...(status === "applied" ? { appliedAt: new Date().toISOString() } : { recordedAt: new Date().toISOString() }),
  };
  tracker.applied.push(entry);
  if (jid) trackedIds.add(jid);
  saveTracker(trackerPath, tracker);
  return entry;
}

async function handleNaukri(job, { sendCdp, evalInPage }) {
  const jid = String(job.id || job.jobId || "");
  const url = String(job.url || "");
  const score = Number(job.score ?? 0);
  const applyType = job.apply_type || "unknown";

  if (applyType === "external" || applyType === "walkin") {
    results.skipped_external.push({ id: jid, source: "naukri", title: job.title, company: job.company, score, applyType, url });
    return;
  }
  if (applyType === "internal_questionnaire" && !allowQuestionnaire) {
    results.skipped_questionnaire.push({ id: jid, source: "naukri", title: job.title, company: job.company, score, url });
    return;
  }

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
    results.blocked.push({ id: jid, source: "naukri", title: job.title, company: job.company, score, reason: state.captcha ? "captcha" : "login_required", url });
    return "STOP";
  }
  if (state.isApplied) {
    results.already_applied.push(recordApplied(job, "naukri", "already_applied"));
    return;
  }
  if (state.hasExtBtn || !state.hasApplyBtn || /company site|external/i.test(state.applyText)) {
    results.skipped_external.push({ id: jid, source: "naukri", title: job.title, company: job.company, score, applyType: "external_dom", url });
    return;
  }
  if (dryRun) {
    results.dry_run_eligible.push({ id: jid, source: "naukri", title: job.title, company: job.company, score, applyText: state.applyText, url });
    return;
  }

  await evalInPage(`document.querySelector("#apply-button")?.click()`);
  await sleep(3500);

  const after = JSON.parse((await evalInPage(`(() => {
    const text = document.body?.innerText || "";
    const applyBtn = document.querySelector("#apply-button");
    const chatbot = document.querySelector("[class*='chatbot'], [class*='questionnaire'], [id*='chatbot']");
    const appliedOk = /successfully applied|already applied|\\bapplied\\b/i.test(text.slice(0, 1500)) && !applyBtn;
    return JSON.stringify({ href: location.href, appliedOk, hasChatbot: Boolean(chatbot) });
  })()`)) || "{}");

  if (after.appliedOk && after.href.includes("naukri.com")) {
    applyCount++;
    results.applied.push(recordApplied(job, "naukri", "applied"));
  } else {
    results.needs_manual.push({
      id: jid,
      source: "naukri",
      title: job.title,
      company: job.company,
      score,
      reason: after.hasChatbot ? "questionnaire_opened" : (!after.href.includes("naukri.com") ? "redirected_external" : "unconfirmed"),
      url,
    });
  }
}

async function handleInstahyre(job, { sendCdp, evalInPage }) {
  const jid = String(job.id || job.jobId || "");
  const url = String(job.url || "");
  const score = Number(job.score ?? 0);

  if (job.apply_type === "already_applied") {
    results.already_applied.push(recordApplied(job, "instahyre", "already_applied"));
    return;
  }

  await sendCdp("Page.navigate", { url });
  await sleep(3000);

  let state = null;
  for (let i = 0; i < 6; i++) {
    const raw = await evalInPage(`(() => {
      const text = document.body?.innerText || "";
      const btns = [...document.querySelectorAll("button")];
      const applyBtn = btns.find(b => /apply now/i.test((b.innerText || "").trim()));
      const sentBtn = btns.find(b => /application sent/i.test((b.innerText || "").trim()));
      const hasLogin = /sign in|log in/i.test(document.title || "") || location.href.includes("/login");
      const captcha = /verify you are human|captcha|access denied/i.test(text);
      return JSON.stringify({ hasApplyBtn: Boolean(applyBtn), isApplied: Boolean(sentBtn), hasLogin, captcha });
    })()`);
    state = JSON.parse(raw || "{}");
    if (state.hasApplyBtn || state.isApplied || state.hasLogin || state.captcha) break;
    await sleep(1000);
  }

  if (state.captcha || state.hasLogin) {
    results.blocked.push({ id: jid, source: "instahyre", title: job.title, company: job.company, score, reason: state.captcha ? "captcha" : "login_required", url });
    return "STOP";
  }
  if (state.isApplied) {
    results.already_applied.push(recordApplied(job, "instahyre", "already_applied"));
    return;
  }
  if (!state.hasApplyBtn) {
    results.needs_manual.push({ id: jid, source: "instahyre", title: job.title, company: job.company, score, reason: "apply_button_not_found", url });
    return;
  }
  if (dryRun) {
    results.dry_run_eligible.push({ id: jid, source: "instahyre", title: job.title, company: job.company, score, applyText: "Apply now", url });
    return;
  }

  await evalInPage(`[...document.querySelectorAll("button")].find(b => /apply now/i.test((b.innerText || "").trim()))?.click()`);
  await sleep(3000);

  const after = JSON.parse((await evalInPage(`(() => {
    const btns = [...document.querySelectorAll("button")];
    const sentBtn = btns.find(b => /application sent/i.test((b.innerText || "").trim()));
    const modal = document.querySelector(".application-modal, [ng-show*='modal']");
    return JSON.stringify({ appliedOk: Boolean(sentBtn), hasModal: Boolean(modal && modal.offsetParent !== null) });
  })()`)) || "{}");

  if (after.appliedOk) {
    applyCount++;
    results.applied.push(recordApplied(job, "instahyre", "applied"));
  } else {
    results.needs_manual.push({
      id: jid,
      source: "instahyre",
      title: job.title,
      company: job.company,
      score,
      reason: after.hasModal ? "modal_opened" : "unconfirmed",
      url,
    });
  }
}

async function handleLinkedin(job, { sendCdp, evalInPage }) {
  const jid = String(job.id || job.jobId || "");
  const url = String(job.url || "");
  const score = Number(job.score ?? 0);

  if (job.apply_type !== "easy_apply") {
    results.skipped_external.push({ id: jid, source: "linkedin", title: job.title, company: job.company, score, applyType: job.apply_type || "external", url });
    return;
  }

  await sendCdp("Page.navigate", { url });
  await sleep(3500);

  const state = JSON.parse((await evalInPage(`(() => {
    const text = document.body?.innerText || "";
    const btns = [...document.querySelectorAll("button, a")];
    const easyBtn = btns.find(el => /easy apply/i.test((el.getAttribute("aria-label") || el.innerText || "").trim()));
    const btnText = easyBtn ? (easyBtn.innerText || easyBtn.getAttribute("aria-label") || "").trim() : "";
    const isApplied = /\\bApplied\\b/i.test(text.slice(0, 1500)) && !easyBtn;
    const hasLogin = location.href.includes("/login") || location.href.includes("/authwall") || Boolean(document.querySelector("form.login__form"));
    const captcha = /security verification|let's do a quick security check|captcha/i.test(text);
    return JSON.stringify({
      hasEasyBtn: Boolean(easyBtn),
      btnText,
      isApplied,
      hasLogin,
      captcha,
    });
  })()`)) || "{}");

  if (state.captcha || state.hasLogin) {
    results.blocked.push({ id: jid, source: "linkedin", title: job.title, company: job.company, score, reason: state.captcha ? "captcha" : "login_required", url });
    return "STOP";
  }
  if (state.isApplied) {
    results.already_applied.push(recordApplied(job, "linkedin", "already_applied"));
    return;
  }
  if (!state.hasEasyBtn) {
    results.skipped_external.push({ id: jid, source: "linkedin", title: job.title, company: job.company, score, applyType: "not_easy_apply", url });
    return;
  }
  if (dryRun) {
    results.dry_run_eligible.push({ id: jid, source: "linkedin", title: job.title, company: job.company, score, applyText: state.btnText, url });
    return;
  }

  await evalInPage(`[...document.querySelectorAll("button, a")].find(el => /easy apply/i.test((el.getAttribute("aria-label") || el.innerText || "").trim()))?.click()`);
  await sleep(2500);

  let submitted = false;
  let manualReason = "multi_step_or_questions";
  for (let step = 0; step < 3; step++) {
    const stepState = JSON.parse((await evalInPage(`(() => {
      const modal = document.querySelector(".jobs-easy-apply-modal, [role='dialog']");
      if (!modal) return JSON.stringify({ noModal: true });
      const emptyReq = [...modal.querySelectorAll("input[required], select[required], textarea[required]")]
        .filter(el => !el.value || !String(el.value).trim());
      const errs = modal.querySelectorAll(".artdeco-inline-feedback--error, [role='alert']");
      const btns = [...modal.querySelectorAll("button")];
      const submitBtn = btns.find(b => /submit application/i.test((b.innerText || "").trim()));
      const reviewBtn = btns.find(b => /review/i.test((b.innerText || "").trim()));
      const nextBtn = btns.find(b => /next/i.test((b.innerText || "").trim()));
      return JSON.stringify({
        emptyReqCount: emptyReq.length,
        errCount: errs.length,
        hasSubmit: Boolean(submitBtn),
        hasReview: Boolean(reviewBtn),
        hasNext: Boolean(nextBtn),
      });
    })()`)) || "{}");

    if (stepState.noModal) break;
    if (stepState.emptyReqCount > 0 || stepState.errCount > 0) {
      manualReason = "required_fields_unanswered";
      break;
    }
    if (stepState.hasSubmit) {
      await evalInPage(`[...document.querySelectorAll(".jobs-easy-apply-modal button, [role='dialog'] button")].find(b => /submit application/i.test((b.innerText || "").trim()))?.click()`);
      await sleep(2500);
      submitted = true;
      break;
    }
    if (stepState.hasReview) {
      await evalInPage(`[...document.querySelectorAll(".jobs-easy-apply-modal button, [role='dialog'] button")].find(b => /review/i.test((b.innerText || "").trim()))?.click()`);
      await sleep(1500);
      continue;
    }
    if (stepState.hasNext) {
      await evalInPage(`[...document.querySelectorAll(".jobs-easy-apply-modal button, [role='dialog'] button")].find(b => /next/i.test((b.innerText || "").trim()))?.click()`);
      await sleep(1500);
      continue;
    }
    break;
  }

  if (submitted) {
    applyCount++;
    results.applied.push(recordApplied(job, "linkedin", "applied"));
  } else {
    results.needs_manual.push({ id: jid, source: "linkedin", title: job.title, company: job.company, score, reason: manualReason, url });
  }
}

const cdpByDomain = new Map();
async function getCdp(domain) {
  if (!cdpByDomain.has(domain)) cdpByDomain.set(domain, await connectPage(domain));
  return cdpByDomain.get(domain);
}

for (const job of jobs) {
  const jid = String(job.id || job.jobId || "");
  const score = Number(job.score ?? 0);
  const src = detectSource(job);
  if (score < minScore || !["naukri", "instahyre", "linkedin"].includes(src)) continue;
  if (jid && trackedIds.has(jid)) {
    results.already_applied.push({ id: jid, source: src, title: job.title, company: job.company, score, url: job.url });
    continue;
  }
  if (applyCount >= maxApply) break;

  const domain = src === "naukri" ? "naukri.com" : src === "instahyre" ? "instahyre.com" : "linkedin.com";
  const cdp = await getCdp(domain);
  let sig = null;
  if (src === "naukri") sig = await handleNaukri(job, cdp);
  else if (src === "instahyre") sig = await handleInstahyre(job, cdp);
  else if (src === "linkedin") sig = await handleLinkedin(job, cdp);
  if (sig === "STOP") break;
}

for (const { ws } of cdpByDomain.values()) ws.close();
console.log(JSON.stringify(results, null, 2));
