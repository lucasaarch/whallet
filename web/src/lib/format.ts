const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const COMPACT = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const NUMBER = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

export const brl = (value: number) => BRL.format(value);
/** R$ 12,3 mil — para eixos e espaços curtos. */
export const brlShort = (value: number) => `R$ ${COMPACT.format(value)}`;
export const num = (value: number) => NUMBER.format(value);
export const pct = (value: number) => `${NUMBER.format(value)}%`;

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MONTHS_LONG = [
	"Janeiro",
	"Fevereiro",
	"Março",
	"Abril",
	"Maio",
	"Junho",
	"Julho",
	"Agosto",
	"Setembro",
	"Outubro",
	"Novembro",
	"Dezembro",
];
const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** "2026-11" → "nov 2026" */
export const monthLabel = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
/** "2026-11" → "nov" */
export const monthShort = (month: string) => MONTHS[Number(month.slice(5, 7)) - 1];
/** "2026-11" → "Novembro de 2026" */
export const monthLong = (month: string) => `${MONTHS_LONG[Number(month.slice(5, 7)) - 1]} de ${month.slice(0, 4)}`;
export const monthName = (n: number) => MONTHS_LONG[n - 1];

/** "2026-11-13" → "13 nov" */
export const dayLabel = (date: string) => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
/** "2026-11-13" → "sex, 13 nov" */
export function dayLong(date: string) {
	const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
	return `${WEEKDAYS[weekday]}, ${dayLabel(date)}`;
}
/** "2026-11-13" → "13/11/2026" */
export const dateBr = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

const DATE_TIME = new Intl.DateTimeFormat("pt-BR", {
	dateStyle: "short",
	timeStyle: "short",
	timeZone: "America/Sao_Paulo",
});
/** Instante ISO → "13/11/2026, 09:30", no fuso do dono. */
export const dateTimeBr = (iso: string) => (Number.isNaN(Date.parse(iso)) ? iso : DATE_TIME.format(new Date(iso)));

/** Hoje no fuso do dono (o mesmo padrão do back-end). */
export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
export const currentMonth = () => today().slice(0, 7);

export function addMonths(month: string, n: number): string {
	const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
	return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

export function addDays(date: string, n: number): string {
	const d = new Date(`${date}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

/** Mesmo dia em outro mês; dia 31 num mês de 30 vira o último dia. */
export function addMonthsToDate(date: string, n: number): string {
	const month = addMonths(date.slice(0, 7), n);
	const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
	return `${month}-${String(Math.min(Number(date.slice(8, 10)), last)).padStart(2, "0")}`;
}

/** As 6 semanas (segunda a domingo) que cobrem o mês, para o calendário. */
export function calendarWeeks(month: string): string[][] {
	const first = `${month}-01`;
	const weekday = new Date(`${first}T12:00:00Z`).getUTCDay();
	const start = addDays(first, -((weekday + 6) % 7));
	return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
}

/** "2026-11-13" → "13 de novembro de 2026" */
export const dateLong = (date: string) =>
	`${Number(date.slice(8, 10))} de ${MONTHS_LONG[Number(date.slice(5, 7)) - 1].toLowerCase()} de ${date.slice(0, 4)}`;

/** Lê "1.234,56", "1234,56" ou "1234.56". Devolve null se não for número. */
export function parseMoney(text: string): number | null {
	const clean = text.replace(/[R$\s]/g, "");
	if (!clean) return null;
	const normalized = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean;
	const value = Number(normalized);
	return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

/** Número → texto do campo de valor ("1234,56"). */
export const moneyText = (value: number | null | undefined) =>
	value == null ? "" : value.toFixed(2).replace(".", ",");

export function daysText(days: number): string {
	if (days === 0) return "hoje";
	if (days === 1) return "amanhã";
	if (days === -1) return "ontem";
	return days > 0 ? `em ${days} dias` : `há ${-days} dias`;
}

export const SCOPE_LABEL = { pf: "PF", pj: "PJ" } as const;
export const ACCOUNT_KIND: Record<string, string> = {
	checking: "Conta corrente",
	savings: "Poupança",
	investment: "Investimento",
	cash: "Dinheiro",
	other: "Outra",
};
export const ASSET_KIND: Record<string, string> = {
	investment: "Investimento",
	real_estate: "Imóvel",
	vehicle: "Veículo",
	equity: "Participação",
	receivable: "A receber",
	other: "Outro",
	debt: "Dívida",
};
export const TX_TYPE: Record<string, string> = {
	income: "Receita",
	expense: "Despesa",
	transfer_out: "Transferência enviada",
	transfer_in: "Transferência recebida",
	card_payment: "Pagamento de fatura",
};
export const INVOICE_STATUS: Record<string, string> = {
	open: "Aberta",
	closed: "Fechada",
	paid: "Paga",
	partial: "Parcial",
	overdue: "Atrasada",
};
