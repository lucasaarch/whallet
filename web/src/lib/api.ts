// Cliente da API do Whallet: mesmo domínio, sessão por cookie HttpOnly.

export class ApiError extends Error {
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
	let res: Response;
	try {
		res = await fetch(path, { credentials: "same-origin", ...init });
	} catch {
		throw new ApiError("Sem conexão com o servidor. Tente de novo.", 0);
	}
	const body = (await res.json().catch(() => null)) as { error?: string } | null;
	if (!res.ok) {
		const fallback = res.status === 401 ? "Sessão expirada. Entre de novo." : `Erro ${res.status} no servidor.`;
		throw new ApiError(body?.error && body.error !== "unauthorized" ? body.error : fallback, res.status);
	}
	return body as T;
}

const post = (body: unknown): RequestInit => ({
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body ?? {}),
});

/** Chama uma ação (`POST /api/<ação>`). Sem sessão (401), manda para o login. */
export async function api<T>(action: string, input?: object): Promise<T> {
	try {
		return await request<T>(`/api/${action}`, post(input));
	} catch (error) {
		if (error instanceof ApiError && error.status === 401 && !window.location.pathname.startsWith("/login")) {
			window.location.replace("/login/");
		}
		throw error;
	}
}

/** Só os campos que mudaram, para os `update_*` (não reenvia o que o dono não tocou). */
export function changes<T extends Record<string, unknown>>(before: T, after: T): Partial<T> {
	const diff: Partial<T> = {};
	for (const key of Object.keys(after) as (keyof T)[]) if (after[key] !== before[key]) diff[key] = after[key];
	return diff;
}

export type Me = { authenticated: boolean; username: string | null };

export const auth = {
	me: () => request<Me>("/auth/me"),
	login: (username: string, password: string) => request<Me>("/auth/login", post({ username, password })),
	logout: () => request<Me>("/auth/logout", post({})),
};

export const errorText = (error: unknown) =>
	error instanceof Error ? error.message : "Algo deu errado. Tente de novo.";
