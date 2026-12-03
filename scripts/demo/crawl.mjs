// Saves a running Filmoteca as static files.
//
//   node scripts/demo/crawl.mjs <origin> <basePath> <outDir> <nextDir> [extraPaths.txt]
//
// Starts at <basePath> and follows every same-site link without a query
// string, plus the paths listed in extraPaths.txt (one per line, without the
// basePath): pages only reachable through a query string, like the film pages
// past the first page of the diary. Redirects inside the site are followed.
// Each page is saved as <path>/index.html so GitHub Pages serves it at
// the same URL. Other files under the basePath (icons, manifest…) are saved as
// they are, and the whole .next/static folder is copied to _next/static, which
// covers the chunks the browser loads on demand.

import fs from "node:fs";
import path from "node:path";

const [origin, base, outDir, nextDir, extraFile] = process.argv.slice(2);
if (!origin || !base || !outDir || !nextDir) {
  console.error("usage: crawl.mjs <origin> <basePath> <outDir> <nextDir>");
  process.exit(1);
}

// Pages that write data. The login page is kept: the demo shows it, and
// postprocess.mjs makes it let anyone in.
const SKIP = [/\/api\//, /\/editar/, /\/nueva/, /\/admin/, /\/ajustes/, /\/_next\//];

// Built with trailingSlash: every page URL ends in "/", files do not.
const normalise = (p) => (p.endsWith("/") || /\.[a-z0-9]+$/i.test(p) ? p : `${p}/`);

const seen = new Set();
const queue = [`${base}/`];
if (extraFile) {
  for (const line of fs.readFileSync(extraFile, "utf8").split("\n")) {
    if (line.trim()) queue.push(normalise(base + line.trim()));
  }
}
let pages = 0;
let files = 0;

function target(urlPath, isHtml) {
  const rel = urlPath.slice(base.length).replace(/^\/+/, "");
  return isHtml ? path.join(outDir, rel, "index.html") : path.join(outDir, rel);
}

function links(html) {
  const found = new Set();
  for (const m of html.matchAll(/(?:href|src)="([^"#]+)"/g)) {
    let u = m[1].replaceAll("&amp;", "&");
    if (u.startsWith(origin)) u = u.slice(origin.length);
    if (!u.startsWith(`${base}/`) && u !== base) continue;
    if (u.includes("?")) continue;
    if (SKIP.some((re) => re.test(u))) continue;
    found.add(normalise(u));
  }
  return found;
}

while (queue.length) {
  const urlPath = queue.shift();
  if (seen.has(urlPath)) continue;
  seen.add(urlPath);

  const res = await fetch(origin + urlPath, { redirect: "manual" });
  const location = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && location) {
    const next = normalise(new URL(location, origin + urlPath).pathname);
    if (next.startsWith(base) && !seen.has(next)) queue.push(next);
    // Leave a redirect page behind so the old URL keeps working.
    const file = target(urlPath, true);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `<!doctype html><meta http-equiv="refresh" content="0; url=${next}"><link rel="canonical" href="${next}">`);
    continue;
  }
  if (res.status !== 200) {
    console.warn(`  ${res.status} ${urlPath}`);
    continue;
  }
  const type = res.headers.get("content-type") || "";
  const isHtml = type.includes("text/html");
  const file = target(urlPath, isHtml);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  if (isHtml) {
    const html = await res.text();
    fs.writeFileSync(file, html);
    pages++;
    for (const l of links(html)) if (!seen.has(l)) queue.push(l);
  } else {
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    files++;
  }
}

fs.cpSync(path.join(nextDir, "static"), path.join(outDir, "_next", "static"), { recursive: true });
console.log(`  ${pages} pages, ${files} other files, plus _next/static`);
