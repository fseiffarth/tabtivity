"use strict";
/* global document, NodeFilter, SCENES, WIN, snapWin, paneOf, byText, head, I, av, LOGO, clamp, lerp, prog, easeIO, easeOut */
/* Scenes 1 onwards of the promo. promo.html holds the kit (snapWin, paneOf,
   byText, head, I, av, LOGO), the intro and the framework.

   A window scene stacks real app windows (snapshots.js) and crossfades
   between them as the cursor clicks; what the snapshots cannot hold
   (terminal output, file previews, a few cards) is drawn into them here. */

document.head.insertAdjacentHTML("beforeend", `<style>
.pr-menu-hl { background: rgba(111,79,211,.13) !important; border-radius: 6px; }
.pr-chosen { box-shadow: 0 0 0 2px var(--pr-accent) inset !important; border-radius: 8px; }
.pr-ghost { position: absolute; z-index: 40; pointer-events: none; opacity: .95; box-shadow: 0 8px 22px rgba(46,42,61,.28); border-radius: 7px; background: var(--bg-main, #fff); }
.pr-drop { position: absolute; z-index: 30; background: rgba(111,79,211,.12); border: 2px dashed rgba(111,79,211,.6); border-radius: 10px; pointer-events: none; }
.pr-float { position: absolute; z-index: 20; transform-origin: 0 0; border-radius: 12px; overflow: hidden; background: var(--bg-main, #faf9fe);
  box-shadow: 0 30px 80px rgba(0,0,0,.6), 0 0 0 1.5px rgba(255,255,255,.1); display: flex; flex-direction: column; }
.pr-float .pr-fbody { flex: 1; position: relative; }
.pr-fly { position: absolute; z-index: 30; display: flex; align-items: center; gap: 6px; background: var(--pr-accent); color: #fff; font-size: 12px; font-weight: 600; padding: 6px 11px; border-radius: 14px; box-shadow: 0 8px 22px rgba(111,79,211,.45); white-space: nowrap; }
.pr-fly svg { width: 13px; height: 13px; }
.pr-mk { position: absolute; z-index: 3; }
.pr-anchor { position: absolute; width: 2px; height: 2px; }
.pr-tick { position: absolute; width: 20px; height: 20px; border-radius: 50%; background: var(--pr-ok); color: #fff; display: grid; place-items: center; box-shadow: 0 2px 6px rgba(47,158,106,.45); z-index: 4; }
.pr-tick svg { width: 12px; height: 12px; }
.pr-tabby { position: absolute; inset: 0; padding: 26px 0 0; overflow: hidden; font-family: var(--pr-sans); color: var(--pr-ink); }
.pr-tabby .col { width: 760px; margin: 0 auto; font-size: 14.5px; line-height: 1.6; }
.pr-ububble { margin-left: auto; width: fit-content; max-width: 70%; background: var(--accent-soft, #ece6fb); border-radius: 14px; padding: 8px 14px; }
.pr-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 10px; border: 1px solid var(--pr-border); color: var(--pr-ink2); background: #fff; }
.pr-chip svg { width: 12px; height: 12px; }
.pr-speaking { position: absolute; z-index: 6; display: flex; align-items: center; gap: 7px; background: var(--pr-soft); color: var(--pr-accent); border-radius: 14px; padding: 5px 12px; font-size: 12.5px; font-weight: 600; box-shadow: 0 4px 12px rgba(111,79,211,.18); }
.pr-speaking svg { width: 14px; height: 14px; }
.pr-phone { position: absolute; width: 290px; height: 600px; border-radius: 44px; background: #0e0d12; padding: 11px; box-shadow: 0 40px 90px rgba(0,0,0,.6), 0 0 0 1.5px #3a3546; }
.pr-phone .scr { width: 100%; height: 100%; border-radius: 34px; overflow: hidden; background: #faf9fe; position: relative; color: var(--pr-ink); font-size: 11.5px; line-height: 1.45; }
.pr-phone .isl { position: absolute; top: 9px; left: 50%; margin-left: -45px; width: 90px; height: 24px; border-radius: 14px; background: #0e0d12; z-index: 3; }
.pr-pbub { max-width: 78%; padding: 7px 10px; border-radius: 13px; margin: 6px 12px; line-height: 1.45; }
.pr-pbub.a { background: #fff; border: 1px solid var(--pr-subtle); border-bottom-left-radius: 4px; }
.pr-pbub.u { background: var(--pr-accent); color: #fff; margin-left: auto; border-bottom-right-radius: 4px; }
.pr-pchip { font-size: 9.5px; padding: 0 6px; border-radius: 8px; background: #f2effa; color: var(--pr-ink2); border: 1px solid var(--pr-subtle); white-space: nowrap; }
.pr-seg { display: flex; background: #f2effa; border: 1px solid var(--pr-subtle); border-radius: 6px; padding: 1px; font-size: 10.5px; }
.pr-seg span { padding: 2px 9px; border-radius: 5px; color: var(--pr-muted); }
.pr-seg span.on { background: #fff; color: var(--pr-accent); font-weight: 600; box-shadow: 0 1px 2px rgba(46,42,61,.12); }
.pr-bullets { position: absolute; left: 136px; top: 170px; font-size: 21px; line-height: 1.5; color: #d9d4ea; }
.pr-bullets > div { display: flex; align-items: baseline; gap: 14px; margin-bottom: 14px; }
.pr-bullets > div::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--pr-gold); flex: none; transform: translateY(-2px); }
.pr-bullets b { color: #fff; font-weight: 650; }
.pr-mcard { position: absolute; left: 50%; top: 50%; width: 320px; height: 214px; margin: -88px 0 0 -160px; background: #fff; border-radius: 12px; box-shadow: 0 24px 60px rgba(0,0,0,.5); color: var(--pr-ink); overflow: hidden; }
.pr-mcard .ill { height: 150px; background: #f4f1fb; position: relative; overflow: hidden; }
.pr-mcard .cap { text-align: center; font-weight: 750; font-size: 19px; padding-top: 14px; letter-spacing: -0.01em; }
</style>`);

