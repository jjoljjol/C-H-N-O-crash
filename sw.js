/*
 * sw.js — C·H·N·O Crash 서비스 워커
 *
 * • 앱 셸(HTML/CSS/JS/아이콘/음료 DB)은 캐시 우선 → 지하·비행기 모드에서도 열린다.
 * • 문서 요청은 네트워크 우선 → 새 버전이 있으면 바로 반영하고, 실패하면 캐시를 쓴다.
 * • 캐시 버전을 올리면 이전 캐시는 activate 에서 지운다.
 * • 바코드 조회(Open Food Facts)는 캐시하지 않는다. 항상 최신 제품 정보를 쓴다.
 */
const VERSION = 'chno-crash-v4';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './docs.css',
  './app-core.js',
  './app.js',
  './js/scanner.js',
  './data/caffeine_beverages_ko.json',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './guide.html',
  './privacy.html',
  './terms.html',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // 광고·오픈DB 등 외부 요청은 그대로 통과

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        // 캐시에도 없고 네트워크도 끊긴 경우: respondWith가 거부된 프라미스로 끝나지 않도록
        .catch(() => Response.error());
    })
  );
});
