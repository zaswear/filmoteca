// Turns the crawled pages into a read-only demo.
//
//   node scripts/demo/postprocess.mjs <outDir> <basePath>
//
// Adds to every page, at the top of <head>:
//   - a fetch shim: an empty session for next-auth, the sample cinema listings
//     that build.sh saved, and a polite error for any other /api/ call, which
//     a static host cannot answer;
//   - full-page navigation for same-site links, so the client router never asks
//     for RSC payloads that do not exist here;
//   - a click guard on the buttons that would write data (add to watchlist,
//     recommend, mark as watched…): they show a "read-only demo" note instead;
//   - a pretend login: until you sign in, every page sends you to the login
//     page, which lets in any username and password (kept for the browser
//     tab, in sessionStorage); "sign out" takes you back to it;
//   - CSS that hides what writes data (log a film, edit, delete, settings,
//     search);
// and a small "demo" badge at the bottom right.

import fs from "node:fs";
import path from "node:path";

const [outDir, base] = process.argv.slice(2);
const REPO = "https://github.com/zaswear/filmoteca";

const head = `<script>(()=>{
const LOGIN="${base}/login/",KEY="filmoteca-demo-login";
const signedIn=()=>{try{return sessionStorage.getItem(KEY)==="1"}catch{return true}};
const here=location.pathname;
if(here!==LOGIN&&!signedIn()){location.replace(LOGIN+"?callbackUrl="+encodeURIComponent(here+location.hash));return}
const json=(b,s=200)=>Promise.resolve(new Response(JSON.stringify(b),{status:s,headers:{"content-type":"application/json"}}));
const f=window.fetch;
window.fetch=function(i,o){const u=typeof i==="string"?i:(i&&i.url)||String(i);
if(u.includes("/api/auth/session"))return json({});
if(u.includes("/api/cartelera"))return f("${base}/demo-cartelera.json");
if(u.includes("/api/"))return json({error:"Read-only demo"},503);
return f.apply(this,arguments)};
const enter=()=>{try{sessionStorage.setItem(KEY,"1")}catch{}
const next=new URLSearchParams(location.search).get("callbackUrl")||"";
location.assign(next.startsWith("${base}/")&&!next.startsWith(LOGIN)?next:"${base}/")};
if(here===LOGIN){
document.addEventListener("submit",e=>{e.preventDefault();e.stopPropagation();enter()},true);
document.addEventListener("click",e=>{if(e.target.closest&&e.target.closest("form button[type=submit]")){e.preventDefault();e.stopPropagation();enter()}},true);}
document.addEventListener("click",e=>{if(!(e.target.closest&&e.target.closest("button:has(.lucide-log-out)")))return;
e.preventDefault();e.stopPropagation();try{sessionStorage.removeItem(KEY)}catch{}location.assign(LOGIN)},true);
document.addEventListener("click",e=>{const a=e.target.closest&&e.target.closest("a[href]");
if(!a||a.target==="_blank"||e.metaKey||e.ctrlKey||e.shiftKey||e.button!==0)return;
const u=new URL(a.href,location.href);if(u.origin!==location.origin)return;
if(u.pathname===location.pathname&&u.hash)return;
e.preventDefault();e.stopPropagation();location.assign(u.href)},true);
const BLOCK=/^(Recomiéndame|Recargar sugerencias|Añadir a pendientes|No me interesa|Watchlist|Vista|Recommend me|Reload suggestions|Add to watchlist|Not interested|Watched)$/i;
let toastTimer;
const toast=()=>{let t=document.querySelector(".demo-toast");if(!t){t=document.createElement("div");t.className="demo-toast";t.setAttribute("role","status");t.textContent="Demo de solo lectura: esta acción no hace nada aquí.";document.body.append(t)}
t.classList.add("on");clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove("on"),2600)};
document.addEventListener("click",e=>{const b=e.target.closest&&e.target.closest("button");if(!b)return;
const label=(b.innerText||b.getAttribute("aria-label")||"").trim();if(!BLOCK.test(label))return;
e.preventDefault();e.stopPropagation();toast()},true);
})();</script>
<style>
a[href*="/peliculas/nueva"],a[href*="/ajustes"],a[href*="/editar"],
:is(a,button):has(.lucide-pencil),button:has(.lucide-trash-2),
button:has(.lucide-search){display:none!important}
form:has(#username)::after{content:"Demo: entra con cualquier usuario y contraseña.";display:block;margin-top:1.25rem;text-align:center;font:500 12px/1.4 ui-monospace,monospace;color:var(--text-faint,#8a847c)}
.demo-badge{position:fixed;right:16px;bottom:16px;z-index:9999;display:flex;gap:.6em;align-items:center;
padding:.55em .9em;border-radius:999px;background:#1a1714;color:#f3efe8;font:500 12px/1.2 ui-monospace,monospace;
box-shadow:0 4px 14px rgba(0,0,0,.18)}
.demo-toast{position:fixed;left:50%;bottom:64px;z-index:9999;transform:translate(-50%,12px);opacity:0;pointer-events:none;
padding:.7em 1em;border-radius:8px;background:#1a1714;color:#f3efe8;font:500 13px/1.3 ui-monospace,monospace;transition:opacity .2s,transform .2s}
.demo-toast.on{opacity:1;transform:translate(-50%,0)}
.demo-badge a{color:#f3b8a8;text-decoration:none}.demo-badge a:hover{text-decoration:underline}
</style>`;

const badge = `<div class="demo-badge" role="note">Demo · datos de ejemplo, solo lectura · <a href="${REPO}" target="_blank" rel="noopener">Código ↗</a></div>`;

let count = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "_next") walk(p);
    } else if (entry.name === "index.html") {
      let html = fs.readFileSync(p, "utf8");
      html = html.replace(/<head>/, `<head>${head}`);
      html = html.replace(/<\/body>/, `${badge}</body>`);
      fs.writeFileSync(p, html);
      count++;
    }
  }
}
walk(outDir);
console.log(`  ${count} pages patched`);
