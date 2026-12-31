(() => {
  const label = document.currentScript.dataset.frame || location.search.slice(1);
  const atStart = typeof window.nativeBridge !== "undefined";
  let reach;
  try {
    const outer = window.top.nativeBridge;
    reach = outer ? "reached" : "empty";
    if (outer) outer.postMessage(JSON.stringify({ bench: "through-top", frame: label }));
  } catch (error) { reach = error.name; }
  // Looked at twice, in case the object arrives late.
  setTimeout(() => {
    const has = atStart || typeof window.nativeBridge !== "undefined";
    if (has) window.nativeBridge.postMessage(JSON.stringify({ bench: "direct", frame: label }));
    // The native message first, then the answer that ends the run.
    setTimeout(() => window.parent.postMessage({ bench: true, frame: label, has, reach }, "*"), 500);
  }, 1000);
})();