/* ---------- helpers ---------- */
/** A box in a window's own (unscaled) coordinates. */
function winBox(win, el) {
  const w = win.getBoundingClientRect(), r = el.getBoundingClientRect();
  return { x: (r.left - w.left) / WIN.s, y: (r.top - w.top) / WIN.s, w: r.width / WIN.s, h: r.height / WIN.s };
}
/** Stage coordinates -> a window's own coordinates. */
const toWin = (x, y) => [(x - WIN.x) / WIN.s, (y - WIN.y) / WIN.s];
/** Put markup inside a window, absolutely placed in its own coordinates. */
function addToWin(win, html, style = {}) {
  const box = document.createElement("div");
  box.innerHTML = html;
  const el = box.firstElementChild;
  Object.assign(el.style, { position: "absolute" }, style);
  win.appendChild(el);
  return el;
}
/** Replace a viewer body's content with a drawing. */
function fillBody(el, html) {
  if (!el) return null;
  el.style.position = "relative";
  el.innerHTML = `<div class="pr-fill">${html}</div>`;
  return el.firstElementChild;
}
/** Draw over everything a pane shows below `from` (an element in it), or over the whole pane. */
function cover(pane, html, from) {
  if (!pane) return null;
  const top = from ? (from.getBoundingClientRect().top - pane.getBoundingClientRect().top) / WIN.s : 0;
  const box = document.createElement("div");
  box.className = "pr-fill";
  box.style.top = top + "px";
  box.style.zIndex = 5;
  box.innerHTML = html;
  pane.appendChild(box);
  return box;
}
/** Swap text inside an element's text nodes. */
function setText(el, from, to) {
  if (!el) return;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.includes(from)) { n.nodeValue = n.nodeValue.replace(from, to); return; }
}
/** Crossfade a stack of windows: steps [[time, id], …], later ones on top. */
function seq(root, steps, t, dur = 0.3) {
  steps.forEach(([t0, id], i) => {
    const el = root.querySelector("#" + id);
    if (!el) return;
    const k = i === 0 ? 1 : easeOut(prog(t, t0, t0 + dur));
    el.style.opacity = k;
    el.style.visibility = k <= 0 ? "hidden" : "";
  });
}
const typed = (t, at, cps, text) => text.slice(0, Math.floor(clamp((t - at) * cps, 0, text.length)));
const visible = (root, sel) => [...root.querySelectorAll(sel)].find(e => e.getBoundingClientRect().width > 0) || null;
const button = (root, text) => [...root.querySelectorAll("button")].find(b => b.textContent.includes(text)) || null;
const term = html => `<div class="pr-term">${html}</div>`;

/* ---------- drawn content ---------- */
const pdfPage = title => `<div class="pr-pdfbg"><div class="pr-pdfpage"><div style="font-weight:700;font-size:14px;margin-bottom:12px">${title}</div>${[100, 96, 99, 70, 100, 94, 98, 60, 100, 97, 92, 99, 55, 100, 95, 98, 80].map(w => `<div class="pr-tline" style="width:${w}%"></div>`).join("")}</div></div>`;
const shopPreview = `<div style="position:absolute;inset:0;background:#f4f2fa;padding:22px;font-family:var(--pr-sans)"><div style="font:12px var(--pr-mono);color:#6b6486;margin-bottom:12px">localhost:5173/cart</div>
  <div style="background:#fff;border-radius:10px;padding:16px;box-shadow:0 2px 8px rgba(46,42,61,.08)"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">${["#f4c27a", "#9fd3e6", "#f2a39b", "#b9c4f2", "#a8dcc4", "#f5b48c"].map(c => `<div style="height:76px;border-radius:8px;background:${c}"></div>`).join("")}</div>
  <div style="margin-top:14px;background:#3b6fe0;color:#fff;border-radius:8px;text-align:center;padding:9px;font-weight:650;font-size:14px">Checkout · €84.50</div></div></div>`;
const lossPlot = `<div style="position:absolute;inset:0;background:#f4f2fa;display:grid;place-items:center"><div style="width:400px;height:300px;background:#fff;border-radius:8px;box-shadow:0 2px 8px rgba(46,42,61,.08);padding:14px">
  <div style="font:12px var(--pr-mono);color:#6b6486">loss · run 48119 vs 48121</div>
  <svg viewBox="0 0 300 200" style="width:372px;height:248px"><g stroke="#eee"><path d="M10 50h290M10 100h290M10 150h290"/></g><path d="M12 12 C 60 110, 120 150, 296 172" stroke="#7b6be0" stroke-width="2.2" fill="none"/><path d="M12 12 C 50 130, 120 170, 296 188" stroke="#d4544f" stroke-width="2.2" fill="none"/></svg></div></div>`;
const pill = (root, win, name) => byText(root.querySelector(win), ".project-pill", name);

/* ---------- 1 · projects ---------- */
SCENES.push({
  id: "projects", dur: 6.5, cls: "dark",
  html: head("You open projects,", "not applications.", "Click a project. Its tabs, files, windows, Git state and layout come back as one.") +
    snapWin("thesis", "pj-a") + snapWin("web-shop", "pj-b") + snapWin("hpc-sim", "pj-c"),
  init(root) {
    fillBody(root.querySelector("#pj-a .file-viewer-pdf-scroll"), pdfPage("3 Related Work"));
    fillBody(root.querySelector("#pj-b .file-viewer-body"), shopPreview);
    fillBody(root.querySelector("#pj-c .file-viewer-body"), lossPlot);
    // Gemini runs in its terminal here (its Chat view needs a session record).
    const gem = paneOf(root.querySelector("#pj-c"), 0);
    const box = cover(gem, term(`<span class="ps">compare runs 48119 and 48121</span>
<span class="ac">✦</span> Reading results/48119/loss.csv
<span class="ac">✦</span> Reading results/48121/loss.csv
<span class="ac">✦</span> Run 48121 converges faster: loss 0.323 after 20
  epochs, against 0.412.
<span class="ac">✦</span> Wrote results/loss.png

<span class="m">gemini-3-pro · ~/hpc-sim</span>`));
    if (box) box.style.bottom = "30px";
  },
  cursor: [{ at: 0, to: [700, 470] }, { at: 1.5, to: r => pill(r, "#pj-a", "web-shop"), click: true, move: 0.8 }, { at: 3.9, to: r => pill(r, "#pj-b", "hpc-sim"), click: true, move: 0.8 }, { at: 6.5, to: [820, 560], move: 1.2 }],
  update(t, root) { seq(root, [[0, "pj-a"], [1.5, "pj-b"], [3.9, "pj-c"]], t); },
});

