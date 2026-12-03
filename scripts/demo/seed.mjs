// Fills a demo database with anonymised data taken from a real Filmoteca instance.
//
//   SOURCE_DATABASE_URL=postgres://…real…  DATABASE_URL=postgres://…demo…  node scripts/demo/seed.mjs
//
// Only a handful of films, and the best known ones: the demo shows how the app
// looks, not anyone's collection. EXCLUDE_IMDB_FILE can point to a JSON list
// ([{ "imdbId": "tt…" }, …] or ["tt…", …]) of films to leave out.
//
// What is copied as-is: the films themselves (title, year, plot, cast, directors,
// TMDB/IMDb data and poster URLs) and the alternative TMDB posters. That is all
// public catalogue data.
//
// What is invented or shuffled, so the demo says nothing about the owner:
//   - ratings are shuffled between films (the overall distribution survives);
//   - viewing dates are random dates in the last three years;
//   - watch formats are shuffled;
//   - reviews and notes are dropped; a few films get a generic sample review;
//   - which films are on the watchlist or discarded only depends on how
//     well known they are (IMDb votes), not on the owner's choices.
// Never copied: Blu-ray purchases, cinema listings, credentials, uploaded images
// (Cloudinary) and anything else that is not a film.
//
// Placeholder data: the Blu-ray releases in Discover are a few of the demo's
// own watched films with invented dates and editions.
//
// The demo database is wiped first. The seed is fixed, so two runs give the
// same demo.

import fs from "node:fs";
import { PrismaClient } from "../../lib/generated/prisma/index.js";

const SOURCE = process.env.SOURCE_DATABASE_URL;
const TARGET = process.env.DATABASE_URL;
if (!SOURCE || !TARGET) {
  console.error("Set SOURCE_DATABASE_URL (real instance) and DATABASE_URL (demo database).");
  process.exit(1);
}
if (SOURCE === TARGET) {
  console.error("SOURCE_DATABASE_URL and DATABASE_URL are the same database. Refusing to wipe it.");
  process.exit(1);
}

const LIMITS = { watched: 16, watchlist: 8, discarded: 4 };
const PUBLIC_POSTER_HOSTS = ["https://image.tmdb.org/", "https://m.media-amazon.com/"];

// In Spanish, like the demo's interface and the sample films' titles and plots.
const SAMPLE_REVIEWS = [
  "Mejor en un segundo visionado: el último acto pesa mucho más cuando sabes adónde va.",
  "Preciosa de ver, algo larga en el tramo central. La banda sonora sostiene mucho.",
  "De las que te dan ganas de ir más al cine.",
];

