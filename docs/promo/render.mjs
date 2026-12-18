#!/usr/bin/env node
// Renders docs/promo/promo.html into screenshots/promo.mp4 (1920×1080, 30 fps,
// with sound effects) and screenshots/promo.gif (the README's 17 s teaser).
// First it refreshes docs/promo/snapshots.js, the real app's DOM per scene
// (snapshot.test.tsx under vitest); --reuse-snapshots skips that, and
// --snapshots-only stops after it (for previewing promo.html in a browser).
// Needs: the repo's node_modules (playwright-core, vitest, the fonts), a
// Chromium for playwright-core, GStreamer (x264enc, voaacenc, mp4mux) and
// python3 + Pillow. See docs/promo/README.md.
/* global process, console, Buffer, window */
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const require = createRequire(join(ROOT, "package.json"));
const { chromium } = require("playwright-core");

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const OUT = resolve(opt("--out-dir", join(ROOT, "screenshots")));
// The GIF's cuts, in seconds of the video: the intro, a new agent tab, the cockpit, the phone, the montage.
const GIF_CUTS = [[0, 4], [12.4, 16.6], [54.6, 58.6], [67.4, 70.2], [79.6, 81.6]];
const GIF_FPS = 10;
// The page is laid out at 1280×720 and drawn at this scale: 1.5 gives 1080p.
const SCALE = Number(opt("--scale", "1.5"));
const GIF_WIDTH = opt("--gif-width", "800");

const run = (cmd, argv, input, cwd) => new Promise((ok, fail) => {
  const p = spawn(cmd, argv, { cwd, stdio: [input ? "pipe" : "ignore", "inherit", "inherit"] });
  p.on("error", fail);
  p.on("exit", code => (code === 0 ? ok() : fail(new Error(`${cmd} exited with ${code}`))));
  if (input) input(p.stdin);
});

/* ---------- the real app's DOM ---------- */
const SNAPSHOTS = join(HERE, "snapshots.js");
if (!args.includes("--reuse-snapshots") || !existsSync(SNAPSHOTS)) {
  console.log("promo: rendering the app's scenes (snapshot.test.tsx)…");
  await run(process.execPath, [join(ROOT, "node_modules", "vitest", "vitest.mjs"), "run", "--config", join(HERE, "vitest.snapshot.config.mjs"), "--reporter=dot"], null, ROOT);
}
if (args.includes("--snapshots-only")) process.exit(0);
const work = mkdtempSync(join(tmpdir(), "promo-render-"));

/* ---------- sound effects ---------- */
function synth(cues, duration, rate = 44100) {
  const buf = new Float32Array(Math.round(duration * rate));
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (t0, len, fn) => {
    const s0 = Math.floor(t0 * rate);
    for (let i = 0; i < len * rate && s0 + i < buf.length; i++) buf[s0 + i] += fn(i / rate);
  };
  const tone = (t0, f0, f1, len, amp, decay) => {
    let ph = 0;
    add(t0, len, x => { ph += (2 * Math.PI * (f0 + (f1 - f0) * (x / len))) / rate; return Math.sin(ph) * amp * Math.exp(-x * decay) * Math.min(1, x * 800); });
  };
  const noise = (t0, len, amp, decay, lp) => {
    let y = 0;
    add(t0, len, x => { y += lp * (rnd() - y); return y * amp * Math.exp(-x * decay); });
  };
  const swell = (t0, len, amp) => {
    let y = 0;
    add(t0, len, x => { const p = x / len; const lp = 0.02 + 0.25 * Math.sin(Math.PI * p); y += lp * (rnd() - y); return y * amp * Math.sin(Math.PI * p) ** 2; });
  };
  for (const { t, kind } of cues) {
    switch (kind) {
      case "click": noise(t, 0.03, 0.9, 260, 0.6); tone(t, 1900, 1500, 0.03, 0.18, 160); break;
      case "key": noise(t, 0.02, 0.28 + 0.12 * Math.abs(rnd()), 380, 0.45 + 0.2 * Math.abs(rnd())); break;
      case "tick": tone(t, 2300, 2100, 0.03, 0.09, 140); break;
      case "pop": tone(t, 480, 920, 0.09, 0.28, 38); break;
      case "ding": tone(t, 1318, 1318, 0.7, 0.13, 7); tone(t + 0.01, 1976, 1976, 0.6, 0.07, 9); break;
      case "chime": [659, 880, 1318].forEach((f, i) => tone(t + i * 0.09, f, f, 1.0, 0.11, 4.5)); break;
      case "swish": swell(t, 0.34, 0.5); break;
      case "whoosh": swell(t, 0.55, 0.75); break;
      default: console.warn("unknown sound", kind);
    }
  }
  let peak = 0;
  for (const v of buf) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0.9 ? 0.9 / peak : 1;
  const pcm = Buffer.alloc(44 + buf.length * 2);
  pcm.write("RIFF", 0); pcm.writeUInt32LE(36 + buf.length * 2, 4); pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(rate, 24);
  pcm.writeUInt32LE(rate * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(buf.length * 2, 40);
  for (let i = 0; i < buf.length; i++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[i] * g)) * 32767), 44 + i * 2);
  return pcm;
}