/* ---------- 2 · new tab, any agent ---------- */
{
  const prompt = "write tests for the cart total";
  SCENES.push({
    id: "agents", dur: 6.5, cls: "dark",
    html: head("New tab.", "Any agent.", "30 agent CLIs built in, local models through Ollama, or any CLI you add yourself.") +
      snapWin("newtab", "ag-a") + snapWin("opencode", "ag-b"),
    init(root) {
      const win = root.querySelector("#ag-a");
      const menu = win.querySelector(".tab-new-menu");
      const plus = win.querySelector(".tab-new-btn");
      if (menu && plus) {
        const p = winBox(win, plus);
        Object.assign(menu.style, { left: p.x - 8 + "px", top: p.y + p.h + 4 + "px", maxHeight: 720 - (p.y + p.h + 16) + "px", overflow: "hidden" });
        menu.dataset.in = "1.0"; menu.dataset.fx = "down"; menu.dataset.sfx = "pop";
        // The local model row, as the menu shows it once a model is chosen.
        const hint = menu.querySelector(".tab-new-menu-hint");
        const codex = byText(menu, ".tab-new-menu-item", "Codex");
        if (hint && codex) {
          const row = codex.cloneNode(true);
          setText(row, "Codex", "OpenCode");
          setText(row, "Ctrl+2", "qwen3-coder:30b");
          row.id = "ag-local";
          hint.replaceWith(row);
        }
      }
      const b = root.querySelector("#ag-b");
      const kids = [...b.querySelectorAll(".pane-layer .terminal-reader-turns > *")].filter(e => e.getBoundingClientRect().width > 0);
      kids.slice(1).forEach((e, i) => { e.dataset.in = i === 0 ? "4.55" : "5.3"; if (i === 1) e.dataset.sfx = "ding"; });
    },
    cursor: [{ at: 0, to: [640, 460] }, { at: 0.95, to: "#ag-a .tab-new-btn", click: true, move: 0.75 },
      { at: 2.0, to: r => byText(r.querySelector("#ag-a .tab-new-menu"), ".tab-new-menu-item", "Google Gemini"), move: 0.6 },
      { at: 2.9, to: "#ag-local", click: true, move: 0.7 }, { at: 3.3, to: r => visible(r, "#ag-b textarea"), click: true, move: 0.35, dx: -120 },
      { at: 4.5, to: r => visible(r, "#ag-b .terminal-reader-input button:last-child"), click: true, move: 0.5 }, { at: 6.5, to: [760, 560], move: 1.0 }],
    types: [{ id: "agp", text: prompt, at: 3.4, cps: 28 }],
    update(t, root) {
      const menu = root.querySelector("#ag-a .tab-new-menu");
      if (menu) {
        byText(menu, ".tab-new-menu-item", "Google Gemini")?.classList.toggle("pr-menu-hl", t >= 1.9 && t < 2.5);
        root.querySelector("#ag-local")?.classList.toggle("pr-menu-hl", t >= 2.55 && t < 3.0);
      }
      const ta = visible(root, "#ag-b textarea");
      if (ta) ta.value = t < 4.5 ? typed(t, 3.4, 28, prompt) : "";
      seq(root, [[0, "ag-a"], [3.0, "ag-b"]], t);
    },
  });
}

/* ---------- 3 · the Chat view ---------- */
{
  const follow = "round in one place: use formatPrice()";
  SCENES.push({
    id: "chat", dur: 6.5, cls: "dark",
    html: head("Read it", "like a page.", "Flip an agent tab to Chat: the live session reads like a page, and the composer takes files and dictation.") +
      snapWin("chat", "ch"),
    init(root) {
      const win = root.querySelector("#ch");
      const pane = paneOf(win, 0);
      const reader = visible(win, ".pane-layer .terminal-reader");
      const box = cover(pane, term(`<span class="m">╭────────────────────────────────────────────────────────╮</span>
<span class="m">│</span> <span class="ps">why does checkout show €84.49?</span>
<span class="m">╰────────────────────────────────────────────────────────╯</span>
<span class="ac">●</span> Read(src/cart/total.ts)
<span class="ac">●</span> Prices are summed as floats, so one cent gets lost on the way.
  <span class="m">⎿  Update(src/cart/total.ts)  +3 −1</span>
<span class="ac">●</span> Sum whole cents and divide once. The 12 cart tests pass.

<span class="m">  ✻ Thinking… (esc to interrupt)</span>`), reader);
      if (box) { box.dataset.out = "1.05"; box.dataset.fx = "fade"; }
    },
    cursor: [{ at: 0, to: [600, 470] }, { at: 1.0, to: "#ch .reader-view-flip", click: true, move: 0.8 },
      { at: 3.45, to: r => visible(r, "#ch textarea"), click: true, move: 0.9, dx: -200 }, { at: 6.5, to: [700, 600], move: 1.0 }],
    types: [{ id: "chf", text: follow, at: 3.6, cps: 30 }],
    update(t, root) {
      const words = root.querySelectorAll("#ch .reader-view-flip-word");
      if (words.length >= 2) { words[0].classList.toggle("current", t >= 1.0); words[1].classList.toggle("current", t < 1.0); }
      const ta = visible(root, "#ch textarea");
      if (ta) ta.value = typed(t, 3.6, 30, follow);
    },
  });
}

/* ---------- 4 · split it, pop it out ---------- */
SCENES.push({
  id: "split", dur: 5.5, cls: "dark",
  html: head("Split it.", "Pop it out.", "Drop a tab on an edge to split. Pop a subwindow out into its own window; it parks with its project.") +
    snapWin("split1", "sp-a") + snapWin("split2", "sp-b") + snapWin("split1", "sp-c") + `<div class="pr-float" id="sp-float" style="opacity:0"></div>`,
  init(root) {
    const a = root.querySelector("#sp-a"), b = root.querySelector("#sp-b"), c = root.querySelector("#sp-c");
    fillBody(b.querySelector(".file-viewer-pdf-scroll"), pdfPage("4 Results"));
    const tab = byText(a, ".tab", "main.pdf");
    const back = byText(c, ".tab", "main.pdf");
    if (back) back.style.display = "none";
    if (tab) {
      this.tab = tab;
      const g = tab.cloneNode(true);
      g.classList.add("active");
      this.ghost = addToWin(a, `<div class="pr-ghost"></div>`, { left: "0px", top: "0px" });
      this.ghost.appendChild(g);
    }
    const center = a.querySelector(".center-panel");
    if (center) {
      const r = winBox(a, center);
      this.drop = addToWin(a, `<div class="pr-drop"></div>`, { left: r.x + r.w / 2 + 6 + "px", top: r.y + 38 + "px", width: r.w / 2 - 12 + "px", height: r.h - 44 + "px", opacity: 0 });
    }
    // The popped-out window: the right subwindow's own tab bar over the page.
    const sub = b.querySelectorAll(".subwindow")[1];
    const float = root.querySelector("#sp-float");
    if (sub) {
      const r = winBox(b, sub);
      this.from = { x: WIN.x + r.x * WIN.s, y: WIN.y + r.y * WIN.s, w: r.w, h: r.h };
      const bar = sub.querySelector(".tab-bar").cloneNode(true);
      bar.querySelector(".tab-popout-btn")?.remove();
      float.appendChild(bar);
      float.insertAdjacentHTML("beforeend", `<div class="pr-fbody">${pdfPage("4 Results")}</div>`);
    }
    this.to = { x: 800, y: 196, w: 540, h: 560 };
  },
  cursor: [{ at: 0, to: [520, 420] }, { at: 0.7, to: r => byText(r.querySelector("#sp-a"), ".tab", "main.pdf"), move: 0.6 }, { at: 1.9, to: [880, 420], move: 1.1 },
    { at: 2.7, to: r => r.querySelectorAll("#sp-b .tab-popout-btn")[1], click: true, move: 0.6 }, { at: 5.5, to: [1060, 400], move: 1.4 }],
  sfx: [{ at: 1.95, kind: "pop" }, { at: 2.8, kind: "whoosh" }],
  update(t, root, api) {
    const dragging = t >= 0.75 && t < 1.95;
    const c = api.cursorAt(t);
    if (this.ghost) {
      const [x, y] = toWin(c.x, c.y);
      this.ghost.style.opacity = dragging ? 1 : 0;
      this.ghost.style.transform = `translate(${x + 8}px, ${y + 10}px)`;
      this.tab.style.opacity = dragging ? 0.35 : 1;
    }
    if (this.drop) this.drop.style.opacity = dragging ? clamp((c.x - 720) / 100) : 0;
    seq(root, [[0, "sp-a"], [1.95, "sp-b"], [2.8, "sp-c"]], t);
    const float = root.querySelector("#sp-float");
    if (this.from) {
      const p = easeIO(prog(t, 2.8, 4.0));
      const a = this.from, b = this.to;
      const w = lerp(a.w, b.w, p), h = lerp(a.h, b.h, p);
      Object.assign(float.style, { opacity: t >= 2.8 ? 1 : 0, left: lerp(a.x, b.x, p) + "px", top: lerp(a.y, b.y, p) + "px", width: w + "px", height: h + "px", transform: `scale(${WIN.s})` });
    }
  },
});

