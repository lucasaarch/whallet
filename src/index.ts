import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGrok } from "./ai.ts";
import { openDb } from "./db.ts";
import { currentMonth, generateRecurring } from "./ledger.ts";
import { createApp, createMcpServer } from "./server.ts";

const db = openDb(process.env.DATABASE_PATH ?? "./data/whallet.db");
const ai = process.env.XAI_API_KEY
	? createGrok({
			apiKey: process.env.XAI_API_KEY,
			model: process.env.XAI_MODEL,
			baseUrl: process.env.XAI_BASE_URL,
		})
	: null;
const ctx = { db, ai };

// Lançamentos do mês das recorrências: na subida e a cada 6 h (vira o mês sozinho).
const tick = () => {
	try {
		const created = generateRecurring(db, currentMonth());
		if (created.length) console.error(`[recurring] ${created.length} lançamento(s) criados para ${currentMonth()}`);
	} catch (error) {
		console.error("[recurring]", error);
	}
};
tick();
setInterval(tick, 6 * 60 * 60 * 1000).unref();

if (process.argv.includes("--stdio")) {
	// MCP local (Claude Desktop, Cursor etc.), sem HTTP nem token.
	await createMcpServer(ctx).connect(new StdioServerTransport());
} else {
	const token = process.env.API_TOKEN;
	if (!token || token.length < 16) {
		console.error("Defina API_TOKEN (16+ caracteres) para proteger /mcp e /api.");
		process.exit(1);
	}
	const port = Number(process.env.PORT ?? 8080);
	const webDir = resolve(process.env.WEB_DIR ?? "web/out");
	const hasWeb = existsSync(webDir);
	if (!hasWeb) console.error(`[ui] ${webDir} não existe: subindo só a API (rode o build em web/ ou defina WEB_DIR).`);
	const password = process.env.UI_PASSWORD;
	if (hasWeb && !password) console.error("[ui] Acesso pela UI desligado: defina UI_PASSWORD.");
	const app = createApp(ctx, token, {
		username: process.env.UI_USERNAME,
		password,
		webDir: hasWeb ? webDir : undefined,
	});
	serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () =>
		console.error(
			`whallet ouvindo em :${port} (MCP em /mcp, API em /api, UI ${hasWeb ? "em /" : "desligada"}, IA ${ai ? ai.model : "desligada"})`,
		),
	);
}
