// Why does Safari not read the chosen file?
const base = process.argv[2]; const files = process.argv.slice(3);
const rq = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { "content-type": "application/json" }, body: b && JSON.stringify(b) }); const j = await r.json(); if (j.value?.error) throw new Error(u + " " + j.value.error + ": " + j.value.message); return j.value; };
const s = await rq("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } }); const S = "/session/" + s.sessionId;
const js = (f, ...args) => rq("POST", S + "/execute/sync", { script: `return (${f}).apply(null, arguments)`, args });
try {
  await rq("POST", S + "/url", { url: process.env.PAGE });
  for (const file of files) for (const how of ["plain", "cleared at once", "cleared after", "plain again", "cleared at once"]) {
    await js((how) => { document.querySelector("#t")?.remove(); window.__r = null; const i = document.createElement("input"); i.type = "file"; i.id = "t"; i.style.cssText = "position:fixed;top:0;left:0;z-index:9999"; document.body.append(i);
      i.onchange = () => { const f = i.files[0]; f.arrayBuffer().then(b => { window.__r = "read " + b.byteLength; if (how === "cleared after") i.value = ""; }, e => { window.__r = "FAILED " + e; }); if (how === "cleared at once") i.value = ""; }; }, how);
    const el = await rq("POST", S + "/element", { using: "css selector", value: "#t" });
    await rq("POST", S + "/element/" + Object.values(el)[0] + "/value", { text: file, value: [...file] });
    let r; for (let k = 0; k < 20 && !(r = await js(() => window.__r)); k++) await new Promise(q => setTimeout(q, 200));
    console.log(file, "|", how, "|", r);
  }
} finally { await rq("DELETE", S).catch(() => {}); }