/* ---------- 5 · files and Git ---------- */
SCENES.push({
  id: "git", dur: 5.5, cls: "dark",
  html: head("Files and Git,", "one panel.", "Changes, branches, worktrees and history beside your tabs. The status bar keeps the count.") +
    snapWin("chat", "gt-a") + snapWin("git", "gt-b") + snapWin("git3", "gt-c"),
  cursor: [{ at: 0, to: [560, 460] }, { at: 0.8, to: '#gt-a [aria-label="Show the Git panel"]', click: true, move: 0.7 },
    { at: 2.0, to: '#gt-b [data-scope="unstaged"] > .sp-head', click: true, move: 0.8 },
    { at: 3.0, to: '#gt-c .git-change-row[title="src/cart/total.ts"]', move: 0.6 },
    { at: 4.3, to: r => r.querySelector("#gt-c .git-history-row, #gt-c [class*=git-history] [class*=row]") || [900, 560], move: 0.8 }, { at: 5.5, to: [700, 600], move: 0.9 }],
  update(t, root) {
    seq(root, [[0, "gt-a"], [0.8, "gt-b"], [2.0, "gt-c"]], t);
    root.querySelector('#gt-c .git-change-row[title="src/cart/total.ts"]')?.classList.toggle("pr-menu-hl", t >= 3.0 && t < 4.1);
  },
});

/* ---------- 6 · remote run ---------- */
{
  const code = [
    '<span class="k">import</span> torch', '<span class="k">from</span> model <span class="k">import</span> Net', '<span class="k">from</span> data <span class="k">import</span> loaders', "",
    'device = <span class="s">"cuda"</span> <span class="k">if</span> torch.cuda.<span class="f">is_available</span>() <span class="k">else</span> <span class="s">"cpu"</span>',
    'model = <span class="f">Net</span>().<span class="f">to</span>(device)', 'train, val = <span class="f">loaders</span>(batch_size=<span class="s">64</span>)', "",
    '<span class="k">def</span> <span class="f">main</span>():', '    <span class="k">for</span> epoch <span class="k">in</span> <span class="f">range</span>(<span class="s">1</span>, <span class="s">21</span>):',
    '        loss = model.<span class="f">fit</span>(train)', '        <span class="f">print</span>(<span class="s">f"epoch {epoch}/20  loss {loss:.3f}"</span>)',
    '    torch.<span class="f">save</span>(model.<span class="f">state_dict</span>(), <span class="s">"results/net.pt"</span>)', "",
    '<span class="k">if</span> __name__ == <span class="s">"__main__"</span>:', '    <span class="f">main</span>()'];
  const losses = [1.924, 1.402, 1.118, 0.951, 0.838, 0.760, 0.701, 0.655, 0.617, 0.586, 0.561, 0.540, 0.521, 0.503, 0.488];
  const cloud = I("cloud");
  SCENES.push({
    id: "remote", dur: 6, cls: "dark",
    html: head("Work from home.", "Run on the office GPU.", "Pick the machine next to Run. The script runs there and its output streams back to your tab.") +
      snapWin("remote", "rm"),
    init(root) {
      const win = root.querySelector("#rm");
      fillBody(win.querySelector(".file-viewer-body"), `<div class="pr-code">${code.map((l, i) => `<span class="n">${i + 1}</span>${l}`).join("\n")}</div>`);
      const run = win.querySelector(".file-viewer-run-controls");
      if (run) {
        // The machine picker beside Run, in the app's own markup (RunHostPicker).
        run.insertAdjacentHTML("beforebegin", `<button type="button" class="side-panel-run-host" id="rm-host"><span aria-hidden="true">${cloud}</span><span class="run-host-label">Run: office</span></button>`);
        const h = winBox(win, win.querySelector("#rm-host"));
        addToWin(win, `<div class="tab-new-menu context-menu-portal" data-in="0.75" data-out="1.75" data-fx="down" data-sfx="pop">
          <button class="tab-new-menu-item tab-menu-back"><span class="tab-new-menu-dot">‹</span>Run on machine</button>
          <button class="tab-new-menu-item"><span class="tab-new-menu-dot tab-new-menu-dot--accent">${cloud}</span>Primary (office)</button>
          <button class="tab-new-menu-item" id="rm-gpu"><span class="tab-new-menu-dot tab-new-menu-dot--accent">${cloud}</span>gpu-box</button></div>`,
        { left: h.x + "px", top: h.y + h.h + 4 + "px", width: "230px", zIndex: 50 });
      }
      cover(paneOf(win, 1), term(`<span class="m" data-in="2.3">$ python train.py</span>
<span class="m" data-in="2.5">on gpu-box · over SSH</span>
<span class="ac" data-in="2.8">device: cuda · NVIDIA RTX A6000</span>
${losses.map((l, i) => `<span data-in="${(3.05 + i * 0.18).toFixed(2)}" data-fx="fade">epoch ${String(i + 1).padStart(2)}/20  loss <span class="${i > 9 ? "ok" : ""}">${l.toFixed(3)}</span></span>`).join("\n")}`));
    },
    cursor: [{ at: 0, to: [520, 450] }, { at: 0.7, to: "#rm-host", click: true, move: 0.7 }, { at: 1.6, to: "#rm-gpu", click: true, move: 0.55 },
      { at: 2.2, to: "#rm .file-viewer-run-controls button", click: true, move: 0.45 }, { at: 6, to: [560, 600], move: 1.4 }],
    update(t, root) {
      const lab = root.querySelector("#rm-host .run-host-label");
      if (lab) lab.textContent = t >= 1.6 ? "Run: gpu-box" : "Run: office";
      root.querySelector("#rm-gpu")?.classList.toggle("pr-menu-hl", t >= 1.25 && t < 1.75);
    },
  });
}

