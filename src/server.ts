import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { z } from "zod";
import { type Action, actions, type Ctx } from "./actions.ts";
import { UserError } from "./util.ts";

const INSTRUCTIONS = `Whallet: controle financeiro pessoal do dono (PF) e da empresa dele (PJ).
Valores entram e saem em reais; datas AAAA-MM-DD; meses AAAA-MM.
- Comece por get_overview para ver contas, cartões e o mês.
- Despesa/receita: create_transaction (conta ou cartão; no cartão a fatura é calculada sozinha; parcelado com installments).
- Pró-labore e lucros PJ → PF: create_transfer com category "Pró-labore" ou "Distribuição de lucros".
- Custos fixos e receitas mensais: create_recurring. Os lançamentos do mês nascem pendentes; ao pagar, update_transaction status=paid.
- Pagou a fatura: pay_card_invoice (não lance a fatura como despesa).
- Comprovante: read_receipt (com save=true e account/card já lança).
- Relatórios: monthly_summary, spending_trends, dre, cashflow_projection, net_worth, reserve_plan, ask_advisor.
Se não souber a conta, o cartão ou se é PF/PJ, pergunte ao dono antes de lançar.`;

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
					openWorldHint: action.name === "read_receipt" || action.name === "ask_advisor",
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

function sameToken(given: string | undefined, expected: string): boolean {
	if (!given) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(ctx: Ctx, token: string): Hono {
	const app = new Hono();
	app.get("/health", (c) => c.json({ ok: true }));

	app.use("/mcp", async (c, next) => {
		const auth = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
		if (!sameToken(auth, token)) return c.json({ error: "unauthorized" }, 401);
		await next();
	});
	app.use("/api/*", async (c, next) => {
		const auth = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
		if (!sameToken(auth, token)) return c.json({ error: "unauthorized" }, 401);
		await next();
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

	return app;
}
