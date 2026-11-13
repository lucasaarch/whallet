import { UserError } from "./util.ts";

export type PluggyItem = {
	id: string;
	status?: string;
	executionStatus?: string;
	lastUpdatedAt?: string | null;
	connector?: { name?: string } | null;
};
export type PluggyAccount = {
	id: string;
	itemId: string;
	type: "BANK" | "CREDIT";
	subtype?: string | null;
	name?: string | null;
	marketingName?: string | null;
	number?: string | null;
	balance?: number | null;
	taxNumber?: string | null;
	creditData?: {
		creditLimit?: number | null;
		availableCreditLimit?: number | null;
		balanceCloseDate?: string | null;
		balanceDueDate?: string | null;
	} | null;
};
export type PluggyTransaction = {
	id: string;
	date: string;
	description?: string | null;
	amount: number;
	amountInAccountCurrency?: number | null;
	type?: "DEBIT" | "CREDIT" | null;
	status?: "PENDING" | "POSTED" | null;
	category?: string | null;
	operationType?: string | null;
	paymentData?: { payer?: { name?: string | null } | null; receiver?: { name?: string | null } | null } | null;
	merchant?: { name?: string | null; businessName?: string | null } | null;
	creditCardMetadata?: {
		installmentNumber?: number | null;
		totalInstallments?: number | null;
		purchaseDate?: string | null;
		billId?: string | null;
	} | null;
};
export type PluggyBill = { id: string; dueDate: string };

export type Pluggy = {
	/** Items (conexões com um banco) que o dono autorizou no Pluggy. */
	itemIds: string[];
	item(id: string): Promise<PluggyItem>;
	accounts(itemId: string): Promise<PluggyAccount[]>;
	/** Todas as páginas. `from`/`to` em AAAA-MM-DD. */
	transactions(accountId: string, from: string, to?: string): Promise<PluggyTransaction[]>;
	bills(accountId: string): Promise<PluggyBill[]>;
};

const KEY_TTL_MS = 110 * 60 * 1000; // a apiKey vale 2 h

/** Cliente mínimo da API do Pluggy (Open Finance). Nenhuma mensagem de erro carrega o segredo ou a apiKey. */
export function createPluggy(opts: {
	clientId: string;
	clientSecret: string;
	itemIds: string[];
	baseUrl?: string;
	timeoutMs?: number;
}): Pluggy {
	const baseUrl = (opts.baseUrl ?? "https://api.pluggy.ai").replace(/\/$/, "");
	let key: { value: string; expires: number } | null = null;

	async function http(path: string, init: RequestInit): Promise<Response> {
		try {
			return await fetch(`${baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
		} catch {
			throw new UserError("Não consegui falar com o Pluggy (rede fora ou tempo esgotado). Tente de novo.");
		}
	}

	async function auth(): Promise<string> {
		const res = await http("/auth", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ clientId: opts.clientId, clientSecret: opts.clientSecret }),
		});
		if (!res.ok) {
			throw new UserError(
				`O Pluggy recusou as credenciais (HTTP ${res.status}). Confira PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET.`,
			);
		}
		const data = (await res.json().catch(() => null)) as { apiKey?: string } | null;
		if (!data?.apiKey) throw new UserError("O Pluggy não devolveu a chave de acesso.");
		key = { value: data.apiKey, expires: Date.now() + KEY_TTL_MS };
		return data.apiKey;
	}

	async function get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
		const search = new URLSearchParams();
		for (const [k, v] of Object.entries(query)) if (v !== undefined) search.set(k, String(v));
		const url = search.size ? `${path}?${search}` : path;
		for (let attempt = 0; ; attempt++) {
			const apiKey = key && key.expires > Date.now() ? key.value : await auth();
			const res = await http(url, { headers: { "x-api-key": apiKey } });
			// Chave vencida ou revogada: autentica de novo, uma vez.
			if ((res.status === 401 || res.status === 403) && attempt === 0) {
				key = null;
				continue;
			}
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
				const detail = typeof body?.message === "string" ? body.message : "";
				const safe = detail.replaceAll(opts.clientSecret, "***").replaceAll(apiKey, "***").slice(0, 200);
				throw new UserError(`O Pluggy respondeu ${res.status} em ${path}${safe ? `: ${safe}` : "."}`);
			}
			const data = (await res.json().catch(() => null)) as T | null;
			if (data === null || typeof data !== "object") throw new UserError(`Resposta inesperada do Pluggy em ${path}.`);
			return data;
		}
	}

	const list = async <T>(path: string, query: Record<string, string>) =>
		(await get<{ results?: T[] }>(path, query)).results ?? [];

	return {
		itemIds: opts.itemIds,
		item: (id) => get<PluggyItem>(`/items/${encodeURIComponent(id)}`),
		accounts: (itemId) => list<PluggyAccount>("/accounts", { itemId }),
		bills: (accountId) => list<PluggyBill>("/bills", { accountId }),
		// v2: paginação por cursor (`next`), mais recentes primeiro e sem filtro de data no servidor; o filtro é aqui
		// (dia da data em UTC, como o /transactions antigo fazia) e a leitura para quando passa de `from`.
		async transactions(accountId, from, to) {
			const all: PluggyTransaction[] = [];
			let after: string | undefined;
			for (;;) {
				const data = await get<{ next?: string | null; results?: PluggyTransaction[] }>("/v2/transactions", {
					accountId,
					after,
				});
				const results = data.results ?? [];
				all.push(...results.filter((t) => t.date.slice(0, 10) >= from && (!to || t.date.slice(0, 10) <= to)));
				after = data.next ? (new URLSearchParams(data.next.split("?").pop()).get("after") ?? undefined) : undefined;
				if (!after || !results.length || (results.at(-1)?.date.slice(0, 10) ?? "") < from) return all;
			}
		},
	};
}

type Env = Record<string, string | undefined>;

/** null sem credenciais: as ações de banco respondem que falta configurar. */
export function pluggyFromEnv(env: Env = process.env): Pluggy | null {
	if (!env.PLUGGY_CLIENT_ID || !env.PLUGGY_CLIENT_SECRET) return null;
	return createPluggy({
		clientId: env.PLUGGY_CLIENT_ID,
		clientSecret: env.PLUGGY_CLIENT_SECRET,
		itemIds: (env.PLUGGY_ITEM_IDS ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean),
		baseUrl: env.PLUGGY_BASE_URL || undefined,
	});
}

export const autoSyncEnabled = (env: Env = process.env): boolean => env.PLUGGY_AUTO_SYNC === "true";

export function requirePluggy(pluggy: Pluggy | null): Pluggy {
	if (!pluggy) {
		throw new UserError(
			"Banco não configurado: defina PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET e PLUGGY_ITEM_IDS no servidor.",
		);
	}
	return pluggy;
}
