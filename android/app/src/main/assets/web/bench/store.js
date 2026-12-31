// Writes or reads one marker in each kind of storage. The markers are made up
// by the probe, so they may be reported.
(() => {
  const database = () => new Promise((resolve, reject) => {
    const request = indexedDB.open("probe", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("marks");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const inStore = async (mode, act) => {
    const opened = await database();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = opened.transaction("marks", mode);
        const request = act(transaction.objectStore("marks"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
    } finally { opened.close(); }
  };
  const kinds = {
    cookie: {
      write: async (mark) => { document.cookie = `__Host-probe=${mark}; Path=/; Secure; SameSite=Strict`; },
      read: async () => (/(?:^|; )__Host-probe=([^;]*)/.exec(document.cookie) || [])[1],
    },
    localStorage: {
      write: async (mark) => localStorage.setItem("probe", mark),
      read: async () => localStorage.getItem("probe"),
    },
    IndexedDB: {
      write: (mark) => inStore("readwrite", (store) => store.put(mark, "mark")),
      read: () => inStore("readonly", (store) => store.get("mark")),
    },
    "Cache Storage": {
      write: async (mark) => (await caches.open("probe")).put("/mark", new Response(mark)),
      read: async () => { const hit = await caches.match("/mark"); return hit ? hit.text() : null; },
    },
  };
  window.benchStore = async (call, action, mark) => {
    const values = {};
    for (const [name, kind] of Object.entries(kinds)) {
      try {
        const value = action === "write" ? await kind.write(mark) : await kind.read();
        values[name] = action === "write" ? "written" : value || "";
      } catch (error) { values[name] = `error ${error.name}`; }
    }
    window.nativeBridge.postMessage(JSON.stringify({ bench: "store", call, values }));
  };
})();
