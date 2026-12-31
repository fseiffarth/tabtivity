package probe.shell.background

import org.json.JSONObject

/**
 * The script P7 puts into the desktop page. It only counts: no text of the
 * page, of a socket message or of an answer is read or kept.
 */
object PageHarness {
    /** Returns "installed", "there", "loading" or "wrong page". */
    fun install(id: String, origin: String) = """
(function (id, origin) {
  if (location.origin !== origin) return "wrong page";
  if (document.readyState === "loading") return "loading";
  var w = window;
  if (w.__probe7) {
    if (w.__probe7.id === id) return "there";
    w.__probe7.stop();
  }
  var open = new Set(), known = new WeakSet(), s = {}, posting = 0, fetching = 0, touched = 0, byPage = new WeakSet();
  function reset() {
    s = { ticks: 0, start: Date.now(), last: Date.now(), lastMono: performance.now(), gap: 0, gapMono: 0,
      hidden: 0, visible: 0, fetchOk: 0, fetchBad: 0, messages: 0, lastMessage: 0, closed: 0, closedByPage: 0, firstClose: 0, closeCode: 0, posted: 0, postErrors: 0 };
    posting = 0; fetching = Date.now(); touched = 0;
  }
  function hook(socket) {
    if (known.has(socket)) return;
    known.add(socket);
    open.add(socket);
    socket.addEventListener("message", function () { s.messages++; s.lastMessage = Date.now(); });
    socket.addEventListener("close", function (event) {
      open.delete(socket);
      if (byPage.has(socket)) s.closedByPage++; else s.closed++;
      if (!s.firstClose) { s.firstClose = Date.now(); s.closeCode = event.code; }
    });
  }
  // New sockets are caught when they are made, older ones at their next send.
  var Native = w.WebSocket, send = Native.prototype.send, close = Native.prototype.close;
  class Counted extends Native { constructor(...args) { super(...args); hook(this); } }
  w.WebSocket = Counted;
  Native.prototype.send = function () { hook(this); return send.apply(this, arguments); };
  Native.prototype.close = function () { hook(this); byPage.add(this); return close.apply(this, arguments); };
  function snapshot() {
    var now = Date.now(), mono = performance.now();
    return { ticks: s.ticks, span: now - s.start,
      gap: Math.max(s.gap, now - s.last), gapMono: Math.round(Math.max(s.gapMono, mono - s.lastMono)),
      hidden: s.hidden, visible: s.visible, fetchOk: s.fetchOk, fetchBad: s.fetchBad,
      sockets: open.size, messages: s.messages, closed: s.closed, closedByPage: s.closedByPage,
      lastMessage: s.lastMessage ? s.lastMessage - s.start : -1, firstClose: s.firstClose ? s.firstClose - s.start : -1, closeCode: s.closeCode,
      bridge: !!(w.nativeBridge && w.nativeBridge.postMessage), posted: s.posted, postErrors: s.postErrors,
      state: document.visibilityState };
  }
  function tick() {
    var now = Date.now(), mono = performance.now();
    s.gap = Math.max(s.gap, now - s.last);
    s.gapMono = Math.max(s.gapMono, mono - s.lastMono);
    s.last = now; s.lastMono = mono; s.ticks++;
    if (document.visibilityState === "visible") s.visible++; else s.hidden++;
    // The page locks itself and drops its socket after three minutes without a
    // touch. That is its own rule, not Android's, so it is kept from firing.
    if (now - touched >= 30000) { touched = now; document.dispatchEvent(new Event("scroll")); }
    if (now - posting >= 10000 && w.nativeBridge && w.nativeBridge.postMessage) {
      posting = now;
      try {
        s.posted++;
        w.nativeBridge.postMessage(JSON.stringify(Object.assign({ probe: "p7", id: id }, snapshot())));
      } catch (e) { s.postErrors++; }
    }
    if (now - fetching >= 60000) {
      fetching = now;
      var mine = s;
      fetch("/healthz", { cache: "no-store", credentials: "omit" })
        .then(function (r) { if (r.ok) mine.fetchOk++; else mine.fetchBad++; }, function () { mine.fetchBad++; });
    }
  }
  reset();
  var timer = setInterval(tick, 1000);
  w.__probe7 = { id: id, reset: reset, snapshot: snapshot, stop: function () {
    clearInterval(timer);
    if (w.WebSocket === Counted) w.WebSocket = Native;
    Native.prototype.send = send;
    Native.prototype.close = close;
    delete w.__probe7;
  } };
  return "installed";
})(${JSONObject.quote(id)}, ${JSONObject.quote(origin)})
""".trim()

    /** A JSON object, or null when the page was reloaded and lost the script. */
    fun snapshot(id: String) = "window.__probe7 && window.__probe7.id === ${JSONObject.quote(id)} ? window.__probe7.snapshot() : null"

    fun reset(id: String) =
        "window.__probe7 && window.__probe7.id === ${JSONObject.quote(id)} ? (window.__probe7.reset(), window.__probe7.snapshot()) : null"

    const val STOP = "window.__probe7 && window.__probe7.stop()"

    fun parse(json: JSONObject) = PageSnapshot(
        ticks = json.optLong("ticks"),
        spanMs = json.optLong("span"),
        gapMs = json.optLong("gap"),
        gapAwakeMs = json.optLong("gapMono"),
        hiddenTicks = json.optLong("hidden"),
        visibleTicks = json.optLong("visible"),
        fetchOk = json.optLong("fetchOk"),
        fetchBad = json.optLong("fetchBad"),
        sockets = json.optLong("sockets"),
        messages = json.optLong("messages"),
        closed = json.optLong("closed"),
        closedByPage = json.optLong("closedByPage"),
        lastMessageMs = json.optLong("lastMessage", -1),
        firstCloseMs = json.optLong("firstClose", -1),
        closeCode = json.optInt("closeCode"),
        bridge = json.optBoolean("bridge"),
        posted = json.optLong("posted"),
        postErrors = json.optLong("postErrors"),
    )
}
