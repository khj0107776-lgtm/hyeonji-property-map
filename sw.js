/* Cache only an offline notice; do not cache private property, login, or API data. */
const CACHE_PREFIX = "hyeonji-map-pwa-";
const CACHE_NAME = CACHE_PREFIX + "v1";
const OFFLINE_URL = new URL("offline.html", self.registration.scope).href;
const SCOPE_URL = new URL(self.registration.scope);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.add(OFFLINE_URL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
    .map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== SCOPE_URL.origin || !url.pathname.startsWith(SCOPE_URL.pathname)) return;
  event.respondWith(fetch(request).catch(async () => {
    const cached = await caches.match(OFFLINE_URL);
    return cached || new Response("인터넷 연결을 확인하고 다시 접속해 주세요.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }));
});

/* A received in-app reception notification can return the administrator to the map. */
self.addEventListener("notificationclick", (event) => {
  if(event.notification.tag!=="hyeonji-inquiry")return;
  event.notification.close();
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const existing=windows.find(client=>{
      const url=new URL(client.url);
      return url.origin===SCOPE_URL.origin&&url.pathname.startsWith(SCOPE_URL.pathname);
    });
    if(existing){
      await existing.focus();
      existing.postMessage({type:"HYEONJI_OPEN_RECEPTION"});
      return;
    }
    await self.clients.openWindow(SCOPE_URL.href);
  })());
});
