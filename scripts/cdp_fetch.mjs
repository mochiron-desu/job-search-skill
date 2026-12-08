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
const targetUrl = args.url;
const matchApi = args["match-api"];
const outPath = args.out;
const port = args.port || "9222";
const timeoutMs = Number(args.timeout || 15000);

if (!targetUrl || !matchApi || !outPath) {
  console.error("Usage: node cdp_fetch.mjs --url <URL> --match-api <SUBSTR> --out <FILE> [--port 9222] [--timeout 15000]");
  process.exit(1);
}

const res = await fetch(`http://127.0.0.1:${port}/json`);
const targets = await res.json();
const domain = new URL(targetUrl).hostname.replace(/^www\./, "");
const page =
  targets.find((t) => t.type === "page" && t.url.includes(domain)) ||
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

ws.send(JSON.stringify({ id: 1, method: "Network.enable" }));

let matchedReqId = null;
let saved = false;

const timer = setTimeout(() => {
  if (!saved) {
    console.error(`Timed out after ${timeoutMs}ms waiting for API matching "${matchApi}". Check if login/CAPTCHA is required in Chrome.`);
    ws.close();
    process.exit(1);
  }
}, timeoutMs);

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.method === "Network.responseReceived" && msg.params.response.url.includes(matchApi)) {
    matchedReqId = msg.params.requestId;
  }
  if (msg.method === "Network.loadingFinished" && matchedReqId && msg.params.requestId === matchedReqId) {
    ws.send(JSON.stringify({ id: 99, method: "Network.getResponseBody", params: { requestId: matchedReqId } }));
  }
  if (msg.id === 99 && msg.result && msg.result.body) {
    fs.writeFileSync(outPath, msg.result.body);
    console.log(`Saved ${msg.result.body.length} bytes to ${outPath}`);
    saved = true;
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  }
};

ws.send(JSON.stringify({ id: 2, method: "Page.navigate", params: { url: targetUrl } }));
