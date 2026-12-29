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
  // the real windows
  for (const file of files) {
    await rq("POST", S + "/url", { url: process.env.PAGE + "?" + Math.random() });
    await new Promise(q => setTimeout(q, 2500));
    await js(() => { window.__errs = []; addEventListener("unhandledrejection", e => __errs.push(String(e.reason))); [...document.querySelectorAll("button")].find(b => b.textContent.startsWith("Start a panel job")).click(); });
    await new Promise(q => setTimeout(q, 700));
    const el = await rq("POST", S + "/element", { using: "css selector", value: "input[type=file][aria-label=PDF]" });
    await rq("POST", S + "/element/" + Object.values(el)[0] + "/value", { text: file, value: [...file] });
    let r; for (let k = 0; k < 60; k++) { r = await js(() => [window.__errs.join(), document.querySelector("[role=dialog] [role=alert]")?.textContent, [...document.querySelectorAll("[role=dialog] [role=status]")].map(x => x.textContent).join("/"), document.querySelectorAll("input[name=cut-color]").length + " colors", [...document.querySelectorAll("nav button")].map(b => b.textContent).slice(0, 2).join()]); if (r[0] || r[1] || /done/.test(r[4])) break; await new Promise(q => setTimeout(q, 300)); }
    console.log(file, "| Panel Job window |", JSON.stringify(r));
  }
} finally { await rq("DELETE", S).catch(() => {}); }
