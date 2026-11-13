import { Hono } from "hono";
import type { PluggyAccount, PluggyBill, PluggyItem, PluggyTransaction } from "../src/pluggy.ts";

// Pluggy de mentira para os testes e para a QA local: mesmas rotas e formatos da API de verdade.

export type FakeBank = {
	clientId: string;
	clientSecret: string;
	items: PluggyItem[];
	accounts: PluggyAccount[];
	/** Por id de conta. */
	transactions: Record<string, PluggyTransaction[]>;
	bills: Record<string, PluggyBill[]>;
	/** Força páginas pequenas (a API de verdade aceita até 500). */
	pageSize?: number;
	authCalls: number;
	/** A chave que vale agora; apagar simula a expiração. */
	apiKey: string | null;
};

export function fakeBank(data: Partial<FakeBank> = {}): FakeBank {
	return {
		clientId: "client-id",
		clientSecret: "segredo-do-cliente",
		items: [],
		accounts: [],
		transactions: {},
		bills: {},
		authCalls: 0,
		apiKey: null,
		...data,
	};
}

export function fakePluggy(bank: FakeBank): Hono {
	const app = new Hono();
	app.post("/auth", async (c) => {
		const body = (await c.req.json().catch(() => ({}))) as { clientId?: string; clientSecret?: string };
		if (body.clientId !== bank.clientId || body.clientSecret !== bank.clientSecret) {
			return c.json({ code: 401, message: `Invalid credentials for ${body.clientSecret}` }, 401);
		}
		bank.apiKey = `chave-${++bank.authCalls}`;
		return c.json({ apiKey: bank.apiKey });
	});
	app.use("*", async (c, next) => {
		if (!bank.apiKey || c.req.header("x-api-key") !== bank.apiKey)
			return c.json({ code: 401, message: "Unauthorized" }, 401);
		await next();
	});
	app.get("/items/:id", (c) => {
		const item = bank.items.find((i) => i.id === c.req.param("id"));
		return item ? c.json(item) : c.json({ code: 404, message: `item not found (key ${bank.apiKey})` }, 404);
	});
	app.get("/accounts", (c) => {
		const results = bank.accounts.filter((a) => a.itemId === c.req.query("itemId"));
		return c.json({ total: results.length, totalPages: 1, page: 1, results });
	});
	app.get("/bills", (c) => {
		const results = bank.bills[c.req.query("accountId") ?? ""] ?? [];
		return c.json({ total: results.length, totalPages: 1, page: 1, results });
	});
	// Como o real: o /transactions antigo responde 410; o v2 pagina por cursor, mais recentes primeiro, sem filtro de data.
	app.get("/transactions", (c) => c.json({ code: 410, message: "Use GET /v2/transactions" }, 410));
	app.get("/v2/transactions", (c) => {
		const { accountId = "", after, ...rest } = c.req.query();
		const extra = Object.keys(rest);
		if (extra.length) return c.json({ code: 400, message: `property ${extra[0]} should not exist` }, 400);
		const size = bank.pageSize ?? 500;
		const all = [...(bank.transactions[accountId] ?? [])].sort((a, b) => b.date.localeCompare(a.date));
		const start = after ? Number(after) : 0;
		const end = start + size;
		return c.json({
			results: all.slice(start, end),
			next: end < all.length ? `?accountId=${accountId}&after=${end}` : null,
		});
	});
	return app;
}