/* ---------- 7 · agents that talk to each other ---------- */
SCENES.push({
  id: "talk", dur: 6.5, cls: "dark",
  html: head("Agents that", "talk to each other.", "Agent tabs in a project message each other and claim files. The Board shows it all, and you can post too.") +
    snapWin("talk", "tk-a") + snapWin("board", "tk-b") +
    `<div class="pr-fly" id="fly1" style="opacity:0">${I("msg")}Claude → Codex</div><div class="pr-fly" id="fly2" style="opacity:0;background:#2e2a3d">${I("msg")}Codex → Claude</div>`,
  init(root) {
    const win = root.querySelector("#tk-a");
    const left = paneOf(win, 0), right = paneOf(win, 1);
    [...(left?.querySelectorAll(".terminal-reader-turns > *") || [])].slice(2).forEach(e => { e.dataset.in = "0.4"; });
    [...(right?.querySelectorAll(".terminal-reader-turns > *") || [])].slice(2).forEach(e => { e.dataset.in = "2.2"; e.dataset.sfx = "pop"; });
  },
  cursor: [{ at: 0, to: [640, 640] }, { at: 4.3, to: "#tk-a .cockpit-indicator-btn", click: true, move: 1.0 }, { at: 6.5, to: [900, 560], move: 1.6 }],
  sfx: [{ at: 1.0, kind: "whoosh" }, { at: 3.1, kind: "whoosh" }],
  update(t, root) {
    const f = (el, a, b, x0, x1, y) => {
      const p = prog(t, a, b), e = easeIO(p);
      el.style.opacity = p > 0 && p < 1 ? 1 : 0;
      el.style.transform = `translate(${lerp(x0, x1, e)}px, ${y - 50 * Math.sin(Math.PI * e)}px)`;
    };
    f(root.querySelector("#fly1"), 1.0, 1.8, 240, 640, 300);
    f(root.querySelector("#fly2"), 3.1, 3.9, 640, 240, 360);
    seq(root, [[0, "tk-a"], [4.45, "tk-b"]], t);
  },
});

/* ---------- 8 · mark up the PDF ---------- */
SCENES.push({
  id: "markup", dur: 6, cls: "dark",
  html: head("Mark up the PDF.", "The agent edits.", "Draw on the page and send the marks to an agent. It works through each one and ticks it off.") +
    snapWin("markup", "mk"),
  init(root) {
    const win = root.querySelector("#mk");
    fillBody(win.querySelector(".file-viewer-pdf-scroll"), `<div class="pr-pdfbg"><div class="pr-pdfpage" id="mk-page">
      <div style="font-weight:700;font-size:15px;margin-bottom:12px">4 Results</div>
      ${[100, 96, 99, 82].map(w => `<div class="pr-tline" style="width:${w}%"></div>`).join("")}
      <div class="pr-tline" id="mk-struck" style="width:88%"></div>
      ${[100, 94].map(w => `<div class="pr-tline" style="width:${w}%"></div>`).join("")}
      <div style="margin:16px auto 6px;width:200px;height:104px;display:flex;align-items:flex-end;gap:10px;padding:0 14px;border-bottom:1.5px solid #bbb">${[40, 62, 50, 78, 70, 92].map(h => `<div style="flex:1;height:${h}%;background:#9b8ae6;border-radius:2px 2px 0 0"></div>`).join("")}</div>
      <div style="font-size:9.5px;color:#888;text-align:center;margin-bottom:8px">Figure 3: Throughput per configuration</div>
      ${[100, 97, 91, 99, 70].map(w => `<div class="pr-tline" style="width:${w}%"></div>`).join("")}
      <svg class="pr-mk" style="left:22px;top:0;width:300px;height:420px;overflow:visible" viewBox="0 0 300 420">
        <path id="mk-strike" d="M6 118 L262 114" stroke="#d4544f" stroke-width="2.8" fill="none" stroke-linecap="round" pathLength="1"/>
        <ellipse id="mk-circ" cx="140" cy="206" rx="128" ry="70" stroke="#3b6fe0" stroke-width="2.6" fill="none" pathLength="1" transform="rotate(-3 140 206)"/>
      </svg>
      <span class="pr-anchor" id="mk-a1" style="left:28px;top:118px"></span><span class="pr-anchor" id="mk-a2" style="left:284px;top:114px"></span>
      <span class="pr-anchor" id="mk-a3" style="left:290px;top:200px"></span><span class="pr-anchor" id="mk-a4" style="left:250px;top:300px"></span>
      <div class="pr-mk" data-in="2.3" data-fx="scale" style="left:226px;top:292px;width:120px;background:#fff4c9;border:1px solid #e9cf74;border-radius:5px;padding:5px 7px;font-size:10.5px;color:#5b4a12;box-shadow:0 3px 8px rgba(0,0,0,.12)"><span data-type="mknote">&#8203;</span></div>
      <div class="pr-tick" data-in="4.55" data-fx="scale" data-sfx="pop" style="left:292px;top:104px">${I("check")}</div>
      <div class="pr-tick" data-in="5.0" data-fx="scale" data-sfx="pop" style="left:284px;top:150px">${I("check")}</div>
      <div class="pr-tick" data-in="5.45" data-fx="scale" data-sfx="ding" style="left:330px;top:286px">${I("check")}</div>
    </div>
    <div class="pr-card" data-in="2.7" data-fx="rise" style="left:14px;right:14px;bottom:22px;display:flex;align-items:center;justify-content:center;gap:10px;padding:8px 10px 8px 14px;white-space:nowrap">
      <b>3 marks</b><span style="color:var(--pr-muted)">Send to</span>${av("Claude")}<span>Claude</span><span class="pr-btn okb" id="mk-send">Send</span></div></div>`);
    const right = paneOf(win, 1);
    const kids = [...(right?.querySelectorAll(".terminal-reader-turns > *") || [])];
    kids.slice(1).forEach((e, i) => { e.dataset.in = i === 0 ? "3.3" : "4.2"; if (i === 0) e.dataset.sfx = "pop"; });
  },
  cursor: [{ at: 0, to: [420, 330] }, { at: 0.5, to: "#mk-a1", move: 0.5 }, { at: 1.2, to: "#mk-a2", move: 0.7 }, { at: 1.4, to: "#mk-a3", move: 0.2 },
    { at: 2.15, to: "#mk-a3", move: 0.1 }, { at: 2.3, to: "#mk-a4", move: 0.15 }, { at: 3.15, to: "#mk-send", click: true, move: 0.7 }, { at: 6, to: [640, 600], move: 1.4 }],
  types: [{ id: "mknote", text: "cite Smith et al. here", at: 2.45, cps: 28, hold: 0.1 }],
  update(t, root) {
    const st = root.querySelector("#mk-strike"), ci = root.querySelector("#mk-circ");
    if (!st) return;
    st.style.strokeDasharray = 1; st.style.strokeDashoffset = 1 - prog(t, 0.55, 1.2);
    ci.style.strokeDasharray = 1; ci.style.strokeDashoffset = 1 - easeIO(prog(t, 1.4, 2.15));
    const gone = prog(t, 4.6, 5.0);
    root.querySelector("#mk-struck").style.opacity = 1 - gone * 0.8;
    st.style.opacity = 1 - gone * 0.6;
  },
});

