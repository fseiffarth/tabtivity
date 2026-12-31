// Test stream for probe P6: server-sent events, loopback only, no dependencies.
//   node stream.mjs [--port 8791] [--beat 25] [--notice-min 180] [--notice-max 720]
// A "beat" goes out every --beat seconds, and a "notice" at a random moment
// between two beats, --notice-min to --notice-max seconds after the last one.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8791" },
    beat: { type: "string", default: "25" },
    "notice-min": { type: "string", default: "180" },
    "notice-max": { type: "string", default: "720" },
  },
});
const number = (name, min, max) => {
  const value = Number(values[name]);
  if (!(value >= min && value <= max)) {
    console.error(`--${name} must be between ${min} and ${max}`);
    process.exit(2);
  }
  return value;
};
const port = Math.trunc(number("port", 1024, 65535));
const beatMs = number("beat", 1, 600) * 1000;
const noticeMin = number("notice-min", 0, 86400) * 1000;
const noticeMax = number("notice-max", 0, 86400) * 1000;
if (noticeMax < noticeMin) {
  console.error("--notice-max must not be below --notice-min");
  process.exit(2);
}

const MAX_CLIENTS = 8;
// A phone that stopped reading: drop it instead of buffering for hours.
const MAX_BUFFERED = 64 * 1024;

const run = randomBytes(6).toString("hex");
const startedAt = Date.now();
// Never stepped by a clock correction, unlike Date.now().
const now = () => Math.round(startedAt + performance.now());

const clients = new Map();
let connections = 0;
let seq = 0;
let notice = 0;
let stall = 0;
let lastTick = now();
const nextNotice = () => now() + noticeMin + Math.random() * (noticeMax - noticeMin);
let noticeDue = nextNotice();

const say = (text) => console.log(`${new Date().toISOString()} ${text}`);
const send = (response, event, data) => {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};
const broadcast = (event, data) => {
  for (const response of clients.keys()) {
    if (response.writableLength > MAX_BUFFERED) response.destroy();
    else send(response, event, data);
  }
};

setInterval(() => {
  const at = now();
  const over = at - lastTick - beatMs;
  lastTick = at;
  if (over > 5000) {
    stall += over;
    say(`this computer paused for ${Math.round(over / 1000)} s (asleep or overloaded)`);
  }
  seq += 1;
  broadcast("beat", { seq, t: at, stall });
  if (at >= noticeDue) {
    noticeDue = nextNotice();
    // Mid-interval, so the notice has to wake the phone by itself.
    setTimeout(() => {
      notice += 1;
      broadcast("notice", { n: notice, t: now() });
    }, beatMs * (0.3 + 0.4 * Math.random()));
  }
}, beatMs);

const server = createServer((request, response) => {
  const path = (request.url ?? "").split("?")[0];
  // Serve strips its mount path and joins the target's, which may leave a slash.
  if (request.method !== "GET" || !["/", "/stream", "/stream/"].includes(path)) {
    response.writeHead(404, { "Content-Type": "text/plain" }).end("not here\n");
    return;
  }
  if (clients.size >= MAX_CLIENTS) {
    response.writeHead(503, { "Content-Type": "text/plain" }).end("too many streams\n");
    return;
  }
  const id = ++connections;
  const openedAt = now();
  clients.set(response, id);
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  send(response, "hello", { run, seq, n: notice, t: now(), interval: beatMs, stall });
  say(`stream ${id} opened (${clients.size} open)`);
  response.on("error", () => {});
  response.on("close", () => {
    clients.delete(response);
    say(`stream ${id} closed after ${Math.round((now() - openedAt) / 1000)} s (${clients.size} open)`);
  });
});
server.on("error", (error) => {
  console.error(`cannot listen on 127.0.0.1:${port}: ${error.code}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  say(`test stream on http://127.0.0.1:${port}/stream, a beat every ${beatMs / 1000} s. Ctrl+C stops it.`);
});
