// Runs before the page's own scripts. It only counts; no content is kept.
(() => {
  if (window.top !== window || window.__probe) return;
  const counts = {
    socketsOpened: 0, socketsClosed: 0, socketsClosedUncleanly: 0, messagesIn: 0, messagesOut: 0,
    sealedFramesLoaded: 0, filesChosen: 0, emptyFilesChosen: 0, penStrokes: 0, touches: 0,
    copyOk: 0, copyRefused: 0, pasteOk: 0, pasteRefused: 0,
    historySteps: 0, backSteps: 0, pageErrors: 0,
  };
  // What was there before the page could make it again.
  const early = { controlled: false, registered: null };
  window.__probe = { counts, early };

  if (navigator.serviceWorker) {
    early.controlled = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.getRegistration().then(
      (registration) => { early.registered = !!(registration && registration.active); },
      () => undefined,
    );
  }

  const Native = window.WebSocket;
  window.WebSocket = class WebSocket extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("open", () => { counts.socketsOpened += 1; });
      this.addEventListener("message", () => { counts.messagesIn += 1; });
      this.addEventListener("close", (event) => {
        counts.socketsClosed += 1;
        if (!event.wasClean) counts.socketsClosedUncleanly += 1;
      });
    }
    send(data) {
      super.send(data);
      counts.messagesOut += 1;
    }
  };

  const clipboard = navigator.clipboard;
  const watch = (name, good, bad) => {
    const real = clipboard && clipboard[name];
    if (typeof real !== "function") return;
    clipboard[name] = (...args) => real.apply(clipboard, args).then(
      (value) => { counts[good] += 1; return value; },
      (error) => { counts[bad] += 1; throw error; },
    );
  };
  watch("writeText", "copyOk", "copyRefused");
  watch("readText", "pasteOk", "pasteRefused");

  const push = history.pushState;
  history.pushState = function (...args) {
    counts.historySteps += 1;
    return push.apply(this, args);
  };
  addEventListener("popstate", () => { counts.backSteps += 1; });
  addEventListener("error", (event) => { if (event.target === window) counts.pageErrors += 1; });
  addEventListener("unhandledrejection", () => { counts.pageErrors += 1; });
  addEventListener("pointerdown", (event) => {
    if (event.pointerType === "pen") counts.penStrokes += 1;
    else if (event.pointerType === "touch") counts.touches += 1;
  }, { capture: true, passive: true });
  addEventListener("load", (event) => {
    const target = event.target;
    if (target && target.tagName === "IFRAME" && target.hasAttribute("sandbox")) counts.sealedFramesLoaded += 1;
  }, true);
  // On the window's capture phase, so before the page empties the input again.
  addEventListener("change", (event) => {
    const files = event.target && event.target.type === "file" ? event.target.files : null;
    for (const file of files || []) {
      counts.filesChosen += 1;
      if (file.size === 0) counts.emptyFilesChosen += 1;
    }
  }, true);
})();
