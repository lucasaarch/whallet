// Dinheiro é guardado em centavos (inteiro); entra e sai em reais.
export const toCents = (reais: number): number => Math.round(reais * 100);
export const toReais = (cents: number): number => Math.round(cents) / 100;

export class UserError extends Error {}

const TIME_ZONE = process.env.WHALLET_TZ ?? "America/Sao_Paulo";

const LOCAL_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE });

/** Data de hoje (YYYY-MM-DD) no fuso do dono. WHALLET_TODAY fixa a data (testes). */
export function today(now = new Date()): string {
	if (process.env.WHALLET_TODAY) return process.env.WHALLET_TODAY;
	return LOCAL_DATE.format(now);
}

/**
 * Instante ISO em UTC → data (YYYY-MM-DD) no fuso do dono; null se não for data.
 * Meia-noite UTC exata é "só a data" (é assim que o banco manda vencimentos e lançamentos sem hora) e fica como veio.
 */
export function localDate(iso: string): string | null {
	if (typeof iso !== "string" || Number.isNaN(Date.parse(iso))) return null;
	if (/^\d{4}-\d{2}-\d{2}(T00:00:00(\.0+)?Z)?$/.test(iso)) return iso.slice(0, 10);
	return LOCAL_DATE.format(new Date(iso));
}

export const monthOf = (date: string): string => date.slice(0, 7);

export function addMonths(month: string, n: number): string {
	const [y, m] = month.split("-").map(Number);
	const total = y * 12 + (m - 1) + n;
	return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

export function daysInMonth(month: string): number {
	const [y, m] = month.split("-").map(Number);
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Dia do mês, limitado ao último dia (dia 31 em fevereiro vira 28/29). */
export function dateInMonth(month: string, day: number): string {
	return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;
}

/** Desloca uma data em meses, mantendo o dia quando possível. */
export function addMonthsToDate(date: string, n: number): string {
	return dateInMonth(addMonths(monthOf(date), n), Number(date.slice(8, 10)));
}

export function addDays(date: string, n: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string): number =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function monthsBetween(from: string, to: string): string[] {
	const out: string[] = [];
	for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
	return out;
}

/**
 * Mês da fatura (mês do vencimento) de uma compra no cartão.
 * Compra no dia do fechamento ou depois cai na fatura seguinte.
 */
export function invoiceMonth(purchaseDate: string, closingDay: number, dueDay: number): string {
	const month = monthOf(purchaseDate);
	const day = Number(purchaseDate.slice(8, 10));
	const closingMonth = day >= Math.min(closingDay, daysInMonth(month)) ? addMonths(month, 1) : month;
	return dueDay > closingDay ? closingMonth : addMonths(closingMonth, 1);
}

export const isDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const isMonth = (s: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
