// Evaluated in the desktop page on demand. Everything it reports is a
// presence, a count, a size or an error's name, never a value.
(() => {
  if (window.__probeRun) return;

  const send = (message) => window.nativeBridge.postMessage(JSON.stringify({ harness: "web", ...message }));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nameOf = (error) => (error && error.name) || "unknown error";
  const within = (promise, ms, late) => Promise.race([promise, wait(ms).then(() => late)]);

  /* ---------- P1 ---------- */

  const looksIn = (name) => new Promise((resolve) => {
    const request = indexedDB.open(name);
    // Gone since it was listed: do not create it.
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const database = request.result;
      const end = (value) => { database.close(); resolve(value); };
      if (!database.objectStoreNames.contains("keys")) return end(null);
      try {
        const read = database.transaction("keys").objectStore("keys").get("device");
        read.onerror = () => end(null);
        read.onsuccess = () => {
          const key = read.result && read.result.privateKey;
          end(key instanceof CryptoKey ? { locked: key.extractable === false } : null);
        };
      } catch { end(null); }
      return undefined;
    };
  });

  const signedIn = async () => {
    let answer = "unreachable";
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await wait(3000);
      try {
        const response = await fetch("/api/v1/status", { cache: "no-store", credentials: "same-origin" });
        if (response.body) response.body.cancel().catch(() => undefined);
        answer = response.ok ? "yes" : response.status === 401 || response.status === 403 ? "no" : `answer ${response.status}`;
      } catch { answer = "unreachable"; }
      if (answer === "yes") break;
    }
    return answer;
  };

  const p1 = async (label) => {
    const result = { type: "storage", label, early: window.__probe ? window.__probe.early : null, key: false, keyLocked: false, databases: -1, databaseNote: "" };
    try {
      if (!indexedDB.databases) throw new Error();
      const list = await within(indexedDB.databases(), 5000, null);
      if (!list) throw new DOMException("", "TimeoutError");
      result.databases = list.length;
      for (const { name } of list) {
        const found = await within(looksIn(name), 5000, null);
        if (found) { result.key = true; result.keyLocked = found.locked; }
      }
    } catch (error) { result.databaseNote = nameOf(error); }
    // First: a first visit's worker needs these seconds to start.
    result.signedIn = await signedIn();
    try {
      const registration = await within(navigator.serviceWorker.getRegistration(), 5000, null);
      result.worker = !!(registration && registration.active);
      result.caches = (await within(caches.keys(), 5000, [])).length;
    } catch (error) { result.worker = false; result.workerNote = nameOf(error); }
    send(result);
  };

  /* ---------- P3 ---------- */

  const row = (name, state, detail = "") => send({ type: "row", name, state, detail });
  const has = (owner, key) => !!owner && typeof owner[key] === "function";

  const listApis = async () => {
    const here = (name, there, detail) => row(name, there ? "present" : "absent", there ? detail || "not tried yet" : "");
    here("push (PushManager)", "PushManager" in window);
    here("notifications (Notification)", "Notification" in window, "Notification" in window ? `permission ${Notification.permission}` : "");
    here("speech in (SpeechRecognition)", !!(window.SpeechRecognition || window.webkitSpeechRecognition));
    here("speech out (speechSynthesis)", !!window.speechSynthesis);
    here("share text (navigator.share)", has(navigator, "share"));
    let files = false;
    try { files = has(navigator, "canShare") && navigator.canShare({ files: [new File(["x"], "probe.txt", { type: "text/plain" })] }); } catch { /* no */ }
    here("share a file (navigator.canShare)", files);
    here("print (window.print)", has(window, "print"));
    here("screen wake lock", !!navigator.wakeLock);
    here("credentials (navigator.credentials)", !!navigator.credentials && "PublicKeyCredential" in window);
    if (has(window.PublicKeyCredential, "isUserVerifyingPlatformAuthenticatorAvailable")) {
      const unlock = await within(PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().then((yes) => (yes ? "yes" : "no"), nameOf), 5000, "no answer");
      row("fingerprint or face for the page", unlock === "yes" ? "present" : unlock === "no" ? "absent" : "refuses", unlock === "yes" || unlock === "no" ? "as the page is told" : unlock);
    } else row("fingerprint or face for the page", "absent", "the page cannot ask");
    here("clipboard write", !!navigator.clipboard && has(navigator.clipboard, "writeText"));
    here("clipboard read", !!navigator.clipboard && has(navigator.clipboard, "readText"));
    here("file picker (showOpenFilePicker)", has(window, "showOpenFilePicker"));
    here("microphone (getUserMedia)", !!navigator.mediaDevices && has(navigator.mediaDevices, "getUserMedia"));
    here("service worker", "serviceWorker" in navigator, "see P1");
    here("Cache Storage", "caches" in window, "see P1");
    here("IndexedDB", "indexedDB" in window, "see P1");
    here("page history (popstate)", has(history, "pushState"), "see P4");
    here("download link", "download" in HTMLAnchorElement.prototype);
    here("page-made file (blob download)", "download" in HTMLAnchorElement.prototype);
    here("new window (window.open)", has(window, "open"));
    row("shown as an installed app (display-mode)", matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches ? "present" : "absent", "");
  };

  const cancelled = (error) => {
    if (error && error.name === "AbortError") return ["unclear", "opened then closed, or nothing opened (AbortError)"];
    throw error;
  };
  const clickLink = (href, name) => {
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    link.hidden = true;
    document.documentElement.appendChild(link);
    link.click();
    link.remove();
  };

  const MARK = "phone probe text";
  // `run` starts inside the tap: a call that needs a gesture is made before
  // the first await.
  const taps = [
    { name: "clipboard write", say: "Copies a short test text.", ready: () => !!navigator.clipboard,
      run: () => navigator.clipboard.writeText(MARK).then(() => ["works", ""]) },
    { name: "clipboard read", say: "Reads the test text back.", ready: () => !!navigator.clipboard && has(navigator.clipboard, "readText"),
      run: () => navigator.clipboard.readText().then((text) => ["works", text === MARK ? "same text came back" : "another text came back"]) },
    { name: "file picker (showOpenFilePicker)", say: "Opens a file picker. Choose any file.", ready: () => has(window, "showOpenFilePicker"), slow: true,
      run: () => window.showOpenFilePicker({ multiple: true }).then(async (picked) => {
        const sizes = await Promise.all(picked.map((handle) => handle.getFile().then((file) => file.size)));
        return ["works", `${sizes.length} chosen, ${sizes.filter((size) => size > 0).length} readable with content`];
      }).catch(cancelled) },
    { name: "share text (navigator.share)", say: "Opens the share sheet. Close it again.", ready: () => has(navigator, "share"), slow: true,
      run: () => navigator.share({ text: MARK }).then(() => ["works", "shared"]).catch(cancelled) },
    { name: "share a file (navigator.canShare)", say: "Shares a small text file. Close the sheet again.", ready: () => has(navigator, "canShare") && has(navigator, "share"), slow: true,
      run: () => navigator.share({ files: [new File([MARK], "probe.txt", { type: "text/plain" })] }).then(() => ["works", "shared"]).catch(cancelled) },
    { name: "print (window.print)", say: "Asks for the print screen. Close it if it opens.", ready: () => has(window, "print"),
      run: async () => {
        let before = false; let after = false;
        const onBefore = () => { before = true; }; const onAfter = () => { after = true; };
        addEventListener("beforeprint", onBefore); addEventListener("afterprint", onAfter);
        window.print();
        await wait(4000);
        removeEventListener("beforeprint", onBefore); removeEventListener("afterprint", onAfter);
        return before || after ? ["works", `beforeprint ${before}, afterprint ${after}`] : ["refuses", "the call returned but no print event came in 4 s"];
      } },
    { name: "screen wake lock", say: "Holds the screen on for a moment.", ready: () => !!navigator.wakeLock,
      run: () => navigator.wakeLock.request("screen").then((lock) => lock.release()).then(() => ["works", ""]) },
    { name: "notifications (Notification)", say: "Asks to allow notifications.", ready: () => "Notification" in window, slow: true,
      run: () => Notification.requestPermission().then((answer) => [answer === "granted" ? "works" : "refuses", `permission ${answer}`]) },
    { name: "push (PushManager)", say: "Tries a push sign-up and drops it at once.", ready: () => "PushManager" in window, slow: true,
      run: async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration || !registration.pushManager) return ["refuses", "no worker to sign up with"];
        if (await registration.pushManager.getSubscription()) return ["works", "a sign-up is already there, left alone"];
        const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
        const applicationServerKey = await crypto.subtle.exportKey("raw", pair.publicKey);
        const made = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        await made.unsubscribe();
        return ["works", "signed up and dropped"];
      } },
    { name: "credentials (navigator.credentials)", say: "Asks for a fingerprint or screen lock key. Cancel is fine.", ready: () => !!navigator.credentials && "PublicKeyCredential" in window, slow: true,
      run: () => navigator.credentials.create({ publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { id: location.hostname, name: "Phone probe" },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "probe", displayName: "probe" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
        timeout: 45000,
      } }).then((made) => (made ? ["works", "a test key was made"] : ["refuses", "answered with nothing"])) },
    { name: "speech out (speechSynthesis)", say: "Speaks one word.", ready: () => !!window.speechSynthesis,
      run: () => new Promise((resolve) => {
        const words = new SpeechSynthesisUtterance("Test");
        words.onstart = () => resolve(["works", `${speechSynthesis.getVoices().length} voices`]);
        words.onerror = (event) => resolve(["refuses", event.error || "error"]);
        speechSynthesis.speak(words);
      }) },
    { name: "speech in (SpeechRecognition)", say: "Starts listening for a moment.", ready: () => !!(window.SpeechRecognition || window.webkitSpeechRecognition), slow: true,
      run: () => new Promise((resolve) => {
        const listener = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
        const end = (answer) => { try { listener.abort(); } catch { /* over */ } resolve(answer); };
        // `start` alone proves little: a refusal follows it.
        listener.onaudiostart = () => end(["works", "audio started"]);
        listener.onerror = (event) => end(["refuses", event.error || "error"]);
        listener.onend = () => end(["refuses", "ended before any audio"]);
        listener.start();
      }) },
    { name: "microphone (getUserMedia)", say: "Asks for the microphone and lets go at once.", ready: () => !!navigator.mediaDevices, slow: true,
      run: () => navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        const tracks = stream.getAudioTracks();
        const live = tracks.filter((track) => track.readyState === "live").length;
        tracks.forEach((track) => track.stop());
        return live ? ["works", `${live} live track`] : ["refuses", "no live track"];
      }) },
    // The app itself sees whether these three arrive, and fills in the row.
    { name: "download link", say: "Downloads a tiny file.", ready: () => true,
      run: async () => { clickLink("/healthz?download=1", "probe-health.txt"); return ["watched", ""]; } },
    { name: "page-made file (blob download)", say: "Offers a file the page made.", ready: () => true,
      run: async () => {
        const address = URL.createObjectURL(new Blob([MARK], { type: "text/plain" }));
        clickLink(address, "probe-made.txt");
        setTimeout(() => URL.revokeObjectURL(address), 10000);
        return ["watched", ""];
      } },
    { name: "new window (window.open)", say: "Opens the browser. Then come back here.", ready: () => has(window, "open"),
      run: async () => { window.open("/healthz", "_blank", "noopener"); return ["watched", ""]; } },
  ];

  let panel = null;
  const closePanel = () => { if (panel) panel.remove(); panel = null; };
  const box = (tag, text, style) => {
    const element = document.createElement(tag);
    element.textContent = text;
    element.style.cssText = style;
    return element;
  };

  const p3 = async () => {
    closePanel();
    await listApis();
    const todo = taps.filter((tap) => { try { return tap.ready(); } catch { return false; } });
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;left:12px;right:12px;top:30%;z-index:2147483647";
    panel = host;
    const root = host.attachShadow({ mode: "closed" });
    const card = box("div", "", "background:#fff;color:#111;font:16px/1.4 sans-serif;padding:16px;border-radius:12px;box-shadow:0 4px 24px #0008");
    const title = box("div", "", "font-weight:bold");
    const say = box("div", "", "margin:6px 0 12px");
    const style = "font:16px sans-serif;padding:10px 16px;margin-right:8px;border:1px solid #666;border-radius:8px;background:#e8f0ee;color:#111";
    const go = box("button", "Run this test", style);
    const skip = box("button", "Skip", style);
    card.append(title, say, go, skip);
    root.append(card);
    // The page must not read a tap on this card as one of its own.
    for (const kind of ["pointerdown", "pointerup", "touchstart", "touchend", "click", "keydown"]) {
      host.addEventListener(kind, (event) => event.stopPropagation());
    }
    document.documentElement.appendChild(host);
    let index = 0;
    const show = () => {
      if (index >= todo.length) { closePanel(); send({ type: "table" }); return; }
      title.textContent = `Test ${index + 1} of ${todo.length}: ${todo[index].name}`;
      say.textContent = todo[index].say;
      go.disabled = skip.disabled = false;
    };
    skip.addEventListener("click", () => { index += 1; show(); });
    go.addEventListener("click", async () => {
      const tap = todo[index];
      go.disabled = skip.disabled = true;
      send({ type: "start", name: tap.name });
      const limit = tap.slow ? 60000 : 10000;
      let answer;
      try {
        answer = await within(tap.run(), limit, ["no answer", `nothing came back in ${limit / 1000} s`]);
      } catch (error) { answer = ["refuses", nameOf(error)]; }
      row(tap.name, answer[0], answer[1]);
      index += 1;
      if (panel === host) show();
    });
    show();
  };

  /* ---------- P4 ---------- */

  let field = null;
  const measured = (css, read) => {
    const element = document.createElement("div");
    element.style.cssText = `position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;${css}`;
    document.documentElement.appendChild(element);
    const value = read(element);
    element.remove();
    return value;
  };
  const measure = () => {
    const view = window.visualViewport;
    const round = (value) => Math.round(value * 10) / 10;
    const safe = measured("padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)", (element) => {
      const style = getComputedStyle(element);
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map((value) => round(parseFloat(value)));
    });
    return {
      inner: window.innerHeight,
      visual: view ? round(view.height) : null,
      visualTop: view ? round(view.offsetTop) : null,
      scale: view ? round(view.scale) : null,
      dynamic: round(measured("height:100dvh", (element) => element.getBoundingClientRect().height)),
      safe,
      // Where the box ends in the view. What lies over it only the app knows:
      // a page is not told of a keyboard that merely covers it.
      box: field && view ? round((field.getBoundingClientRect().bottom - view.offsetTop) * view.scale) : null,
      history: history.length,
    };
  };
  const openField = () => {
    closeField();
    field = document.createElement("input");
    field.placeholder = "Layout test. Tap here if no keyboard opens.";
    field.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:44px;width:100%;box-sizing:border-box;z-index:2147483647;font:16px sans-serif;background:#ffe9a8;color:#111;border:2px solid #333";
    document.documentElement.appendChild(field);
    field.focus({ preventScroll: true });
  };
  const closeField = () => { if (field) { field.blur(); field.remove(); } field = null; };

  window.__probeRun = { p1, p3, measure, openField, closeField };
})();