/* ---------- 9 · the cockpit ---------- */
SCENES.push({
  id: "cockpit", dur: 6.5, cls: "dark",
  html: head("Everything waiting,", "in one place.", "The cockpit lists every agent in every project: who is working, who is asking, and what they ask.") +
    snapWin("web-shop", "ck-a") + snapWin("cockpit", "ck-b"),
  init(root) {
    fillBody(root.querySelector("#ck-a .file-viewer-body"), shopPreview);
    // The detail's chat sits at its newest turn, as the app keeps it.
    root.querySelectorAll("#ck-b .cockpit-now-detail .terminal-reader-stream, #ck-b .cockpit-now-detail .terminal-reader-list").forEach(e => { e.scrollTop = e.scrollHeight; });
  },
  cursor: [{ at: 0, to: [640, 450] }, { at: 0.7, to: "#ck-a .cockpit-indicator-btn", click: true, move: 0.7 },
    { at: 2.2, to: r => visible(r, "#ck-b .cockpit-rail-pick"), click: true, move: 0.9 },
    { at: 3.5, to: r => visible(r, "#ck-b .cockpit-now-detail .terminal-reader-option"), click: true, move: 0.8 }, { at: 6.5, to: [900, 620], move: 1.4 }],
  sfx: [{ at: 0.8, kind: "swish" }],
  update(t, root) {
    seq(root, [[0, "ck-a"], [0.75, "ck-b"]], t);
    const opts = [...root.querySelectorAll("#ck-b .cockpit-now-detail .terminal-reader-option")];
    opts.forEach((o, i) => {
      o.classList.toggle("pr-menu-hl", i === 0 && t >= 3.1 && t < 3.6);
      o.classList.toggle("pr-chosen", i === 0 && t >= 3.6);
      o.style.opacity = i > 0 && t >= 3.6 ? 0.45 : "";
    });
    const group = root.querySelector("#ck-b .cockpit-rail-group");
    if (group) group.style.opacity = 1 - prog(t, 3.8, 4.1);
    const count = root.querySelector("#ck-b .cockpit-rail .cockpit-count");
    if (count) count.textContent = t >= 3.8 ? "4" : "5";
  },
});

/* ---------- 10 · Tabby and voice ---------- */
{
  const words = "add a dark mode switch to the header … go on".split(" ");
  SCENES.push({
    id: "voice", dur: 6.5, cls: "dark",
    html: head("Ask Tabby.", "Talk to your agents.", "Tabby answers from the help and the web. Dictation and read-aloud run on your own computer.") +
      snapWin("tabby", "vc-a") + snapWin("voice", "vc-b"),
    init(root) {
      const a = root.querySelector("#vc-a");
      const start = a.querySelector(".assistant-start");
      if (start) {
        start.style.display = "none";
        start.insertAdjacentHTML("afterend", `<div class="pr-tabby"><div class="col">
          <div class="pr-ububble">How do I run a project on my cluster?</div>
          <div data-in="0.55" style="margin-top:14px"><span data-type="tbans">&#8203;</span></div>
          <div data-in="2.3" style="display:flex;gap:8px;margin-top:14px"><span class="pr-chip">${I("book")}Help · Remote machines</span><span class="pr-chip">${I("globe")}slurm.schedmd.com</span></div>
          <div data-in="2.55" style="margin-top:12px;color:var(--pr-muted);font-size:12.5px">Tabby can search the web and read the help. It cannot see your files.</div></div></div>`);
      }
      // The dictated prompt joins the chat as the next turn.
      const b = root.querySelector("#vc-b");
      const turns = visible(b, ".pane-layer .terminal-reader-turns");
      const user = turns?.querySelector(".terminal-reader-turn.user");
      if (user) {
        const next = user.cloneNode(true);
        setText(next, "add a cart total to checkout", "add a dark mode switch to the header");
        setText(next, "14:02", "14:32");
        next.dataset.in = "5.05"; next.dataset.sfx = "pop";
        turns.appendChild(next);
      }
      const comp = visible(b, ".pane-layer .terminal-reader-composer");
      if (comp) {
        const r = winBox(b, comp);
        addToWin(b, `<div class="pr-speaking" data-in="5.75">${I("speaker")}Reading aloud<span class="pr-wave" id="vc-wave">${"<i></i>".repeat(7)}</span></div>`, { left: r.x + 40 + "px", top: r.y - 40 + "px" });
      }
    },
    cursor: [{ at: 0, to: [700, 500] }, { at: 2.9, to: '#vc-a .subwindow-hide[title="Close"]', click: true, move: 0.8 },
      { at: 3.4, to: r => visible(r, "#vc-b .terminal-reader-mic"), click: true, move: 0.5 }, { at: 6.5, to: [700, 600], move: 1.4 }],
    types: [{ id: "tbans", text: "Add the cluster under Remote machines, then pick it as the project's run host. Run sends jobs through SLURM and brings their output back to your tab.", at: 0.6, cps: 110, hold: 0 }],
    sfx: [{ at: 2.95, kind: "swish" }, { at: 4.95, kind: "pop" }],
    update(t, root) {
      seq(root, [[0, "vc-a"], [3.0, "vc-b"]], t);
      const ta = visible(root, "#vc-b textarea");
      const n = Math.floor(clamp((t - 3.75) / 0.13, 0, words.length));
      if (ta) ta.value = t >= 5.0 || !n ? "" : words.slice(0, n).join(" ");
      const mic = visible(root, "#vc-b .terminal-reader-mic");
      const on = t >= 3.4 && t < 4.95;
      if (mic) { mic.style.background = on ? "var(--pr-bad)" : ""; mic.style.color = on ? "#fff" : ""; mic.style.borderRadius = "50%"; }
      const read = button(root.querySelector("#vc-b"), "Read aloud");
      if (read) read.setAttribute("aria-pressed", t >= 5.7 ? "true" : "false");
      root.querySelectorAll("#vc-wave i").forEach((b, i) => { b.style.height = (3 + 11 * Math.abs(Math.sin(t * 9 + i * 1.7))) + "px"; });
    },
  });
}

