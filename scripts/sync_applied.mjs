#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith("--") && i + 1 < argv.length) {
      args[k.slice(2)] = argv[++i];
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const trackerPath = (args.tracker || path.join(os.homedir(), ".config", "job-search", "applied_jobs.json"))
  .replace(/^~(?=\/|$)/, os.homedir());
const sources = new Set(
  (args.sources || "naukri,instahyre,linkedin")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
const port = args.port || "9222";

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
const existingIds = new Set(tracker.applied.map((x) => String(x.jobId || x.id || "")));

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
  return { ws, page, sendCdp, evalInPage };
}

function addEntry(entry) {
  const jid = String(entry.jobId || "");
  if (!jid || existingIds.has(jid)) return false;
  tracker.applied.push(entry);
  existingIds.add(jid);
  return true;
}

const summary = { naukri: 0, instahyre: 0, linkedin: 0, added: 0 };

if (sources.has("instahyre")) {
  const { ws, page, sendCdp, evalInPage } = await connectPage("instahyre.com");
  if (!page.url.includes("instahyre.com")) {
    await sendCdp("Page.navigate", { url: "https://www.instahyre.com/candidate/opportunities/?matching=true&status=1" });
    await sleep(3500);
  }
  const raw = await evalInPage(`(async () => {
    const out = [];
    let offset = 0;
    while (true) {
      const r = await fetch(\`/api/v1/candidate_opportunities/candidate_matching?companies=&company_size=&industry_type=&interest_facet=1&job_categories=&job_functions=&job_type=&limit=100&location=&offset=\${offset}\`);
      if (!r.ok) break;
      const d = await r.json();
      const objs = d?.objects || [];
      if (!objs.length) break;
      out.push(...objs);
      if (!d?.meta?.next) break;
      offset += objs.length;
    }
    return JSON.stringify(out);
  })()`);
  const objs = JSON.parse(raw || "[]");
  summary.instahyre = objs.length;
  for (const o of objs) {
    const job = o.job || {};
    const emp = o.employer || {};
    const jid = String(job.id || o.id || "");
    if (
      addEntry({
        jobId: jid,
        source: "instahyre",
        title: job.title || job.candidate_title || "",
        company: job.hiring_company_name || emp.company_name || "",
        url: "https://www.instahyre.com" + (job.opportunity_url || ""),
        status: "applied",
        syncedAt: new Date().toISOString(),
      })
    ) {
      summary.added++;
    }
  }
  ws.close();
}

if (sources.has("naukri")) {
  const { ws, sendCdp } = await connectPage("naukri.com");
  await sendCdp("Network.enable");
  let reqId = null;
  const bodyPromise = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 12000);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === "Network.responseReceived" && msg.params.response.url.includes("applyapi/v5/history")) {
        reqId = msg.params.requestId;
      }
      if (msg.method === "Network.loadingFinished" && reqId && msg.params.requestId === reqId) {
        sendCdp("Network.getResponseBody", { requestId: reqId }).then((r) => {
          clearTimeout(timer);
          resolve(r?.body || null);
        });
      }
    });
  });
  await sendCdp("Page.navigate", { url: "https://www.naukri.com/myapply/historypage" });
  const body = await bodyPromise;
  if (body) {
    const data = JSON.parse(body);
    const items = data.applyDetails || [];
    summary.naukri = items.length;
    for (const item of items) {
      const jid = String(item.jobId || "");
      if (
        addEntry({
          jobId: jid,
          source: "naukri",
          title: item.title || "",
          company: item.companyName || "",
          url: item.jdURL ? `https://www.naukri.com${item.jdURL}` : "",
          status: "applied",
          syncedAt: new Date().toISOString(),
        })
      ) {
        summary.added++;
      }
    }
  }
  ws.close();
}

if (sources.has("linkedin")) {
  const { ws, sendCdp, evalInPage } = await connectPage("linkedin.com");
  await sendCdp("Page.navigate", { url: "https://www.linkedin.com/jobs-tracker/" });
  await sleep(3500);
  await evalInPage(`[...document.querySelectorAll("button, a")].find(el => /^Applied\\b/i.test((el.innerText || "").trim()))?.click()`);
  await sleep(2500);
  const raw = await evalInPage(`JSON.stringify(
    [...document.querySelectorAll("a[href*='/jobs/view/']")]
      .map(a => {
        const m = a.href.match(/\\/jobs\\/view\\/(\\d+)/);
        return m ? { id: m[1], url: "https://www.linkedin.com/jobs/view/" + m[1] + "/", title: (a.innerText || "").trim() } : null;
      })
      .filter(Boolean)
  )`);
  const items = JSON.parse(raw || "[]");
  summary.linkedin = items.length;
  for (const item of items) {
    if (
      addEntry({
        jobId: item.id,
        source: "linkedin",
        title: item.title || "",
        company: "",
        url: item.url,
        status: "applied",
        syncedAt: new Date().toISOString(),
      })
    ) {
      summary.added++;
    }
  }
  ws.close();
}

saveTracker(trackerPath, tracker);
console.log(JSON.stringify({ ...summary, total_tracked: tracker.applied.length, trackerPath }, null, 2));
