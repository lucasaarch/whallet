import assert from "node:assert/strict";
import { test } from "node:test";

process.env.WHALLET_TODAY = "2026-11-13";

const { openDb } = await import("../src/db.ts");
const { createApp } = await import("../src/server.ts");

const TOKEN = "token-de-teste-1234567890";
const app = createApp({ db: openDb(":memory:"), ai: null, pluggy: null }, TOKEN);
const auth = { authorization: `Bearer ${TOKEN}` };

const mcp = async (method: string, params: object = {}, id = 1) => {
	const res = await app.request("/mcp", {
		method: "POST",
		headers: {
			...auth,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
	});
	assert.equal(res.status, 200);
	return res.json() as Promise<{ result: Record<string, unknown> }>;
};

test("sem token: 401 em /mcp e /api; /health aberto", async () => {
	assert.equal((await app.request("/mcp", { method: "POST" })).status, 401);
	assert.equal((await app.request("/api/list_accounts")).status, 401);
	assert.equal(
		(
			await app.request("/api/list_accounts", {
				headers: { authorization: "Bearer errado" },
			})
		).status,
		401,
	);
	assert.equal((await app.request("/health")).status, 200);
});

test("MCP: initialize, lista ferramentas e chama uma", async () => {
	const init = await mcp("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "teste", version: "1" },
	});
	assert.match(String(init.result.instructions), /Whallet/);
	const list = await mcp("tools/list");
	const tools = list.result.tools as {
		name: string;
		inputSchema: { properties: object };
	}[];
	assert.ok(tools.length > 30);
	assert.ok(tools.find((t) => t.name === "create_transaction")?.inputSchema.properties);
	const created = await mcp("tools/call", {
		name: "create_account",
		arguments: { name: "Conta MCP", scope: "pf", initial_balance: 50 },
	});
	const content = created.result.content as { text: string }[];
	assert.equal(JSON.parse(content[0].text).balance, 50);
	const bad = await mcp("tools/call", {
		name: "get_card_invoices",
		arguments: { card: "não existe" },
	});
	assert.equal(bad.result.isError, true);
	assert.match((bad.result.content as { text: string }[])[0].text, /Cartão não encontrado/);
});

test("API REST: POST cria, GET lê, erro de validação vira 400", async () => {
	const post = await app.request("/api/create_account", {
		method: "POST",
		headers: { ...auth, "content-type": "application/json" },
		body: JSON.stringify({ name: "Conta API", scope: "pj" }),
	});
	assert.equal(post.status, 200);
	const list = await app.request("/api/list_accounts?include_archived=true", {
		headers: auth,
	});
	assert.ok(((await list.json()) as { name: string }[]).some((a) => a.name === "Conta API"));
	const invalid = await app.request("/api/create_account", {
		method: "POST",
		headers: { ...auth, "content-type": "application/json" },
		body: JSON.stringify({ name: "x", scope: "outro" }),
	});
	assert.equal(invalid.status, 400);
	assert.equal((await app.request("/api/create_account", { headers: auth })).status, 405);
	assert.equal((await app.request("/api/nao_existe", { headers: auth })).status, 404);
	const schemas = (await (await app.request("/api/actions", { headers: auth })).json()) as { name: string }[];
	assert.ok(schemas.some((a) => a.name === "dre"));
});
