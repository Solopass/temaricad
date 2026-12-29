// WebDriver by hand: node wd.mjs <driver url> <pdf> <color row> [saved.zip]
const [base, pdf, row = "0", zipOut] = process.argv.slice(2);
import { writeFileSync } from "node:fs";
const t0 = Date.now(), say = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1), ...a);
const wait = ms => new Promise(r => setTimeout(r, ms));
const rq = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { "content-type": "application/json" }, body: b && JSON.stringify(b) }); const j = await r.json(); if (j.value?.error) throw new Error(u + " " + j.value.error + ": " + j.value.message); return j.value; };
const caps = base.includes("4444") ? { "webkitgtk:browserOptions": { binary: "/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser", args: ["--automation"] } } : { browserName: "safari" };
const s = await rq("POST", "/session", { capabilities: { alwaysMatch: caps } }); say(s.capabilities.browserName, s.capabilities.browserVersion, s.capabilities.platformName ?? "");
const S = "/session/" + s.sessionId;
const js = (f, ...args) => rq("POST", S + "/execute/sync", { script: `return (${f}).apply(null, arguments)`, args });
try {
  await rq("POST", S + "/timeouts", { script: 120000, pageLoad: 60000 });
  await rq("POST", S + "/url", { url: process.env.PAGE ?? "https://solopass.github.io/temaricad/" });
  for (let i = 0; i < 40 && !(await js(() => !!document.querySelector("[data-menubar]"))); i++) await wait(500);
  await js(() => { window.__errs = []; addEventListener("error", e => __errs.push(e.message)); addEventListener("unhandledrejection", e => __errs.push(String(e.reason)));
    const c = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__dl = { name: this.download }; fetch(this.href).then(r => r.arrayBuffer()).then(b => { __dl.size = b.byteLength; window.__buf = b; }, e => __dl.err = String(e)); } return c.call(this); }; });
  say("up", await js(() => [typeof showSaveFilePicker, navigator.userAgent].join(" ")));
  await js(() => { const fire = (e, t) => e.dispatchEvent(new PointerEvent(t, { bubbles: true, button: 0, pointerId: 1, isPrimary: true })); const m = [...document.querySelectorAll("[data-menubar] *")].find(e => e.children.length === 0 && e.textContent === "Arrange"); const at = m.closest("button") ?? m; fire(at, "pointerdown"); });
  await wait(500);
  await js(() => { const i = [...document.querySelectorAll("[data-menubar] .mac-menu-item")].find(e => e.textContent.replace("✓", "").trim().startsWith("Cut List from PDF")); for (const t of ["pointerenter", "pointermove", "pointerdown", "pointerup"]) i.dispatchEvent(new PointerEvent(t, { bubbles: true, button: 0, pointerId: 1, isPrimary: true })); });
  await wait(700);
  const D = '[role=dialog][aria-label="Cut List from PDF"]';
  if (!(await js(d => !!document.querySelector(d), D))) throw new Error("the window did not open");
  const el = await rq("POST", S + "/element", { using: "css selector", value: D + ' input[aria-label="PDF"]' });
  await rq("POST", S + "/element/" + Object.values(el)[0] + "/value", { text: pdf, value: [...pdf] });
  const status = () => js(d => { const q = document.querySelector(d); return [q.querySelector("b[role=status]")?.textContent ?? "", q.querySelectorAll("input[name=cut-color]").length, q.querySelector("[role=alert]")?.textContent ?? "", window.__errs.join("; ")]; }, D);
  let last = ""; const until = async (ok, sec) => { for (let i = 0; i < sec * 2; i++) { const q = await status(); if (q.join("|") !== last) say(last = q.join("|")); if (q[2]) throw new Error(q[2]); if (ok(q)) return; await wait(500); } throw new Error("too long"); };
  await until(q => q[1] > 0 && !/…$/.test(q[0]), 60);
  await js((d, k) => document.querySelectorAll(d + " input[name=cut-color]")[k].click(), D, +row);
  await until(q => /\d+ panels?/.test(q[0]), 60);
  await js(d => { [...document.querySelectorAll(d + " summary")].find(e => e.textContent === "Whole job in one file").click(); [...document.querySelectorAll(d + " label")].find(e => e.textContent.includes("Also the drawing and the cutting files"))?.querySelector("input").click(); }, D);
  await wait(500);
  for (let i = 0; i < 60; i++) { if (await js(d => { const b = [...document.querySelectorAll(d + " button")].find(e => e.textContent.startsWith("Save Whole Job")); if (b.disabled) return false; b.click(); return true; }, D)) break; await wait(500); }
  await until(q => !/…$/.test(q[0]) , 5).catch(() => {});
  for (let i = 0; i < 200 && !(await js(() => window.__dl?.size || window.__dl?.err)); i++) await wait(500);
  say("saved", JSON.stringify(await js(() => window.__dl ?? null)), (await status()).join("|"));
  if (zipOut) { const b64 = await js(() => { const u = new Uint8Array(window.__buf); let q = ""; for (let i = 0; i < u.length; i += 32768) q += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(q); }); writeFileSync(zipOut, Buffer.from(b64, "base64")); }
} finally { await rq("DELETE", S).catch(() => {}); }
