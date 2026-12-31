// The allowed origin's main page. Frames answer it by window.postMessage, so
// a frame without the native object can still say so.
(() => {
  const others = new URLSearchParams(location.search);
  const frames = {};
  const labels = ["same", "other", "othersite", "sealed", "srcdoc"];
  const bridge = window.nativeBridge;
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;
    if (bridge) bridge.postMessage(JSON.stringify({ bench: "summary", frames }));
  };
  addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.bench !== true || !labels.includes(data.frame)) return;
    // The label is the frame's own word; the window it came from is not.
    if (document.getElementById(data.frame)?.contentWindow !== event.source) return;
    frames[data.frame] = { has: data.has, reach: data.reach, origin: event.origin };
    if (labels.every((label) => frames[label])) finish();
  });
  setTimeout(finish, 9000);

  const add = (label, setUp) => {
    const frame = document.createElement("iframe");
    frame.id = label;
    frame.width = 60; frame.height = 40;
    setUp(frame);
    document.body.appendChild(frame);
  };
  add("same", (frame) => { frame.src = "/frame.html?same"; });
  add("other", (frame) => { frame.src = `${others.get("other")}/frame.html?other`; });
  add("othersite", (frame) => { frame.src = `${others.get("othersite")}/frame.html?othersite`; });
  // As the page's pdf frame: its own address, scripts only, so no origin.
  add("sealed", (frame) => { frame.setAttribute("sandbox", "allow-scripts"); frame.src = "/frame.html?sealed"; });
  add("srcdoc", (frame) => {
    frame.setAttribute("sandbox", "allow-scripts");
    frame.srcdoc = `<script src="${location.origin}/frame.js" data-frame="srcdoc"></scr` + "ipt>";
  });

  if (bridge) bridge.postMessage(JSON.stringify({ bench: "direct", frame: "top" }));
})();
