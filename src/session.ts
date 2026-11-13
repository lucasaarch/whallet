import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Sessão da UI sem estado no servidor: o cookie leva a validade e um HMAC dela.

export const SESSION_COOKIE = "whallet_session";
export const SESSION_SECONDS = 30 * 24 * 60 * 60;

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Comparação em tempo constante, sem revelar o tamanho do segredo. */
export function safeEqual(given: string | undefined, expected: string): boolean {
	return given !== undefined && timingSafeEqual(digest(given), digest(expected));
}

export type UiAccess = { username: string; password: string };

/** A chave muda com o token, o usuário ou a senha: trocar qualquer um derruba as sessões. */
export const sessionKey = (token: string, ui: UiAccess): Buffer =>
	digest(JSON.stringify(["whallet-session", token, ui.username, ui.password]));

const sign = (key: Buffer, expires: number) => createHmac("sha256", key).update(String(expires)).digest("base64url");

export function createSession(key: Buffer, now = Date.now()): string {
	const expires = now + SESSION_SECONDS * 1000;
	return `${expires}.${sign(key, expires)}`;
}

export function validSession(key: Buffer, value: string | undefined, now = Date.now()): boolean {
	const match = value?.match(/^(\d{13,16})\.([\w-]{43})$/);
	if (!match) return false;
	const expires = Number(match[1]);
	return expires > now && safeEqual(match[2], sign(key, expires));
}

/** Limite de tentativas erradas por chave (IP), em memória. */
export function createAttemptLimiter(max = 10, windowMs = 15 * 60 * 1000) {
	const attempts = new Map<string, { count: number; resetAt: number }>();
	const live = (key: string, now: number) => {
		const entry = attempts.get(key);
		if (entry && entry.resetAt <= now) attempts.delete(key);
		return attempts.get(key);
	};
	return {
		/** Segundos até liberar, ou 0 se pode tentar. */
		blockedFor(key: string, now = Date.now()): number {
			const entry = live(key, now);
			return entry && entry.count >= max ? Math.ceil((entry.resetAt - now) / 1000) : 0;
		},
		fail(key: string, now = Date.now()): void {
			if (attempts.size > 5000) for (const [k, v] of attempts) if (v.resetAt <= now) attempts.delete(k);
			const entry = live(key, now);
			if (entry) entry.count += 1;
			else attempts.set(key, { count: 1, resetAt: now + windowMs });
		},
		reset(key: string): void {
			attempts.delete(key);
		},
	};
}
