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
const targetUrl = args.url || "https://www.linkedin.com/jobs/collections/recommended/";
const outPath = args.out;
const port = args.port || "9222";
const withDesc = Number(args["with-desc"] ?? 15);

if (!outPath) {
  console.error("Usage: node linkedin_fetch.mjs --out <FILE> [--url <LINKEDIN_URL>] [--with-desc 15] [--port 9222]");
  process.exit(1);
}

const res = await fetch(`http://127.0.0.1:${port}/json`);
const targets = await res.json();
const page =
  targets.find((t) => t.type === "page" && t.url.includes("linkedin.com")) ||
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
function evalInPage(expression) {
  const id = msgId++;
  return new Promise((resolve, reject) => {
    const handler = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id === id) {
        ws.removeEventListener("message", handler);
        if (msg.error) return reject(new Error(JSON.stringify(msg.error)));
        resolve(msg.result?.result?.value);
      }
    };
    ws.addEventListener("message", handler);
    ws.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { awaitPromise: true, returnByValue: true, expression },
      })
    );
  });
}

ws.send(JSON.stringify({ id: msgId++, method: "Page.navigate", params: { url: targetUrl } }));

// Wait for job cards to render
let cardsJson = "[]";
for (let attempt = 0; attempt < 15; attempt++) {
  await new Promise((r) => setTimeout(r, 1000));
  const state = await evalInPage(`JSON.stringify({
    url: location.href,
    count: document.querySelectorAll('[role="button"][componentkey^="job-card-component-ref-"]').length
  })`);
  const parsed = JSON.parse(state || "{}");
  if (parsed.url && (parsed.url.includes("/login") || parsed.url.includes("/checkpoint"))) {
    console.error("LinkedIn requires login or security check in Chrome. Complete it in the visible browser window and retry.");
    ws.close();
    process.exit(1);
  }
  if (parsed.count > 0) {
    break;
  }
}

cardsJson = await evalInPage(`(() => {
  const cards = [...document.querySelectorAll('[role="button"][componentkey^="job-card-component-ref-"]')];
  return JSON.stringify(cards.map(c => {
    const id = c.getAttribute("componentkey").replace("job-card-component-ref-", "");
    const lines = (c.innerText || "").split("\\n").map(s => s.trim()).filter(Boolean);
    const posted = lines.find(l => /^Posted\\s+/i.test(l) || /\\b(ago|hour|day|week|month)s?\\b/i.test(l)) || "";
    const easyApply = lines.some(l => /Easy Apply/i.test(l));
    return {
      id,
      title: lines[0] || "",
      company: lines[1] || "",
      location: lines[2] || "",
      posted: posted.replace(/^Posted\\s+/i, ""),
      easyApply,
      url: "https://www.linkedin.com/jobs/view/" + id + "/",
      desc: ""
    };
  }));
})()`);

const jobs = JSON.parse(cardsJson || "[]");
const limit = Math.min(withDesc, jobs.length);

for (let i = 0; i < limit; i++) {
  const id = jobs[i].id;
  const desc = await evalInPage(`(async () => {
    const card = document.querySelector('[role="button"][componentkey="job-card-component-ref-${id}"]') ||
                 document.querySelector('[componentkey="job-card-component-ref-${id}"]');
    if (card) {
      card.scrollIntoView({ block: "center" });
      card.click();
    }
    for (let t = 0; t < 14; t++) {
      await new Promise(r => setTimeout(r, 250));
      if (location.href.includes("${id}") || ${i} === 0) {
        const aboutH = [...document.querySelectorAll("h2, h3, p, span")].find(el => el.innerText?.trim() === "About the job");
        const box = aboutH?.closest("div")?.parentElement;
        const txt = (box?.innerText || "").replace(/^About the job\\s*/i, "").trim();
        if (txt.length > 80) return txt;
      }
    }
    return "";
  })()`);
  jobs[i].desc = desc || "";
}

const payload = { source: "linkedin", fetchedAt: new Date().toISOString(), url: targetUrl, jobs };
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
console.log(`Saved ${jobs.length} LinkedIn jobs (${limit} with descriptions) to ${outPath}`);
ws.close();
process.exit(0);
