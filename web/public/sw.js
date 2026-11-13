// Service worker do Whallet. Guarda só a casca do app (HTML, JS, CSS, ícones) para abrir rápido e sem rede.
// Dados e sessão nunca passam por aqui: /api, /auth, /mcp, /webhooks e /health vão sempre direto à rede.
const STATIC = "whallet-static-v1"; // /_next/static: nome com hash, nunca muda
const PAGES = "whallet-pages-v2"; // HTML e o resto da casca: a rede manda, o cache é reserva
const OFFLINE = "/offline.html";
const PRIVATE = /^\/(api|auth|mcp|webhooks|health)(\/|$)/;
const MAX_STATIC = 150;

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(PAGES)
			.then((cache) => cache.addAll([OFFLINE, "/logo.svg"]))
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((names) => Promise.all(names.filter((n) => n !== STATIC && n !== PAGES).map((n) => caches.delete(n))))
			.then(() => self.clients.claim()),
	);
});

async function store(name, request, response) {
	if (!response.ok || response.type !== "basic") return;
	const cache = await caches.open(name);
	await cache.put(request, response);
	if (name !== STATIC) return;
	// Cada deploy traz arquivos novos: os mais antigos saem.
	const keys = await cache.keys();
	await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_STATIC)).map((key) => cache.delete(key)));
}

async function cacheFirst(event) {
	const cached = await caches.match(event.request);
	if (cached) return cached;
	const response = await fetch(event.request);
	event.waitUntil(store(STATIC, event.request, response.clone()));
	return response;
}

async function networkFirst(event) {
	try {
		const response = await fetch(event.request);
		event.waitUntil(store(PAGES, event.request, response.clone()));
		return response;
	} catch (error) {
		const cached = await caches.match(event.request, { ignoreSearch: event.request.mode === "navigate" });
		if (cached) return cached;
		if (event.request.mode === "navigate") {
			const offline = await caches.match(OFFLINE);
			if (offline) return offline;
		}
		throw error;
	}
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== self.location.origin || PRIVATE.test(url.pathname)) return;
	event.respondWith(url.pathname.startsWith("/_next/static/") ? cacheFirst(event) : networkFirst(event));
});
