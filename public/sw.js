/**
 * Service worker: makes a return visit start fast.
 *
 * The expensive part of this site is not the HTML, it is the ~10 MB Pyodide
 * runtime plus whatever wheels a lesson pulls in — numpy, pandas, scikit-learn
 * and matplotlib are tens of megabytes more. All of it is immutable for a given
 * Pyodide version, so it is cached permanently and served from disk on every
 * later visit. The Python worker is a controlled client, so its fetches for the
 * runtime pass through here. When the site moves to a newer Pyodide, storing the
 * first file of that release drops the previous one.
 *
 * Astro's own assets are content-hashed, so those are served from cache too.
 * Everything whose URL survives a deploy — pages, the Python worker, the search
 * index — is network-first: a new page paired with last week's worker or index
 * would be worse than a slower load. The cached copy is for being offline.
 */

const VERSION = "v1";
const RUNTIME_CACHE = `lpai-pyodide-${VERSION}`;
const ASSET_CACHE = `lpai-assets-${VERSION}`;
const PAGE_CACHE = `lpai-pages-${VERSION}`;
const KEEP = new Set([RUNTIME_CACHE, ASSET_CACHE, PAGE_CACHE]);

/**
 * Copies are stored by this worker but asked for by pages, whose requests carry
 * different headers. A static file is the same for all of them, so `Vary` must
 * not turn a stored copy into a miss.
 */
const MATCH = { ignoreVary: true };

/** The immutable Python runtime and its wheels. */
const isPyodide = (url) =>
  url.hostname === "cdn.jsdelivr.net" && url.pathname.startsWith("/pyodide/");

/** Content-hashed by Astro: a given URL never changes what it returns. */
const isHashed = (url) => url.pathname.includes("/_astro/");

/** Static files whose names stay the same from one deploy to the next. */
const isAsset = (url) =>
  url.pathname.includes("/pagefind/") ||
  /\.(?:css|js|mjs|woff2?|png|svg|jpg|jpeg|webp|ico)$/.test(url.pathname);

/** "https://…/pyodide/v1.2.3/" for a runtime URL: everything one release shares. */
const releaseOf = (url) => /^.*?\/pyodide\/[^/]+\//.exec(url)?.[0];

/** Drops cached runtime files that belong to a release other than `url`'s. */
async function pruneOldRuntimes(url) {
  const cache = await caches.open(RUNTIME_CACHE);
  const current = releaseOf(url);
  for (const request of await cache.keys()) {
    if (releaseOf(request.url) !== current) await cache.delete(request);
  }
}

self.addEventListener("install", (event) => {
  // A new worker should take over rather than wait for every tab to close.
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("lpai-") && !KEEP.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

/** Serve from cache when we have it; otherwise fetch once and keep it. */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, MATCH);
  if (hit) return hit;

  const response = await fetch(request);
  // Opaque responses have status 0 and an unknown body, so they are not stored.
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

/** Prefer the network so a deploy lands at once; fall back to the last copy. */
async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    // Links omit the trailing slash that GitHub Pages redirects to, so the copy
    // may be filed under the other spelling.
    const hit = (await cache.match(request, MATCH)) ?? (await cache.match(`${request.url.replace(/[?#].*$/, "")}/`, MATCH));
    if (hit) return hit;
    throw error;
  }
}

/**
 * The first page a reader opens loads before this worker controls it, so
 * nothing it fetched passed through here. The page sends us that list once we
 * are active, which is what makes the first visit — not the second — enough to
 * work offline.
 */
self.addEventListener("message", (event) => {
  if (event.data?.type !== "keep") return;
  event.waitUntil(
    Promise.allSettled(
      event.data.urls.map(async (href) => {
        const url = new URL(href);
        if (isPyodide(url)) return cacheFirst(new Request(href), RUNTIME_CACHE);
        if (url.origin !== self.location.origin) return;
        const page = href === event.data.page;
        const cache = await caches.open(page ? PAGE_CACHE : ASSET_CACHE);
        if (!page && (await cache.match(href, MATCH))) return;
        await cache.add(href);
      }),
    ),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  if (isPyodide(url)) {
    event.respondWith(cacheFirst(request, RUNTIME_CACHE));
    if (url.pathname.endsWith("/pyodide.mjs")) event.waitUntil(pruneOldRuntimes(request.url));
    return;
  }

  // Leave every other cross-origin request alone.
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, PAGE_CACHE));
    return;
  }

  if (isHashed(url)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
  } else if (isAsset(url)) {
    event.respondWith(networkFirst(request, ASSET_CACHE));
  }
});
