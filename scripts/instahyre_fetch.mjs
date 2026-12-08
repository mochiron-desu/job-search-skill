#!/usr/bin/env node
import fs from "node:fs";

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
const targetUrl = args.url || "https://www.instahyre.com/candidate/opportunities/?matching=true";
const outPath = args.out;
const port = args.port || "9222";
const limit = Number(args.limit ?? 60);

if (!outPath) {
  console.error("Usage: node instahyre_fetch.mjs --out <FILE> [--url <INSTAHYRE_URL>] [--limit 60] [--port 9222]");
  process.exit(1);
}

const res = await fetch(`http://127.0.0.1:${port}/json`);
const targets = await res.json();
const page =
  targets.find((t) => t.type === "page" && t.url.includes("instahyre.com")) ||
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

if (!page.url.includes("instahyre.com")) {
  await sendCdp("Page.navigate", { url: targetUrl });
  await new Promise((r) => setTimeout(r, 4000));
}

const raw = await evalInPage(`(async () => {
  const maxItems = ${limit};
  const objects = [];
  let offset = 0;
  let totalCount = 0;
  let authError = false;

  while (objects.length < maxItems) {
    const pageLimit = Math.min(30, maxItems - objects.length);
    const resp = await fetch(\`/api/v1/candidate_opportunities/candidate_matching?companies=&company_size=&industry_type=&interest_facet=0&job_categories=&job_functions=&job_type=&limit=\${pageLimit}&location=&offset=\${offset}\`);
    if (resp.status === 401 || resp.status === 403) {
      authError = true;
      break;
    }
    if (!resp.ok) break;
    const data = await resp.json();
    totalCount = data?.meta?.total_count ?? totalCount;
    const batch = data?.objects || [];
    if (!batch.length) break;
    objects.push(...batch);
    if (!data?.meta?.next || objects.length >= totalCount) break;
    offset += batch.length;
  }

  if (authError) {
    return JSON.stringify({ authError: true, objects: [] });
  }

  for (let i = 0; i < objects.length; i += 5) {
    const slice = objects.slice(i, i + 5);
    await Promise.all(slice.map(async (item) => {
      const jobId = item?.job?.id;
      if (!jobId) return;
      try {
        const r = await fetch(\`/api/v1/employer_public_jobs/\${jobId}\`);
        if (r.ok) item.job_detail = await r.json();
      } catch {}
    }));
  }

  return JSON.stringify({ source: "instahyre", total_count: totalCount, objects });
})()`);

const parsed = JSON.parse(raw || "{}");
if (parsed.authError) {
  console.error("Instahyre returned 401/403. Please log in to Instahyre in the visible Chrome window.");
  ws.close();
  process.exit(1);
}

fs.writeFileSync(outPath, JSON.stringify(parsed, null, 2));
const withDetail = (parsed.objects || []).filter((o) => o.job_detail?.description).length;
console.log(`Saved ${(parsed.objects || []).length} Instahyre jobs (${withDetail} with full JD) to ${outPath}`);
ws.close();
