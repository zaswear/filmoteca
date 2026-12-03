#!/usr/bin/env bash
# Builds the read-only demo that is published on GitHub Pages.
#
#   DATABASE_URL=postgres://…demo…  scripts/demo/build.sh [output-dir]
#
# 1. Copies the app to .demo-work/ and patches the copy only: no login (the
#    proxy lets everything through), basePath /filmoteca with trailing slashes
#    (so URLs match the folders GitHub Pages serves), the whole diary on one
#    page, and images served straight from TMDB/IMDb instead of the Next image
#    optimizer.
# 2. Builds it, starts it, and saves every page reachable from the home page
#    as static HTML (scripts/demo/crawl.mjs).
# 3. Post-processes the HTML (scripts/demo/postprocess.mjs): demo badge,
#    full-page navigation, and the write actions hidden or blocked.
#
# KEEP=1 leaves .demo-work/ in place to look at the build or server.log.
#
# The database must already hold demo data: see scripts/demo/seed.mjs.
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the demo database}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(realpath -m "${1:-$ROOT/demo-dist}")"
BASE=/filmoteca
PORT="${PORT:-3917}"
WORK="$ROOT/.demo-work"   # inside the repo so Next finds node_modules; gitignored
trap 'kill "${SERVER_PID:-}" 2>/dev/null || true; [ -n "${KEEP:-}" ] || rm -rf "$WORK"' EXIT

echo "→ copying the app to $WORK"
rm -rf "$WORK" && mkdir -p "$WORK"
# Tracked and new files, as they are on disk (a file deleted but not yet committed is skipped).
( cd "$ROOT" && git ls-files -z --cached --others --exclude-standard -- . ':!:scripts/demo' \
    | xargs -0 sh -c 'for f; do [ -e "$f" ] && cp --parents "$f" "$0"; done; true' "$WORK" )
# Without its own lockfile the copy resolves node_modules from the repo root.
rm -f "$WORK/package-lock.json"

echo "→ patching the copy (no login, basePath, unoptimized images)"
cat > "$WORK/proxy.ts" <<'EOF'
import { NextResponse } from "next/server";
// Demo build: no login. The real proxy.ts is untouched in the repo.
export default function proxy() {
  return NextResponse.next();
}
EOF
node - "$WORK/next.config.mjs" "$BASE" <<'EOF'
const fs = require("fs");
const [file, base] = process.argv.slice(2);
let s = fs.readFileSync(file, "utf8");
s = s.replace("const nextConfig = {", `const nextConfig = {\n  basePath: "${base}",\n  trailingSlash: true,`);
s = s.replace("images: {", "images: {\n    unoptimized: true,");
fs.writeFileSync(file, s);
EOF

# A static host cannot serve ?page=2: the whole diary goes on one page.
sed -i -E 's/^export const (GRID|LIST)_PAGE = [0-9]+;/export const \1_PAGE = 1000;/' "$WORK/lib/movie-query.ts"
grep -q "GRID_PAGE = 1000" "$WORK/lib/movie-query.ts" || { echo "could not patch the page size" >&2; exit 1; }

# data/suggestions.json is generated from the owner's taste: the demo shows a
# few well-known titles instead.
cp "$ROOT/scripts/demo/sample-suggestions.json" "$WORK/data/suggestions.json"

export NEXT_PUBLIC_APP_LOCALE=es   # the sample data (titles, plots) is in Spanish
export NEXT_PUBLIC_APP_NAME="Filmoteca"
export NEXT_PUBLIC_APP_TAGLINE="Diario de cine · demo"
export NEXT_PUBLIC_APP_URL="https://zaswear.github.io$BASE"
export NEXT_PUBLIC_APP_AUTHOR=""
export NEXT_PUBLIC_BUGSNAG_API_KEY=""
export NEXT_PUBLIC_CINEMA_CITIES="Madrid"   # one placeholder city for the sample listings
export NEXTAUTH_SECRET="demo-build-not-a-secret"
export NEXTAUTH_URL="http://localhost:$PORT$BASE/api/auth"
export DATABASE_URL_UNPOOLED="$DATABASE_URL"

echo "→ building"
( cd "$WORK" && npx prisma generate >/dev/null && npx next build )

echo "→ starting on :$PORT"
if curl -s -o /dev/null "http://localhost:$PORT"; then
  echo "port $PORT is already in use; set PORT to a free one" >&2
  exit 1
fi
# exec, so that $! is the server itself and the trap really stops it.
( cd "$WORK" && exec node "$ROOT/node_modules/next/dist/bin/next" start -p "$PORT" >"$WORK/server.log" 2>&1 ) &
SERVER_PID=$!
for _ in $(seq 60); do
  curl -fsS -o /dev/null "http://localhost:$PORT$BASE" && break
  sleep 1
done

echo "→ listing pages the links alone do not reach, and the sample cinema listings"
# The cinema listings are fetched by the browser from /api/cartelera, which a
# static host cannot answer: the demo serves a fixed file instead (see
# postprocess.mjs). Placeholders: five films from the demo's watchlist, at two
# made-up cinemas. Only the times are shown, so the file never goes stale.
node -e '
const fs = require("fs");
const [client, base, extraFile, carteleraFile] = process.argv.slice(1);
const { PrismaClient } = require(client);
const db = new PrismaClient();
(async () => {
  const rows = await db.movie.findMany({ select: { id: true } });
  const routes = ["/login", "/stats", "/watchlist", "/que-ver", "/descubrir", "/descubrir/sugerencias",
    "/sugerencias"];
  fs.writeFileSync(extraFile, [...routes, ...rows.map((r) => `/peliculas/${r.id}`)].join("\n"));

  const films = await db.movie.findMany({
    where: { status: "pendiente", posterUrl: { not: null } },
    orderBy: { imdbVotes: "desc" },
    take: 5,
  });
  const cinemas = ["Cine Centro", "Cines Plaza"];
  const times = [["17:30", "20:15"], ["18:00", "22:30"], ["16:45", "19:30", "22:00"]];
  let id = 1;
  const movies = films.map((m, i) => ({
    id: i + 1,
    title: m.title,
    url: `${base}/peliculas/${m.id}/`,
    posterUrl: m.posterUrl,
    showtimes: cinemas.slice(0, 1 + (i % 2)).flatMap((cinemaName, c) =>
      times[(i + c) % times.length].map((startTime) => ({
        id: id++, cinemaName, city: "Madrid", startTime, date: "2026-01-01", ticketUrl: null,
      }))),
  }));
  fs.writeFileSync(carteleraFile, JSON.stringify({ success: true, movies }));
  await db.$disconnect();
})();
' "$WORK/lib/generated/prisma" "$BASE" "$WORK/extra-paths.txt" "$WORK/demo-cartelera.json"

echo "→ crawling"
rm -rf "$OUT"
node "$ROOT/scripts/demo/crawl.mjs" "http://localhost:$PORT" "$BASE" "$OUT" "$WORK/.next" "$WORK/extra-paths.txt"

cp "$WORK/demo-cartelera.json" "$OUT/demo-cartelera.json"

echo "→ post-processing"
node "$ROOT/scripts/demo/postprocess.mjs" "$OUT" "$BASE"
touch "$OUT/.nojekyll"
echo "✓ demo in $OUT"