/* ---------- frames ---------- */
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: SCALE });
  page.on("pageerror", e => console.error("page error:", e.message));
  await page.goto("file://" + join(HERE, "promo.html") + "?render=1");
  await page.waitForFunction(() => window.PROMO_READY, null, { timeout: 30000 });
  const P = await page.evaluate(() => window.PROMO);
  const frames = Math.round(P.duration * P.fps);
  console.log(`promo: ${P.duration} s, ${Math.round(1280 * SCALE)}×${Math.round(720 * SCALE)}, ${frames} frames, ${P.sfx.length} sound cues`);

  const video = join(work, "video.mp4");
  const gifDir = join(work, "gif");
  require("node:fs").mkdirSync(gifDir);
  const stage = page.locator("#stage");
  let gifN = 0;
  await run("gst-launch-1.0", ["-q", "fdsrc", "fd=0", "!", `image/jpeg,framerate=${P.fps}/1`, "!", "jpegparse", "!", "jpegdec", "!", "videoconvert", "!", "video/x-raw,format=I420", "!",
    "x264enc", "speed-preset=slow", "psy-tune=animation", "pass=quant", "quantizer=21", `key-int-max=${P.fps * 5}`, "!", "video/x-h264,profile=high", "!", "h264parse", "!", "mp4mux", "!", "filesink", `location=${video}`],
    async stdin => {
      const step = P.fps / GIF_FPS;
      for (let f = 0; f < frames; f++) {
        const t = f / P.fps;
        await page.evaluate(tt => window.renderAt(tt), t);
        const jpg = await stage.screenshot({ type: "jpeg", quality: 94 });
        if (!stdin.write(jpg)) await new Promise(r => stdin.once("drain", r));
        if (f % step === 0 && GIF_CUTS.some(([a, b]) => t >= a && t < b)) await stage.screenshot({ path: join(gifDir, `g${String(gifN++).padStart(4, "0")}.png`) });
        if (f % (P.fps * 10) === 0) console.log(`  ${t.toFixed(0)} s`);
      }
      stdin.end();
    });

  /* ---------- sound + mux ---------- */
  const wav = join(work, "sfx.wav");
  writeFileSync(wav, synth(P.sfx, P.duration));
  const mp4 = join(work, "promo.mp4");
  await run("gst-launch-1.0", ["-q", "mp4mux", "name=m", "faststart=true", "!", "filesink", `location=${mp4}`,
    "filesrc", `location=${video}`, "!", "qtdemux", "!", "h264parse", "!", "queue", "!", "m.video_0",
    "filesrc", `location=${wav}`, "!", "wavparse", "!", "audioconvert", "!", "audioresample", "!", "audio/x-raw,rate=44100,channels=1", "!", "voaacenc", "bitrate=96000", "!", "aacparse", "!", "queue", "!", "m.audio_0"]);

  /* ---------- gif ---------- */
  const gif = join(work, "promo.gif");
  await run("python3", ["-I", join(HERE, "gif.py"), gifDir, gif, String(1000 / GIF_FPS), GIF_WIDTH]);

  copyFileSync(mp4, join(OUT, "promo.mp4"));
  copyFileSync(gif, join(OUT, "promo.gif"));
  console.log(`wrote ${join(OUT, "promo.mp4")} and ${join(OUT, "promo.gif")}`);
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
