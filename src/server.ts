import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { type Action, actions, type Ctx } from "./actions.ts";
import { queueSync, recordWebhook } from "./bank.ts";
import { autoSyncEnabled } from "./pluggy.ts";
import {
	createAttemptLimiter,
	createSession,
	SESSION_COOKIE,
	SESSION_SECONDS,
	safeEqual,
	sessionKey,
	validSession,
} from "./session.ts";
import { UserError } from "./util.ts";

const INSTRUCTIONS = `Whallet: controle financeiro pessoal do dono (PF) e da empresa dele (PJ).
Valores entram e saem em reais; datas AAAA-MM-DD; meses AAAA-MM.
- Comece por get_overview para ver contas, cartões e o mês.
- Despesa/receita: create_transaction (conta ou cartão; no cartão a fatura é calculada sozinha; parcelado com installments).
- Pró-labore e lucros PJ → PF: create_transfer com category "Pró-labore" ou "Distribuição de lucros".
- Custos fixos e receitas mensais: create_recurring. Os lançamentos do mês nascem pendentes; ao pagar, update_transaction status=paid.
- Pagou a fatura: pay_card_invoice (não lance a fatura como despesa).
- Comprovante: read_receipt (com save=true e account/card já lança).
- Banco (Open Finance): bank_status mostra as contas e os vínculos. Ao vincular (link_bank_account), o que o banco já tem vira linha de base e não é importado; sync_bank só traz o que aparecer depois. Rode primeiro com dry_run (padrão), mostre a prévia e só grave com dry_run=false quando o dono confirmar. O que vier em needs_review é decisão dele.
- Relatórios: monthly_summary, spending_trends, dre, cashflow_projection, net_worth, reserve_plan.
Se não souber a conta, o cartão ou se é PF/PJ, pergunte ao dono antes de lançar.`;

/** Ações que falam com serviços de fora (Grok, Pluggy). */
const OPEN_WORLD = new Set(["read_receipt", "bank_status", "link_bank_account", "sync_bank"]);

export async function runAction(ctx: Ctx, action: Action, input: unknown) {
	return action.run(ctx, action.input.parse(input ?? {}));
}

const errorMessage = (error: unknown) =>
	error instanceof z.ZodError
		? z.prettifyError(error)
		: error instanceof UserError
			? error.message
			: error instanceof Error && /constraint failed/i.test(error.message)
				? `Dado inválido ou duplicado: ${error.message}`
				: null;

export function createMcpServer(ctx: Ctx): McpServer {
	const server = new McpServer({ name: "whallet", version: "0.1.0" }, { instructions: INSTRUCTIONS });
	for (const action of actions) {
		server.registerTool(
			action.name,
			{
				description: action.description,
				inputSchema: action.input.shape,
				annotations: {
					readOnlyHint: action.readOnly,
					destructiveHint: action.destructive,
					openWorldHint: OPEN_WORLD.has(action.name),
				},
			},
			async (input: Record<string, unknown>) => {
				try {
					const result = await action.run(ctx, input);
					return {
						content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
					};
				} catch (error) {
					const message = errorMessage(error);
					if (!message) console.error(`[mcp] ${action.name}`, error);
					return {
						isError: true,
						content: [{ type: "text" as const, text: message ?? "Erro interno." }],
					};
				}
			},
		);
	}
	return server;
}

export type AppOptions = {
	/** Login fixo da UI. Sem senha, o acesso pela UI fica desligado. */
	username?: string;
	password?: string;
	/** Pasta do export estático do Next (web/out). Sem ela, só a API. */
	webDir?: string;
	/** Segredo que o Pluggy manda no cabeçalho x-whallet-webhook. Sem ele, /webhooks/pluggy fica desligado. */
	webhookSecret?: string;
};

const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "");

const isHttps = (c: Context) =>
	(c.req.header("x-forwarded-proto")?.split(",")[0].trim() ?? new URL(c.req.url).protocol.replace(":", "")) === "https";

