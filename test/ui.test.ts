import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.WHALLET_TODAY = "2026-11-13";

const { openDb } = await import("../src/db.ts");
const { createApp } = await import("../src/server.ts");
const { createAttemptLimiter, createSession, sessionKey, validSession } = await import("../src/session.ts");

const TOKEN = "token-de-teste-1234567890";
const UI = { username: "dono", password: "senha-de-teste" };

// Export estático de mentira (TMPDIR aponta para uma pasta gravável onde /tmp não é).
const webDir = mkdtempSync(join(tmpdir(), "whallet-web-"));
mkdirSync(join(webDir, "lancamentos"));
mkdirSync(join(webDir, "_next", "static"), { recursive: true });
writeFileSync(join(webDir, "index.html"), "<h1>Início</h1>");
writeFileSync(join(webDir, "404.html"), "<h1>Página não encontrada</h1>");
writeFileSync(join(webDir, "lancamentos", "index.html"), "<h1>Lançamentos</h1>");
writeFileSync(join(webDir, "_next", "static", "app.js"), "console.log('oi')");
writeFileSync(join(webDir, "sw.js"), "self.addEventListener('fetch', () => {})");
writeFileSync(join(webDir, "manifest.webmanifest"), JSON.stringify({ name: "Whallet", start_url: "/" }));
writeFileSync(join(webDir, "icon-192.png"), "png");
after(() => rmSync(webDir, { recursive: true, force: true }));

const newApp = (options: object = { ...UI, webDir }) =>
	createApp({ db: openDb(":memory:"), ai: null, pluggy: null }, TOKEN, options);
const app = newApp();
const json = { "content-type": "application/json" };

const login = (target = app, body: object = UI, headers: Record<string, string> = {}) =>
	target.request("/auth/login", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify(body) });

/** Faz login e devolve o header Cookie para as próximas requisições. */
async function sessionCookie(target = app, body: object = UI): Promise<string> {
	const res = await login(target, body);
	assert.equal(res.status, 200);
	return String(res.headers.get("set-cookie")).split(";")[0];
}

test("login certo: cookie HttpOnly, SameSite=Strict, 30 dias; Secure só por https", async () => {
	const res = await login();
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { authenticated: true, username: "dono" });
	const cookie = String(res.headers.get("set-cookie"));
	assert.match(cookie, /^whallet_session=\d+\.[\w-]{43};/);
	assert.match(cookie, /HttpOnly/);
	assert.match(cookie, /SameSite=Strict/);
	assert.match(cookie, /Path=\//);
	assert.match(cookie, /Max-Age=2592000/);
	assert.doesNotMatch(cookie, /Secure/);
	const https = await login(app, UI, { "x-forwarded-proto": "https" });
	assert.match(String(https.headers.get("set-cookie")), /Secure/);
});

test("login errado: 401 sem cookie; sem UI_PASSWORD: erro claro", async () => {
	for (const body of [{ ...UI, password: "errada" }, { ...UI, username: "outro" }, { username: "dono" }, {}]) {
		const res = await login(newApp(), body);
		assert.equal(res.status, 401);
		assert.equal(res.headers.get("set-cookie"), null);
		assert.match(((await res.json()) as { error: string }).error, /incorretos/);
	}
	const off = await login(newApp({ webDir }));
	assert.equal(off.status, 503);
	assert.match(((await off.json()) as { error: string }).error, /Acesso pela UI desligado: defina UI_PASSWORD/);
});

test("muitas tentativas erradas do mesmo IP: 429, até com a senha certa; outro IP segue", async () => {
	const target = newApp();
	const from = (ip: string) => ({ "x-forwarded-for": ip });
	for (let i = 0; i < 10; i++)
		assert.equal((await login(target, { ...UI, password: "x" }, from("10.0.0.1"))).status, 401);
	const blocked = await login(target, UI, from("10.0.0.1"));
	assert.equal(blocked.status, 429);
	assert.match(((await blocked.json()) as { error: string }).error, /Muitas tentativas/);
	assert.ok(Number(blocked.headers.get("retry-after")) > 0);
	// O IP que vale é o último da lista (o que o proxy viu), não o que o cliente escreveu.
	assert.equal((await login(target, UI, from("10.0.0.2, 10.0.0.1"))).status, 429);
	assert.equal((await login(target, UI, from("10.0.0.2"))).status, 200);
});