/* ---------- 11 · the phone ---------- */
SCENES.push({
  id: "phone", dur: 6.5, cls: "dark",
  html: `<div class="pr-head">Every agent, <b>in your pocket.</b></div>
    <div class="pr-bullets">
      <div data-in="0.3" data-fx="left"><span>Every agent tab on your <b>phone</b> or <b>iPad</b>.</span></div>
      <div data-in="1.1" data-fx="left"><span>A <b>chat view</b> of the live session.</span></div>
      <div data-in="1.9" data-fx="left"><span><b>Dictate</b> a prompt. Say “go on” to send.</span></div>
      <div data-in="3.1" data-fx="left"><span>Files the agent sends <b>land in the chat</b>.</span></div>
      <div data-in="4.4" data-fx="left"><span>Over your own <b>Tailscale</b>. No vendor server.</span></div>
    </div>
    <div class="pr-phone" style="left:860px;top:86px" data-in="0" data-fx="fade"><div class="scr"><div class="isl"></div>
      <div style="display:flex;justify-content:space-between;padding:12px 22px 0;font-size:10.5px;font-weight:650"><span>14:32</span><span>5G ▮▮▮</span></div>
      <div style="display:flex;align-items:center;gap:7px;padding:18px 14px 9px;border-bottom:1px solid var(--pr-subtle)"><span style="color:var(--pr-accent);font-size:16px">‹</span>${av("Claude")}<b>Claude</b><span class="pr-pchip">hpc-sim</span>
        <span class="pr-seg" style="margin-left:auto"><span class="on">Chat</span><span>Terminal</span></span></div>
      <div style="position:absolute;left:0;right:0;top:92px;bottom:70px;overflow:hidden"><div style="position:absolute;left:0;right:0;bottom:0">
        <div class="pr-pbub a">Training finished: loss 0.323 after 20 epochs.</div>
        <div class="pr-pbub u" data-in="2.75" data-sfx="pop">send me the loss plot</div>
        <div class="pr-pbub a" data-in="3.5" data-sfx="pop" style="padding:6px"><div style="background:#f6f4fc;border-radius:8px;height:96px;display:grid;place-items:center"><svg viewBox="0 0 200 90" style="width:180px"><path d="M6 8 C 40 60, 90 74, 196 80" stroke="#7b6be0" stroke-width="2.4" fill="none"/><path d="M6 8 C 34 70, 90 84, 196 86" stroke="#d4544f" stroke-width="2.4" fill="none"/></svg></div>
          <div style="font-size:10px;color:var(--pr-muted);padding:4px 4px 0">loss.png · 64 KB</div></div>
        <div class="pr-pbub a" data-in="4.0">Here is the plot. Run 48121 converges 18% faster.</div>
        <div data-in="4.6" style="margin:2px 12px 8px;display:inline-flex;align-items:center;gap:6px;color:var(--pr-accent);font-size:10.5px;font-weight:600">${I("speaker", 'style="width:12px;height:12px"')}Reading aloud <span class="pr-wave" id="pw">${"<i></i>".repeat(6)}</span></div>
      </div></div>
      <div style="position:absolute;left:10px;right:10px;bottom:16px;display:flex;align-items:center;gap:8px;background:#fff;border:1px solid var(--pr-border);border-radius:20px;padding:6px 6px 6px 12px">
        <span style="flex:1;color:var(--pr-faint)"><span data-type="pd" style="color:var(--pr-ink)">&#8203;</span></span>
        <span id="pmic" style="width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--pr-accent);color:#fff">${I("mic", 'style="width:14px;height:14px"')}</span></div>
    </div></div>`,
  types: [{ id: "pd", text: "send me the loss plot … go on", at: 1.9, cps: 18, hold: 0 }],
  update(t, root) {
    const k = easeOut(prog(t, 0, 0.6));
    root.querySelector(".pr-phone").style.transform = `translateY(${(1 - k) * 40}px)`;
    if (t >= 2.7) root.querySelector('[data-type="pd"]').textContent = "\u200b";
    const on = t >= 1.8 && t < 2.7;
    root.querySelector("#pmic").style.background = on ? "var(--pr-bad)" : "var(--pr-accent)";
    root.querySelectorAll("#pw i").forEach((b, i) => { b.style.height = (3 + 9 * Math.abs(Math.sin(t * 9 + i * 1.3))) + "px"; });
  },
});

/* ---------- 12 · mail, calendar, to-dos ---------- */
SCENES.push({
  id: "mail", dur: 6, cls: "dark",
  html: head("Mail, calendar, to-dos.", "Just ask.", "The agent proposes, you approve. Mail is stored encrypted on your computer.") +
    snapWin("calendar", "ml"),
  init(root) {
    const win = root.querySelector("#ml");
    const appr = [...win.querySelectorAll("button")].find(b => b.textContent.includes("Approvals") && b.getBoundingClientRect().width > 0);
    if (appr) {
      appr.id = "ml-appr";
      const r = winBox(win, appr);
      addToWin(win, `<div class="pr-card" data-in="1.0" data-out="3.6" data-fx="down" data-sfx="pop" style="width:330px;padding:12px">
        <div style="font-size:10.5px;font-weight:700;letter-spacing:.07em;color:var(--pr-faint);margin-bottom:8px">FROM CLAUDE · READ 1 MAIL FROM ANNA</div>
        <div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--pr-subtle)">${I("cal", 'style="width:15px;height:15px;color:var(--pr-accent)"')}<div><b>Call with Anna</b><div style="font-size:11.5px;color:var(--pr-muted)">Thu 17 · 14:00–14:30 · video link from her mail</div></div></div>
        <div style="display:flex;align-items:center;gap:8px;padding:6px 0">${I("todo", 'style="width:15px;height:15px;color:var(--pr-accent)"')}<div><b>Prepare slides for Anna</b><div style="font-size:11.5px;color:var(--pr-muted)">due Thu 17 · 13:30</div></div></div>
        <div style="display:flex;gap:8px;margin-top:8px"><span class="pr-btn okb" id="ml-ok" style="flex:1">Approve both</span><span class="pr-btn">Reject</span></div></div>`,
      { left: r.x + r.w - 330 + "px", top: r.y + r.h + 6 + "px", zIndex: 5000 });
    }
    const bar = byText(win, ".cal-month-bar", "16:00");
    if (bar) {
      const ev = bar.cloneNode(true);
      setText(ev, "16:00", "14:00");
      setText(ev, "Seminar talk", "Call with Anna");
      ev.dataset.in = "3.75"; ev.dataset.fx = "scale"; ev.dataset.sfx = "pop";
      ev.title = "Call with Anna";
      ev.style.color = "rgb(124, 92, 255)";
      // The new event takes the talk's row; the talk moves down one.
      bar.style.top = "calc(var(--cal-daynum-h) + 2 * var(--cal-bar-h))";
      bar.before(ev);
    }
    addToWin(win, `<div class="pr-card" data-in="4.5" data-fx="rise" data-sfx="ding" style="width:300px;padding:12px 14px">
      <div style="font-size:10.5px;font-weight:700;letter-spacing:.07em;color:var(--pr-warn)">REMINDER · IN 10 MIN</div><div style="font-weight:700;margin:4px 0 9px">Call with Anna · 14:00</div>
      <div style="display:flex;gap:6px"><span class="pr-btn pri">Join call</span><span class="pr-btn">Snooze 5 min</span><span class="pr-btn">Dismiss</span></div></div>`, { right: "26px", bottom: "48px", zIndex: 5000 });
  },
  cursor: [{ at: 0, to: [600, 470] }, { at: 0.8, to: "#ml-appr", click: true, move: 0.8 }, { at: 3.45, to: "#ml-ok", click: true, move: 0.9 }, { at: 6, to: [700, 560], move: 1.6 }],
});