/** Defesa CSRF além do SameSite: se o navegador mandou Origin, tem de ser o host da própria requisição. */
function sameOrigin(c: Context): boolean {
	const origin = c.req.header("origin");
	if (origin === undefined) return true;
	if (!URL.canParse(origin)) return false;
	const hosts = [c.req.header("x-forwarded-host"), c.req.header("host"), new URL(c.req.url).host];
	return hosts.includes(new URL(origin).host);
}

/** IP visto pelo proxy mais próximo (último do X-Forwarded-For); sem proxy, o do socket. */
function clientIp(c: Context): string {
	const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
	const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
	return forwarded || env?.incoming?.socket?.remoteAddress || "local";
}

const RESERVED = /^\/(api|mcp|auth|health|webhooks)(\/|$)/;
const CSP =
	"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function htmlHeaders(c: Context) {
	c.header("Cache-Control", "no-cache");
	c.header("Referrer-Policy", "no-referrer");
	c.header("X-Frame-Options", "DENY");
	c.header("Content-Security-Policy", CSP);
}

export function createApp(ctx: Ctx, token: string, options: AppOptions = {}): Hono {
	const app = new Hono();
	app.get("/health", (c) => c.json({ ok: true }));

	const ui = options.password ? { username: options.username || "admin", password: options.password } : null;
	const key = ui ? sessionKey(token, ui) : null;
	const hasSession = (c: Context) => key !== null && validSession(key, getCookie(c, SESSION_COOKIE));
	// Por IP e, como o X-Forwarded-For pode ser forjado sem proxy na frente, um teto geral.
	const perIp = createAttemptLimiter(10);
	const overall = createAttemptLimiter(100);

	app.use("/mcp", async (c, next) => {
		if (!safeEqual(bearer(c), token)) return c.json({ error: "unauthorized" }, 401);
		await next();
	});
	app.use("/api/*", async (c, next) => {
		c.header("Cache-Control", "no-store");
		if (safeEqual(bearer(c), token)) return next();
		if (!hasSession(c)) return c.json({ error: "unauthorized" }, 401);
		if (c.req.method !== "GET" && !sameOrigin(c)) return c.json({ error: "Origem não permitida." }, 403);
		await next();
	});

	app.use("/auth/*", async (c, next) => {
		c.header("Cache-Control", "no-store");
		if (c.req.method !== "GET" && !sameOrigin(c)) return c.json({ error: "Origem não permitida." }, 403);
		await next();
	});
	app.post("/auth/login", async (c) => {
		if (!ui || !key) return c.json({ error: "Acesso pela UI desligado: defina UI_PASSWORD" }, 503);
		const ip = clientIp(c);
		const wait = Math.max(perIp.blockedFor(ip), overall.blockedFor("*"));
		if (wait) {
			c.header("Retry-After", String(wait));
			return c.json({ error: `Muitas tentativas erradas. Tente de novo em ${Math.ceil(wait / 60)} min.` }, 429);
		}
		const body = (await c.req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
		const text = (v: unknown) => (typeof v === "string" ? v : undefined);
		const userOk = safeEqual(text(body?.username), ui.username);
		const passwordOk = safeEqual(text(body?.password), ui.password);
		if (!userOk || !passwordOk) {
			perIp.fail(ip);
			overall.fail("*");
			return c.json({ error: "Usuário ou senha incorretos." }, 401);
		}
		perIp.reset(ip);
		setCookie(c, SESSION_COOKIE, createSession(key), {
			httpOnly: true,
			sameSite: "Strict",
			path: "/",
			maxAge: SESSION_SECONDS,
			secure: isHttps(c),
		});
		return c.json({ authenticated: true, username: ui.username });
	});
	app.post("/auth/logout", (c) => {
		deleteCookie(c, SESSION_COOKIE, { path: "/" });
		return c.json({ authenticated: false, username: null });
	});
	app.get("/auth/me", (c) => {
		const authenticated = hasSession(c);
		return c.json({ authenticated, username: authenticated ? ui?.username : null });
	});

	// Aviso do Pluggy: só um sinal. Responde na hora (o Pluggy espera 2xx em poucos segundos) e importa em segundo plano.
	const hookSecret = options.webhookSecret;
	app.post("/webhooks/pluggy", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
		if (!hookSecret || !ctx.pluggy) return c.json({ error: "Não encontrado." }, 404);
		if (!safeEqual(c.req.header("x-whallet-webhook"), hookSecret)) return c.json({ error: "unauthorized" }, 401);
		const body = await c.req.json().catch(() => null);
		if (!body || typeof body !== "object") return c.json({ error: "JSON inválido." }, 400);
		const pluggy = ctx.pluggy;
		const toSync = recordWebhook(ctx.db, pluggy, body, autoSyncEnabled());
		for (const account of toSync) {
			queueSync(ctx.db, pluggy, account).then(
				({ totals }) => console.error(`[bank] webhook: ${JSON.stringify(totals)}`),
				(error) => console.error("[bank] webhook:", error instanceof Error ? error.message : "erro na sincronização"),
			);
		}
		return c.json({ ok: true, queued: toSync.length });
	});

	// MCP sem sessão: um servidor e um transporte por requisição.
	app.all("/mcp", async (c) => {
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		const server = createMcpServer(ctx);
		await server.connect(transport);
		try {
			return await transport.handleRequest(c.req.raw);
		} finally {
			void server.close();
		}
	});

	app.get("/api/actions", (c) =>
		c.json(
			actions.map((a) => ({
				name: a.name,
				description: a.description,
				read_only: a.readOnly,
				method: a.readOnly ? "GET ou POST" : "POST",
				input_schema: z.toJSONSchema(a.input, { io: "input" }),
			})),
		),
	);

	const handle = async (name: string, input: unknown) => {
		const action = actions.find((a) => a.name === name);
		if (!action)
			return {
				status: 404 as const,
				body: { error: `Ação desconhecida: ${name}` },
			};
		try {
			return {
				status: 200 as const,
				body: await runAction(ctx, action, input),
			};
		} catch (error) {
			const message = errorMessage(error);
			if (!message) console.error(`[api] ${name}`, error);
			return message
				? { status: 400 as const, body: { error: message } }
				: { status: 500 as const, body: { error: "Erro interno." } };
		}
	};

	app.post("/api/:action", async (c) => {
		const body = await c.req.json().catch(() => ({}));
		const res = await handle(c.req.param("action"), body);
		return c.json(res.body as object, res.status);
	});

	// GET só para leitura; parâmetros pela query string (números e booleanos convertidos).
	app.get("/api/:action", async (c) => {
		const action = actions.find((a) => a.name === c.req.param("action"));
		if (action && !action.readOnly) return c.json({ error: "Use POST para esta ação." }, 405);
		const input: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(c.req.query())) {
			input[k] =
				v === "true" ? true : v === "false" ? false : /^-?\d+(\.\d+)?$/.test(v) && !/^\d{4}-/.test(v) ? Number(v) : v;
		}
		const res = await handle(c.req.param("action"), input);
		return c.json(res.body as object, res.status);
	});

	// UI: export estático do Next (trailingSlash: /lancamentos/ → lancamentos/index.html).
	const webDir = options.webDir;
	if (webDir) {
		const files = serveStatic({ root: webDir });
		const gzip = compress();
		app.use("*", async (c, next) => {
			if (RESERVED.test(c.req.path)) return next();
			c.header("X-Content-Type-Options", "nosniff");
			c.header(
				"Cache-Control",
				c.req.path.startsWith("/_next/static/") ? "public, max-age=31536000, immutable" : "no-cache",
			);
			return gzip(c, async () => {
				const res = await files(c, next);
				if (!res) return;
				c.res = res;
				if (res.headers.get("content-type")?.startsWith("text/html")) htmlHeaders(c);
			});
		});
	}
	app.notFound(async (c) => {
		if (!webDir || RESERVED.test(c.req.path)) return c.json({ error: "Não encontrado." }, 404);
		htmlHeaders(c);
		const page = await readFile(join(webDir, "404.html"), "utf8").catch(() => null);
		return page === null ? c.text("Página não encontrada.", 404) : c.html(page, 404);
	});

	return app;
}