test("limitador: a janela expira e o acerto zera", () => {
	const limiter = createAttemptLimiter(2, 1000);
	limiter.fail("a", 0);
	limiter.fail("a", 10);
	assert.equal(limiter.blockedFor("a", 20), 1);
	assert.equal(limiter.blockedFor("b", 20), 0);
	assert.equal(limiter.blockedFor("a", 1001), 0);
	limiter.fail("a", 2000);
	limiter.reset("a");
	limiter.fail("a", 2001);
	assert.equal(limiter.blockedFor("a", 2002), 0);
});

test("cookie dá acesso a /api; sem cookie ou com cookie inválido, 401", async () => {
	const cookie = await sessionCookie();
	assert.equal((await app.request("/api/list_accounts", { headers: { cookie } })).status, 200);
	const created = await app.request("/api/create_account", {
		method: "POST",
		headers: { ...json, cookie, origin: "http://localhost" },
		body: JSON.stringify({ name: "Conta UI", scope: "pf" }),
	});
	assert.equal(created.status, 200);
	assert.equal((await app.request("/api/list_accounts")).status, 401);
	const forged = `whallet_session=${Date.now() + 60_000}.${"a".repeat(43)}`;
	assert.equal((await app.request("/api/list_accounts", { headers: { cookie: forged } })).status, 401);
	// Sessão de outra senha (ou de outro token) não vale aqui.
	const changed = { ...UI, password: "outra-senha" };
	const other = await sessionCookie(newApp(changed), changed);
	assert.equal((await app.request("/api/list_accounts", { headers: { cookie: other } })).status, 401);
});

test("sessão: expira e não aceita validade adulterada", () => {
	const key = sessionKey(TOKEN, UI);
	const value = createSession(key, 1_700_000_000_000);
	assert.equal(validSession(key, value, 1_700_000_000_000), true);
	assert.equal(validSession(key, value, 1_700_000_000_000 + 31 * 86_400_000), false);
	const [expires, mac] = value.split(".");
	assert.equal(validSession(key, `${Number(expires) + 1}.${mac}`, 1_700_000_000_000), false);
	assert.equal(validSession(key, undefined), false);
	assert.equal(validSession(sessionKey(`${TOKEN}x`, UI), value, 1_700_000_000_000), false);
});

test("/auth/me e logout", async () => {
	assert.deepEqual(await (await app.request("/auth/me")).json(), { authenticated: false, username: null });
	const cookie = await sessionCookie();
	const me = await app.request("/auth/me", { headers: { cookie } });
	assert.deepEqual(await me.json(), { authenticated: true, username: "dono" });
	assert.equal(me.headers.get("cache-control"), "no-store");
	const out = await app.request("/auth/logout", { method: "POST", headers: { cookie } });
	assert.equal(out.status, 200);
	assert.match(String(out.headers.get("set-cookie")), /^whallet_session=;.*Max-Age=0/);
});

test("Origin de outro site com cookie: 403; com Bearer continua valendo", async () => {
	const cookie = await sessionCookie();
	const post = (headers: Record<string, string>) =>
		app.request("/api/create_account", {
			method: "POST",
			headers: { ...json, ...headers },
			body: JSON.stringify({ name: `Conta ${Math.random()}`, scope: "pj" }),
		});
	assert.equal((await post({ cookie, origin: "https://site-malicioso.example" })).status, 403);
	assert.equal((await post({ cookie, origin: "null" })).status, 403);
	assert.equal((await post({ cookie })).status, 200);
	assert.equal((await post({ cookie, origin: "https://whallet.example", host: "whallet.example" })).status, 200);
	assert.equal(
		(await post({ authorization: `Bearer ${TOKEN}`, origin: "https://site-malicioso.example" })).status,
		200,
	);
	const badLogin = await login(app, UI, { origin: "https://site-malicioso.example" });
	assert.equal(badLogin.status, 403);
});

