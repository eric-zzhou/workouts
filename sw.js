// The cache always holds a page together with every file it names, so what is in it works offline.
const CACHE = 'app'
const PAGE = self.registration.scope

/** the files of this app that a page names; vite lists every chunk in it */
const filesOf = (html) =>
  Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g), ([, path]) => new URL(path, PAGE).href).filter(
    (url) => url.startsWith(PAGE) && url !== PAGE,
  )

async function load(url, options) {
  const response = await fetch(url, options)
  if (!response.ok || response.redirected) throw new Error(`${url} answered ${response.status}`)
  return response
}

/** Fetches the newest page for the next launch, and drops the files that only an older page than this one named. */
async function refresh() {
  const cache = await caches.open(CACHE)
  const current = await cache.match(PAGE)
  if (current) {
    const files = filesOf(await current.text())
    const old = (await cache.keys()).filter(({ url }) => url !== PAGE && !files.includes(url))
    await Promise.all(old.map((request) => cache.delete(request)))
  }

  const page = await load(PAGE, { cache: 'no-cache' })
  const files = filesOf(await page.clone().text())
  // names under assets/ change with the content; a page without any is the dev server's
  const assets = files.filter((url) => url.startsWith(`${PAGE}assets/`))
  if (!assets.length) throw new Error('Not a built page')
  await Promise.all(
    files.map(async (url) => {
      if (!assets.includes(url)) return load(url, { cache: 'no-cache' }).then((file) => cache.put(url, file), () => {})
      if (!(await cache.match(url))) await cache.put(url, await load(url))
    }),
  )
  // last, so a refresh that breaks off leaves the page before it whole
  await cache.put(PAGE, page)
}

// one at a time, also across an old and a new version of this worker
const refreshInTurn = () => navigator.locks.request(CACHE, refresh).catch(() => {})

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(refreshInTurn())
})

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = request.url.replace(/[?#].*/, '').replace(/index\.html$/, '')
  if (request.method !== 'GET' || !url.startsWith(PAGE) || url === `${PAGE}sw.js`) return
  event.respondWith(
    caches.match(url, { cacheName: CACHE, ignoreVary: true }).then(
      (cached) => cached ?? fetch(request),
      () => fetch(request),
    ),
  )
  if (url === PAGE) event.waitUntil(refreshInTurn())
})

self.addEventListener('push', (event) => {
  // iOS revokes the subscription after pushes that show nothing, so never throw here
  let data
  try {
    data = event.data.json()
  } catch {
    data = null
  }
  event.waitUntil(
    self.registration.showNotification(data?.title || 'Rest over', {
      body: data?.body || '',
      tag: data?.tag || 'rest',
      renotify: true, // same tag, so a repeat would otherwise replace it silently
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windows) => {
        // matchAll covers the whole origin, not just this app
        const open = windows.find((w) => w.url.startsWith(self.registration.scope))
        return open ? open.focus() : self.clients.openWindow(self.registration.scope)
      }),
  )
})