// Small seeded PRNG (mulberry32) so the demo is reproducible.
let state = 20261203;
function rand() {
  state |= 0;
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const randomDate = (daysBack) => {
  const d = new Date(Date.now() - Math.floor(rand() * daysBack) * 86_400_000);
  d.setUTCHours(20, 0, 0, 0);
  return d;
};

const source = new PrismaClient({ datasourceUrl: SOURCE });
const target = new PrismaClient({ datasourceUrl: TARGET });

const hasPublicPoster = (m) => PUBLIC_POSTER_HOSTS.some((h) => m.posterUrl?.startsWith(h));
const excluded = new Set(
  process.env.EXCLUDE_IMDB_FILE
    ? JSON.parse(fs.readFileSync(process.env.EXCLUDE_IMDB_FILE, "utf8")).map((x) => (typeof x === "string" ? x : x.imdbId))
    : [],
);

async function main() {
  const all = (await source.movie.findMany({ include: { collections: { select: { name: true } } } }))
    .filter((m) => hasPublicPoster(m) && !excluded.has(m.imdbId));

  // The best known films of each list: generic, recognisable, and no choice of the owner's.
  const pick = (status, n) =>
    all
      .filter((m) => m.status === status && m.imdbVotes)
      .sort((a, b) => (b.imdbVotes ?? 0) - (a.imdbVotes ?? 0))
      .slice(0, n);
  const popularWatched = pick("vista", LIMITS.watched + LIMITS.discarded);
  const watched = popularWatched.slice(0, LIMITS.watched);
  const watchlist = pick("pendiente", LIMITS.watchlist);
  // Discarded films rarely have IMDb data; the next best known watched ones
  // stand in for them (statuses are invented anyway).
  const discarded = popularWatched.slice(LIMITS.watched);

  const ratings = shuffle(watched.map((m) => m.myRating));
  const formats = shuffle(watched.map((m) => m.watchFormat));
  const reviewed = new Set(shuffle(watched.map((m) => m.imdbId)).slice(0, SAMPLE_REVIEWS.length));

  console.log(`Source: ${all.length} films with public posters.`);
  console.log(`Demo: ${watched.length} watched, ${watchlist.length} on the watchlist, ${discarded.length} discarded.`);

  // Wipe the demo database (children first).
  await target.blurayRelease.deleteMany();
  await target.viewing.deleteMany();
  await target.image.deleteMany();
  await target.movie.deleteMany();
  await target.collection.deleteMany();

  const catalogue = (m) => ({
    imdbId: m.imdbId,
    title: m.title,
    originalTitle: m.originalTitle,
    year: m.year,
    releaseDate: m.releaseDate,
    durationMin: m.durationMin,
    genres: m.genres,
    directors: m.directors,
    cast: m.cast,
    plot: m.plot,
    posterUrl: m.posterUrl,
    imdbRating: m.imdbRating,
    imdbVotes: m.imdbVotes,
    country: m.country,
    language: m.language,
    rated: m.rated,
    trailerKey: m.trailerKey,
    visualTone: m.visualTone,
    importedFromImdb: m.importedFromImdb,
  });

  const created = new Map(); // imdbId -> new id
  let reviewIndex = 0;
  let viewings = 0;

  for (const [i, m] of watched.entries()) {
    const watchedAt = randomDate(3 * 365);
    const myRating = ratings[i];
    const row = await target.movie.create({
      data: {
        ...catalogue(m),
        status: "vista",
        myRating,
        watchedAt,
        watchFormat: formats[i],
        review: reviewed.has(m.imdbId) ? SAMPLE_REVIEWS[reviewIndex++] : null,
      },
    });
    created.set(m.imdbId, row.id);
    // The latest viewing lives on the film itself (watchedAt); the viewings
    // table only holds the other times. About one film in eight gets one.
    if (rand() < 0.12) {
      const earlier = new Date(watchedAt.getTime() - (60 + Math.floor(rand() * 600)) * 86_400_000);
      await target.viewing.create({ data: { movieId: row.id, watchedAt: earlier, myRating } });
      viewings++;
    }
  }
  for (const m of watchlist) {
    const row = await target.movie.create({ data: { ...catalogue(m), status: "pendiente" } });
    created.set(m.imdbId, row.id);
  }
  for (const m of discarded) {
    const row = await target.movie.create({ data: { ...catalogue(m), status: "descartada" } });
    created.set(m.imdbId, row.id);
  }

  // Alternative posters: only TMDB ones, only for films in the demo.
  const sourceIds = new Map(all.map((m) => [m.id, m.imdbId]));
  const images = await source.image.findMany({ where: { url: { startsWith: "https://image.tmdb.org/" } } });
  let imageCount = 0;
  for (const img of images) {
    const newId = created.get(sourceIds.get(img.movieId));
    if (!newId) continue;
    await target.image.create({
      data: { movieId: newId, publicId: img.publicId, url: img.url, width: img.width, height: img.height, type: img.type },
    });
    imageCount++;
  }

  // Collections (franchises): public data, only the films that made it into the demo.
  const byCollection = new Map();
  for (const m of [...watched, ...watchlist, ...discarded]) {
    for (const c of m.collections) {
      if (!byCollection.has(c.name)) byCollection.set(c.name, []);
      byCollection.get(c.name).push(created.get(m.imdbId));
    }
  }
  for (const [name, ids] of byCollection) {
    await target.collection.create({ data: { name, movies: { connect: ids.map((id) => ({ id })) } } });
  }

  // Blu-ray releases: placeholders built from six of the watched films, spread
  // over the last four months and the next one, so some are out and some are
  // coming. Links go to IMDb, which every film has.
  const EDITIONS = ["Castellano Dolby Atmos", "Castellano DTS-HD MA 5.1", "Castellano Dolby TrueHD 7.1"];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const releases = watched.filter((m) => m.imdbRating >= 7.5).slice(0, 6);
  for (const [i, m] of releases.entries()) {
    const releaseDate = new Date(today.getTime() + (30 - i * 25) * 86_400_000);
    await target.blurayRelease.create({
      data: {
        mubisUrl: `https://www.imdb.com/title/${m.imdbId}/`,
        title: `${m.title} (4K Ultra HD)`,
        releaseDate,
        audio: EDITIONS[i % EDITIONS.length],
        castellano: true,
        imdbId: m.imdbId,
        imdbRating: m.imdbRating,
        posterUrl: m.posterUrl,
        checkedAt: today,
      },
    });
  }

  console.log(`Created ${releases.length} placeholder Blu-ray releases.`);
  console.log(`Created ${viewings} rewatches, ${imageCount} alternative posters, ${byCollection.size} collections.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await source.$disconnect();
    await target.$disconnect();
  });
