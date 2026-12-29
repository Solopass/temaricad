// one job from start to finish, in WebKit (webdriver) or Chrome (cdp), against the built web version
import { readFileSync, writeFileSync } from "node:fs";
const kind = process.argv[2]; const URL_ = process.argv[3]; const port = kind === "webkit" ? 4555 : 4666;
let evalJs: (code: string) => Promise<any>, shot: (n: string) => Promise<void>, go: () => Promise<void>, stop: () => void;
const sleep = Bun.sleep;
if (kind === "webkit") {
  const drv = { kill() {} };
  const rq = async (m: string, p: string, b?: any) => { const r: any = await (await fetch(`http://127.0.0.1:4455${p}`, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}), signal: AbortSignal.timeout(170000) })).json(); if (r.value?.error) throw new Error(JSON.stringify(r.value).slice(0, 600)); return r.value; };
  const s = await rq("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
  console.log(s.capabilities.browserName, s.capabilities.browserVersion, s.capabilities.platformName);
  const S = `/session/${s.sessionId}`; await rq("POST", `${S}/timeouts`, { script: 160000 }); await rq("POST", `${S}/window/rect`, { width: 1400, height: 900 });
  go = () => rq("POST", `${S}/url`, { url: URL_ });
  evalJs = async (c) => { const r = await rq("POST", `${S}/execute/async`, { script: `const done=arguments[0];(async()=>{${c}})().then(v=>done({v}),e=>done({e:String(e&&e.stack||e)}))`, args: [] }); if (r.e) throw new Error(r.e); return r.v; };
  shot = async (n) => { writeFileSync(`tools/try/${kind}-${n}.png`, Buffer.from((await sleep(700), await rq("GET", `${S}/screenshot`)), "base64")); if (/^(plain)/.test(n)) { Bun.spawnSync(["screencapture", "-x", `tools/try/screen-${n}.png`]); } };
  await rq("POST", `${S}/url`, { url: "data:text/html,<body style='background:%23fc0'><h1>PLAIN TEST PAGE</h1><p style='font-size:30px'><input type=checkbox> off <input type=checkbox checked> on <input type=checkbox checked disabled> on, disabled <input type=radio> off <input type=radio checked> on <input type=checkbox checked style='accent-color:%23000'> on, black" }); await sleep(1500); await shot("plain");
  stop = () => { void rq("DELETE", S).catch(() => {}).finally(() => { drv.kill(); process.exit(); }); };
} else {
  const ch = Bun.spawn(["google-chrome", "--headless=new", `--remote-debugging-port=${port}`, "--user-data-dir=tools/try/prof", "--no-first-run","--disable-component-update","--disable-background-networking", "--no-sandbox", "--window-size=1400,900", "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let t: any; for (let i = 0; i < 50 && !t; i++) { await sleep(200); t = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((a: any) => a.find((x: any) => x.type === "page")).catch(() => null); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); let id = 0; const w = new Map<number, any>(); ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id) w.get(m.id)(m); };
  const send = (method: string, params: any = {}) => new Promise<any>((r) => { w.set(++id, (m: any) => r(m.result ?? m)); ws.send(JSON.stringify({ id, method, params })); });
  go = async () => { await send("Page.navigate", { url: URL_ }); await sleep(2500); };
  evalJs = async (c) => { const r = await send("Runtime.evaluate", { expression: `(async()=>{${c}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value; };
  shot = async (n) => writeFileSync(`tools/try/${kind}-${n}.png`, Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  stop = () => { ch.kill(); process.exit(); };
}
const file = process.argv[4] ?? "wall.pdf"; const color = process.argv[5] ?? "OAK";
const b64 = readFileSync(file.startsWith("/") ? file : `tools/try/${file}`).toString("base64");
const H = `window.__e=window.__e||(addEventListener('error',e=>__errs.push(e.message)),addEventListener('unhandledrejection',e=>__errs.push(String(e.reason))),1);window.__errs=window.__errs||[];
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];const zz=ms=>new Promise(r=>setTimeout(r,ms));
const btn=(t,all)=>$$('button').filter(b=>(b.getAttribute('aria-label')||b.textContent).startsWith(t)||b.textContent.startsWith(t)).find(b=>all||!b.disabled);
const until=async(f,w)=>{for(let i=0;i<450;i++){const v=f();if(v)return v;await zz(100)}throw new Error('waited for '+w+' | '+($('[role=alert]')?.textContent||'')+' | '+$$('[role=status]').map(x=>x.textContent).join('/'))};
const click=async t=>{(await until(()=>btn(t),'button '+t)).click();await zz(150)};
const type=(sel,v)=>{const e=$(sel);const P=e.tagName==='TEXTAREA'?HTMLTextAreaElement:e.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(P.prototype,'value').set.call(e,v);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))};
const idle=()=>until(()=>{const n=$('nav[aria-label="Steps of this job"]');return n&&!/…/.test($$('[role=status]').map(x=>x.textContent).join())},'idle');`;
const run = async (name: string, code: string) => { const t = Date.now(); const v = await evalJs(H + code); console.log(name, `${((Date.now() - t) / 1000).toFixed(1)}s`, v ?? ""); await shot(name); };
try {
  await go(); await sleep(1500);
  await run("0-welcome", `const oc=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){setTimeout(()=>oc.call(this));const n=this.download,u=this.href;(window.__dl=window.__dl||[]).push(n);window.__last=fetch(u).then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b))};return navigator.userAgent`);
  await run("1-pdf", `await click('Start a panel job');`);
  await run("2-color", `const b=Uint8Array.from(atob('${b64}'),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([b],'Wall süd.pdf',{type:'application/pdf'}));const i=$('input[type=file][aria-label=PDF]');i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));await zz(500);await idle();await until(()=>$('input[name=cut-color]')||btn('Next: Color'),'next');if(!$('input[name=cut-color]'))await click('Next: Color');await until(()=>$$('input[name=cut-color]').length,'colors');type('textarea[aria-label=Instructions]','${process.argv[6] ?? "Oak please, start with M-77"}');const l=$$('label').filter(l=>l.querySelector('input[name=cut-color]')&&l.textContent.toUpperCase().includes('${color}'))[0]||$$('label').filter(l=>l.querySelector('input[name=cut-color]:not([aria-label])'))[0];l.querySelector('input').click();await zz(300);await idle();return $$('[role=status]').map(x=>x.textContent)`);
  await run("3-panels", `await click('Next: Panels');await idle();return $$('nav button').map(b=>b.textContent)`);
  await run("4-folds", `await click('Next: Folds');for(const k of ['left','right','top','bottom'])type('input[aria-label="Folded edge '+k+'"]','1"');type('input[aria-label="Full sheet width"]','62"');type('input[aria-label="Full sheet height"]','196"');type('input[aria-label="Trimmed off each edge of the sheet"]','0');type('input[aria-label="Waste"]','0');await zz(200);type('input[aria-label="One fold takes off"]','0');`);
  await run("5-questions", `await click('Next: Questions');await until(()=>$('[aria-label="Questions of this job"]'),'questions');return $$('nav button').map(b=>b.textContent)`);
  await run("5b-answered", `for(const c of $$('[aria-label="Questions of this job"] input[type=checkbox]'))if(!c.checked){c.click();await zz(30)};return $('[aria-label="Panels of this job"]').textContent+' '+$('[aria-label="Questions of this job"] [role=status]').textContent`);
  await run("6-files", `await click('Next: Files');await until(()=>$('[aria-label="Release panels"]'),'release');await click('Release P-1');return $('[aria-label="Panels of this job"]').textContent`);
  await run("6b-saved", `await click('Save Whole Job');await until(()=>$('[aria-label="What to do now"]'),'saved');$('[aria-label="What to do now"]').scrollIntoView();const z=await window.__last;window.__zip=z;return [window.__dl,z.length,$('[aria-label="What to do now"]').textContent,$$('nav button').map(b=>b.textContent)]`);
  const zip = await evalJs(`const z=window.__zip;let s='';for(let i=0;i<z.length;i+=30000)s+=String.fromCharCode(...z.subarray(i,i+30000));return btoa(s)`); writeFileSync(`tools/try/${kind}.zip`, Buffer.from(zip, "base64"));
  await run("7-changes", `await click('Next: Changes')`);
  await run("8-close", `$$('[role=dialog] button').find(b=>b.textContent==='Close').click();await zz(400);return $$('[role=dialog]').length+' dialogs'`);
  await sleep(3000); const { readdirSync, statSync } = await import("node:fs"); const dl = process.env.HOME + "/Downloads"; for (const f of readdirSync(dl)) { console.log("DOWNLOADS", f, statSync(dl + "/" + f).isDirectory() ? "folder" : "file"); if (statSync(dl + "/" + f).isDirectory()) console.log("   ", readdirSync(dl + "/" + f).join(" | ")); }
  const { unzipSync } = await import("fflate"); const files = Object.entries(unzipSync(readFileSync(`tools/try/${kind}.zip`))).map(([k, v]) => [`Wall job/${k.normalize("NFD")}`, Buffer.from(v as Uint8Array).toString("base64")]);
  await run("9-folder", `if(!btn('Start a panel job'))throw new Error('no welcome');await click('Start a panel job');const f=${JSON.stringify(files)};const old=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(){if(!this.webkitdirectory)return old.call(this);const all=f.map(([p,b])=>{const x=new File([Uint8Array.from(atob(b),c=>c.charCodeAt(0))],p.split('/').pop());Object.defineProperty(x,'webkitRelativePath',{value:p});return x});Object.defineProperty(this,'files',{value:all});this.onchange()};await click('Open Job Folder');await until(()=>$('[aria-label="Questions of this job"]'),'reopened');return [$('[aria-label="Panels of this job"]').textContent,$$('nav button').map(b=>b.textContent),$('[aria-label="Questions of this job"] [role=status]').textContent]`);
  await run("9b-close", `$$('[role=dialog] button').find(b=>b.textContent==='Close').click();await zz(400);return [$$('[role=dialog]').length+' dialogs',window.__errs]`);
} catch (e) { console.log("FAILED", (e as Error).message); await shot("failed").catch(() => {}); }
stop();