/* ---------- 13 · and a lot more ---------- */
{
  const ill = [
    c => `<svg viewBox="0 0 320 150" style="position:absolute;inset:0"><path d="M30 120 L90 80 L140 96 L200 40 L290 60" stroke="${c}" stroke-width="5" fill="none" stroke-linecap="round"/>${[30, 90, 140, 200, 290].map((x, i) => `<rect x="${x - 12}" y="${[120, 80, 96, 40, 60][i] + 10}" width="24" height="${140 - [120, 80, 96, 40, 60][i] - 10}" fill="${c}" opacity=".18"/>`).join("")}</svg>`,
    c => `<div style="position:absolute;left:40px;top:24px;right:40px;bottom:0;background:#fff;border-radius:8px 8px 0 0;box-shadow:0 4px 14px rgba(0,0,0,.1);padding:14px">${[80, 55, 70, 40].map((w, i) => `<div style="height:9px;margin:9px 0;border-radius:4px;width:${w}%;background:${i % 2 ? "#ddd8ec" : c}"></div>`).join("")}</div>`,
    c => `<div style="position:absolute;inset:22px 30px;display:grid;grid-template-columns:repeat(5,1fr);gap:6px">${Array.from({ length: 15 }, (_, i) => `<div style="border-radius:4px;background:${[3, 7, 11].includes(i) ? c : "#e4dff3"}"></div>`).join("")}</div>`,
    c => `<div style="position:absolute;left:34px;right:34px;top:24px;bottom:0;background:#2e2a3d;border-radius:8px 8px 0 0;padding:12px;font:11px var(--pr-mono);color:#cfc8ea;white-space:pre">$ <span style="color:${c}">●</span> running…\n  ▮▮▮▮▮▮▮▯▯▯ 70%</div>`,
    c => `<div style="position:absolute;inset:26px 50px;display:flex;gap:12px">${[0, 1, 2].map(i => `<div style="flex:1;border-radius:8px;background:#fff;box-shadow:0 3px 10px rgba(0,0,0,.08);border-top:5px solid ${i === 1 ? c : "#d8d2ea"}"></div>`).join("")}</div>`,
    c => `<svg viewBox="0 0 320 150" style="position:absolute;inset:0"><circle cx="160" cy="78" r="46" fill="none" stroke="#e4dff3" stroke-width="16"/><circle cx="160" cy="78" r="46" fill="none" stroke="${c}" stroke-width="16" stroke-dasharray="190 300" transform="rotate(-90 160 78)"/></svg>`,
  ];
  const cols = ["#6f4fd3", "#d9774b", "#2f9e6a", "#3b6fe0", "#d4544f", "#d9932b"];
  const items = ["Boxes", "Checkpoints", "Scheduled prompts", "SLURM jobs", "Containers & VMs", "Window parking", "Time tracking", "Daily recap", "Python debugger", "TeX workspace", "Slide presenter", "Print manager", "Reading-mode browser", "Session resume", "Agent fence", "Keyboard steering", "Remote sync", "Publish to GitHub", "OpenPGP mail", "Prompt history", "MCP tools", "Model queue", "Copilot autocomplete", "Usage meters", "To-do board", "Diff notes"];
  const TOTAL = 40;
  const per = 0.19, start = 0.5;
  SCENES.push({
    id: "more", dur: 6, cls: "dark",
    html: `<div style="position:absolute;top:120px;left:0;right:0;text-align:center;font-size:15px;font-weight:750;letter-spacing:.22em;color:var(--pr-gold)">AND A LOT MORE</div>
      <div id="mcount" style="position:absolute;top:146px;left:0;right:0;text-align:center;font-size:13px;color:#8d86a6;font-variant-numeric:tabular-nums">1 / ${TOTAL}</div>
      ${items.map((n, i) => `<div class="pr-mcard" data-i="${i}"><div class="ill">${ill[i % ill.length](cols[i % cols.length])}</div><div class="cap">${n}</div></div>`).join("")}`,
    update(t, root) {
      const cur = clamp(Math.floor((t - start) / per), 0, items.length - 1);
      root.querySelector("#mcount").textContent = `${Math.min(TOTAL, 1 + Math.floor(clamp((t - start) / (items.length * per)) * (TOTAL - 1)))} / ${TOTAL}`;
      root.querySelectorAll(".pr-mcard").forEach(el => {
        const i = +el.dataset.i, d = cur - i;
        const appear = easeOut(prog(t, start + i * per, start + i * per + 0.16));
        if (d < 0 && appear <= 0) { el.style.opacity = 0; return; }
        const depth = Math.max(0, d);
        const rot = ((i * 37) % 9) - 4;
        el.style.opacity = depth > 3 ? 0 : appear;
        el.style.filter = depth ? `brightness(${1 - depth * 0.16})` : "";
        el.style.zIndex = 100 - depth;
        el.style.transform = `translate(${depth * -14}px, ${depth * -10 + (1 - appear) * 40}px) rotate(${rot * (depth ? 1 : 0.4)}deg) scale(${1 - depth * 0.04})`;
      });
    },
  });
  // A soft tick for each card.
  SCENES[SCENES.length - 1].sfx = items.map((_, i) => ({ at: +(start + i * per).toFixed(3), kind: "tick" }));
}

/* ---------- 14 · outro ---------- */
SCENES.push({
  id: "outro", dur: 5, cls: "light",
  html: `<div data-in="0.15" data-fx="scale" style="position:absolute;left:580px;top:136px;width:120px;height:120px">${LOGO.replace('class="logo"', 'style="width:120px;height:120px"')}</div>
    <div class="pr-word" data-in="0.35" style="left:0;right:0;top:268px;text-align:center;font-size:68px;color:var(--pr-ink)">Tabtivity</div>
    <div class="pr-tagline" data-in="0.7" style="top:370px">A tab for each <b>project</b>. A tab for <b>everything in it</b>.</div>
    <div class="pr-tagline" data-in="1.3" style="top:440px;font-size:16px;color:var(--pr-muted)">Free and open source · Linux · Windows · macOS · phone and iPad</div>
    <div class="pr-tagline" data-in="1.7" style="top:478px;font-size:16px;color:var(--pr-accent);font-weight:600">github.com/fseiffarth/tabtivity</div>`,
  sfx: [{ at: 0.2, kind: "chime" }],
});