test("Bearer continua funcionando e /mcp não aceita cookie", async () => {
	const bearer = { authorization: `Bearer ${TOKEN}` };
	assert.equal((await app.request("/api/list_accounts", { headers: bearer })).status, 200);
	const cookie = await sessionCookie();
	const init = {
		method: "POST",
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
	};
	const headers = { ...json, accept: "application/json, text/event-stream" };
	assert.equal((await app.request("/mcp", { ...init, headers: { ...headers, cookie } })).status, 401);
	assert.equal((await app.request("/mcp", { ...init, headers: { ...headers, ...bearer } })).status, 200);
});

test("serve o export: index, rota com barra, assets com cache longo, 404.html", async () => {
	const home = await app.request("/");
	assert.equal(home.status, 200);
	assert.match(await home.text(), /Início/);
	assert.match(String(home.headers.get("content-type")), /text\/html/);
	assert.equal(home.headers.get("cache-control"), "no-cache");
	assert.equal(home.headers.get("x-content-type-options"), "nosniff");
	assert.equal(home.headers.get("x-frame-options"), "DENY");
	assert.equal(home.headers.get("referrer-policy"), "no-referrer");
	assert.match(String(home.headers.get("content-security-policy")), /frame-ancestors 'none'/);

	assert.match(await (await app.request("/lancamentos/")).text(), /Lançamentos/);

	const asset = await app.request("/_next/static/app.js");
	assert.equal(asset.status, 200);
	assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
	assert.equal(asset.headers.get("x-content-type-options"), "nosniff");

	const missing = await app.request("/nao-existe/");
	assert.equal(missing.status, 404);
	assert.match(await missing.text(), /Página não encontrada/);
	assert.equal(missing.headers.get("x-frame-options"), "DENY");
	assert.equal((await app.request("/../package.json")).status, 404);
	assert.equal((await app.request("/%2e%2e/package.json")).status, 404);

	// Caminhos reservados nunca caem no HTML.
	const api = await app.request("/api/a/b", { headers: { authorization: `Bearer ${TOKEN}` } });
	assert.equal(api.status, 404);
	assert.match(String(api.headers.get("content-type")), /application\/json/);
	assert.equal((await app.request("/auth/nada")).status, 404);
});

test("PWA: sw.js e manifest sempre revalidados, com o tipo certo; a CSP libera os dois", async () => {
	const sw = await app.request("/sw.js");
	assert.equal(sw.status, 200);
	assert.match(String(sw.headers.get("content-type")), /^text\/javascript/);
	// Um sw.js em cache longo prenderia o app numa versão velha.
	assert.equal(sw.headers.get("cache-control"), "no-cache");
	assert.equal(sw.headers.get("x-content-type-options"), "nosniff");

	const manifest = await app.request("/manifest.webmanifest");
	assert.equal(manifest.status, 200);
	assert.match(String(manifest.headers.get("content-type")), /^application\/manifest\+json/);
	assert.equal(manifest.headers.get("cache-control"), "no-cache");
	assert.equal(((await manifest.json()) as { start_url: string }).start_url, "/");

	const icon = await app.request("/icon-192.png");
	assert.equal(icon.status, 200);
	assert.match(String(icon.headers.get("content-type")), /^image\/png/);

	const csp = String((await app.request("/")).headers.get("content-security-policy"));
	assert.match(csp, /manifest-src 'self'/);
	assert.match(csp, /worker-src 'self'/);
	assert.match(csp, /default-src 'self'/);
});

test("sem WEB_DIR: só a API", async () => {
	const apiOnly = newApp(UI);
	assert.equal((await apiOnly.request("/health")).status, 200);
	const home = await apiOnly.request("/");
	assert.equal(home.status, 404);
	assert.match(String(home.headers.get("content-type")), /application\/json/);
	assert.equal((await login(apiOnly)).status, 200);
});
