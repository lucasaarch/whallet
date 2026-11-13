import { UserError } from "./util.ts";

export type Content = string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];

export type Ai = {
	model: string;
	/** Resposta em JSON que segue o schema. */
	json<T>(opts: { system: string; user: Content; name: string; schema: object }): Promise<T>;
	text(opts: { system: string; user: Content }): Promise<string>;
};

/** Grok (xAI) pela API de chat compatível com OpenAI. */
export function createGrok(opts: { apiKey: string; model?: string; baseUrl?: string; timeoutMs?: number }): Ai {
	const model = opts.model ?? "grok-4.7";
	const baseUrl = (opts.baseUrl ?? "https://api.x.ai/v1").replace(/\/$/, "");
	async function call(body: object): Promise<string> {
		const res = await fetch(`${baseUrl}/chat/completions`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${opts.apiKey}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ model, ...body }),
			signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
		});
		if (!res.ok) {
			const detail = (await res.text()).slice(0, 500);
			throw new Error(`xAI respondeu ${res.status}: ${detail}`);
		}
		const data = (await res.json()) as {
			choices?: { message?: { content?: string } }[];
		};
		const content = data.choices?.[0]?.message?.content;
		if (!content) throw new Error("xAI não devolveu conteúdo.");
		return content;
	}
	return {
		model,
		async json<T>({ system, user, name, schema }: { system: string; user: Content; name: string; schema: object }) {
			const content = await call({
				messages: [
					{ role: "system", content: system },
					{ role: "user", content: user },
				],
				response_format: {
					type: "json_schema",
					json_schema: { name, schema, strict: true },
				},
			});
			return JSON.parse(content) as T;
		},
		text: ({ system, user }) =>
			call({
				messages: [
					{ role: "system", content: system },
					{ role: "user", content: user },
				],
			}),
	};
}

export function requireAi(ai: Ai | null): Ai {
	if (!ai) throw new UserError("IA não configurada: defina XAI_API_KEY no servidor.");
	return ai;
}
