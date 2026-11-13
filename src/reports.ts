import type { Db } from "./db.ts";
import {
	accountBalances,
	type CardRow,
	currentMonth,
	formatTx,
	getSetting,
	invoices,
	pendingRecurring,
	queryTx,
	type RecurringRow,
	type TxRow,
} from "./ledger.ts";
import {
	addDays,
	addMonths,
	dateInMonth,
	daysBetween,
	daysInMonth,
	invoiceMonth,
	monthsBetween,
	toCents,
	today,
	toReais,
	UserError,
} from "./util.ts";

export type ScopeFilter = "pf" | "pj" | "all";

const r = toReais;
const isIn = (t: TxRow) => t.type === "income" || t.type === "transfer_in";

/**
 * Entradas e saídas que contam como resultado no período, pela data (competência).
 * Fora: pagamento de fatura (a compra já contou) e transferências entre contas próprias.
 * Transferência PJ↔PF com categoria (pró-labore, lucros) conta em cada lado, mas não no consolidado.
 * Reembolso e devolução de empréstimo (receita nas categorias "Reembolso" ou "Empréstimos") não são receita:
 * entram como despesa negativa, abatendo o que saiu. O empréstimo lançado como despesa "Empréstimos" e a
 * devolução (paga ou prevista) se anulam.
 */
export function flows(db: Db, fromDate: string, toDate: string, scope: ScopeFilter = "all"): TxRow[] {
	return queryTx(
		db,
		`t.date BETWEEN ? AND ? AND t.type <> 'card_payment'
		AND (t.type IN ('income', 'expense') OR (? <> 'all' AND t.category_id IS NOT NULL))
		AND (? = 'all' OR t.scope = ?)`,
		[fromDate, toDate, scope, scope, scope],
		"ORDER BY t.date, t.id",
	).map((t) => (isReimbursement(t) ? { ...t, type: "expense", amount: -t.amount } : t));
}

const NETTED = new Set(["reembolso", "empréstimos"]);
const isReimbursement = (t: TxRow) => t.type === "income" && NETTED.has(t.category?.toLowerCase() ?? "");

const monthFlows = (db: Db, month: string, scope: ScopeFilter) => flows(db, `${month}-01`, `${month}-31`, scope);

function sumBy<K extends string>(rows: TxRow[], key: (t: TxRow) => K) {
	const map = new Map<K, number>();
	for (const t of rows) map.set(key(t), (map.get(key(t)) ?? 0) + t.amount);
	return map;
}

const sum = (rows: TxRow[]) => rows.reduce((s, t) => s + t.amount, 0);

type Item = { inbound: boolean; amount: number; dre_group: string | null };

/** Entradas e saídas do mês: o que já foi lançado + recorrências do mês ainda não lançadas. */
function monthItems(db: Db, month: string, scope: ScopeFilter): Item[] {
	const items: Item[] = monthFlows(db, month, scope).map((t) => ({
		inbound: isIn(t),
		amount: t.amount,
		dre_group: t.dre_group,
	}));
	const groups = new Map(
		(db.prepare("SELECT id, dre_group FROM categories").all() as { id: number; dre_group: string }[]).map((c) => [
			c.id,
			c.dre_group,
		]),
	);
	for (const x of pendingRecurring(db, month)) {
		if (!inScope(scope, x.scope)) continue;
		items.push({
			inbound: x.type === "income",
			amount: x.amount,
			dre_group: x.category_id ? (groups.get(x.category_id) ?? null) : null,
		});
	}
	return items;
}

const sumItems = (items: Item[], inbound: boolean) =>
	items.filter((x) => x.inbound === inbound).reduce((s, x) => s + x.amount, 0);

/** Aviso quando a média usa menos de 3 meses de histórico. */
function historyWarning(months: string[]): string | null {
	if (months.length >= 3) return null;
	if (!months.length) return "Sem mês anterior com lançamentos: a média ainda não tem base histórica.";
	return `Média baseada em só ${months.length} mês(es) de histórico (${months.join(", ")}): trate como estimativa até ter 3 meses.`;
}

/** Quantos meses (até 3) antes de `month` já têm histórico. */
function historyMonths(db: Db, month: string, max = 3): string[] {
	const first = (
		db.prepare("SELECT MIN(date) AS d FROM transactions").get() as {
			d: string | null;
		}
	).d;
	if (!first) return [];
	const out: string[] = [];
	for (let i = 1; i <= max; i++) {
		const m = addMonths(month, -i);
		if (m >= first.slice(0, 7)) out.push(m);
	}
	return out;
}

export function monthlySummary(db: Db, month: string, scope: ScopeFilter = "all") {
	const rows = monthFlows(db, month, scope);
	const ins = rows.filter(isIn);
	const outs = rows.filter((t) => !isIn(t));
	const income = sum(ins);
	const expenses = sum(outs);
	const prev = historyMonths(db, month);
	const prevAvg = new Map<string, number>();
	for (const m of prev) {
		for (const [k, v] of sumBy(
			monthFlows(db, m, scope).filter((t) => !isIn(t)),
			(t) => t.category ?? "Sem categoria",
		)) {
			prevAvg.set(k, (prevAvg.get(k) ?? 0) + v / prev.length);
		}
	}
	const byCategory = [...sumBy(outs, (t) => t.category ?? "Sem categoria")]
		.sort((a, b) => b[1] - a[1])
		.map(([category, total]) => ({
			category,
			total: r(total),
			share_pct: expenses ? Math.round((total / expenses) * 1000) / 10 : 0,
			avg_previous_months: prev.length ? r(prevAvg.get(category) ?? 0) : null,
			change_vs_avg: prev.length ? r(total - (prevAvg.get(category) ?? 0)) : null,
		}));
	const method = (t: TxRow) => (t.card ? `Cartão ${t.card}` : `Conta ${t.account}`);
	return {
		month,
		scope,
		income: r(income),
		expenses: r(expenses),
		result: r(income - expenses),
		savings_rate_pct: income ? Math.round(((income - expenses) / income) * 1000) / 10 : null,
		income_by_category: [...sumBy(ins, (t) => t.category ?? "Sem categoria")]
			.sort((a, b) => b[1] - a[1])
			.map(([category, total]) => ({ category, total: r(total) })),
		expenses_by_category: byCategory,
		expenses_by_scope: Object.fromEntries([...sumBy(outs, (t) => t.scope)].map(([k, v]) => [k, r(v)])),
		expenses_by_nature: Object.fromEntries([...sumBy(outs, (t) => t.nature)].map(([k, v]) => [k, r(v)])),
		expenses_by_payment: [...sumBy(outs, method)]
			.sort((a, b) => b[1] - a[1])
			.map(([payment, total]) => ({ payment, total: r(total) })),
		top_counterparties: [...sumBy(outs, (t) => t.counterparty ?? t.description)]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 10)
			.map(([name, total]) => ({ name, total: r(total) })),
		pending: rows
			.filter((t) => t.status === "pending")
			.map((t) => ({
				id: t.id,
				date: t.date,
				description: t.description,
				amount: r(t.amount),
				type: t.type,
			})),
		uncategorized_count: rows.filter((t) => !t.category).length,
		compared_months: prev,
	};
}

type DreLines = {
	gross_revenue: number;
	deductions: number;
	net_revenue: number;
	costs: number;
	gross_profit: number;
	operating_expenses: number;
	operating_expenses_fixed: number;
	operating_expenses_variable: number;
	operating_result: number;
	financial_result: number;
	other_result: number;
	net_result: number;
	distributions: number;
	retained_result: number;
};

function dreLines(rows: TxRow[]): DreLines {
	const pick = (inbound: boolean, groups: (string | null)[]) =>
		sum(rows.filter((t) => isIn(t) === inbound && groups.includes(t.dre_group)));
	const gross_revenue = pick(true, ["revenue", "distribution"]);
	const deductions = pick(false, ["deduction"]);
	const costs = pick(false, ["cost"]);
	const opRows = rows.filter((t) => !isIn(t) && t.dre_group === "expense");
	const operating_expenses = sum(opRows);
	const financial_result = pick(true, ["financial"]) - pick(false, ["financial"]);
	const other_result = pick(true, ["other", null]) - pick(false, ["other", null]);
	const distributions = pick(false, ["distribution"]);
	const net_revenue = gross_revenue - deductions;
	const gross_profit = net_revenue - costs;
	const operating_result = gross_profit - operating_expenses;
	const net_result = operating_result + financial_result + other_result;
	const lines: DreLines = {
		gross_revenue,
		deductions,
		net_revenue,
		costs,
		gross_profit,
		operating_expenses,
		operating_expenses_fixed: sum(opRows.filter((t) => t.nature === "fixed")),
		operating_expenses_variable: sum(opRows.filter((t) => t.nature === "variable")),
		operating_result,
		financial_result,
		other_result,
		net_result,
		distributions,
		retained_result: net_result - distributions,
	};
	return Object.fromEntries(Object.entries(lines).map(([k, v]) => [k, r(v)])) as DreLines;
}

export function dre(db: Db, fromMonth: string, toMonth: string, scope: ScopeFilter = "all") {
	const months = monthsBetween(fromMonth, toMonth);
	const all = flows(db, `${fromMonth}-01`, `${toMonth}-31`, scope);
	const detail = [
		...sumBy(all, (t) => `${isIn(t) ? "in" : "out"}|${t.dre_group ?? "other"}|${t.category ?? "Sem categoria"}`),
	]
		.map(([k, v]) => {
			const [direction, group, category] = k.split("|");
			return { direction, group, category, total: r(v) };
		})
		.sort((a, b) => b.total - a.total);
	return {
		scope,
		from: fromMonth,
		to: toMonth,
		months: months.map((m) => ({
			month: m,
			...dreLines(all.filter((t) => t.date.startsWith(m))),
		})),
		total: dreLines(all),
		detail_by_category: detail,
		notes:
			scope === "all"
				? "Consolidado (PF+PJ): pró-labore e lucros entre PJ e PF se anulam e ficam de fora."
				: "Pró-labore/lucros recebidos entram como receita na PF e saem como distribuição na PJ.",
	};
}

const inScope = (scope: ScopeFilter, s: string) => scope === "all" || scope === s;

/** Média mensal de entradas e saídas variáveis avulsas (sem recorrência nem parcelas) dos últimos 3 meses. */
export function variableAverages(db: Db, month: string, scope: ScopeFilter) {
	const prev = historyMonths(db, month);
	if (!prev.length) return { income: 0, expenses: 0, months: prev };
	let income = 0;
	let expenses = 0;
	for (const m of prev) {
		for (const t of monthFlows(db, m, scope)) {
			if (t.recurring_id || t.installment_total || t.nature === "fixed") continue;
			if (isIn(t)) income += t.amount;
			else expenses += t.amount;
		}
	}
	return {
		income: income / prev.length,
		expenses: expenses / prev.length,
		months: prev,
	};
}

type FcStatus = "paid" | "pending" | "forecast";
type FcItem = {
	id: number | null;
	recurring_id: number | null;
	type: "income" | "expense";
	date: string;
	description: string;
	amount: number;
	scope: string;
	account: string | null;
	card: string | null;
	category: string | null;
	status: FcStatus;
	installment: string | null;
};
type FcInvoice = {
	card_id: number;
	card: string;
	month: string;
	due_date: string;
	total: number;
	paid: number;
	remaining: number;
	items: FcItem[];
};
type FcCtx = {
	cm: string;
	cards: CardRow[];
	avg: ReturnType<typeof variableAverages>;
	/** avg.expenses veio do orçamento do dia a dia (living_budget), não da média. */
	budgetConfigured: boolean;
	now: string;
	names: Map<string, string>;
};

const nameKey = (table: string, id: number | null) => `${table}:${id}`;

function forecastContext(db: Db, scope: ScopeFilter): FcCtx {
	const names = new Map<string, string>();
	for (const table of ["accounts", "cards", "categories"]) {
		for (const x of db.prepare(`SELECT id, name FROM ${table}`).all() as { id: number; name: string }[]) {
			names.set(nameKey(table, x.id), x.name);
		}
	}
	const cm = currentMonth();
	const avg = variableAverages(db, cm, scope);
	// O orçamento do dia a dia vale para o consolidado; PF e PJ sozinhas seguem a média de cada uma.
	const budget = scope === "all" ? getSetting<number | null>(db, "living_budget", null) : null;
	return {
		cm,
		cards: (db.prepare("SELECT * FROM cards WHERE archived = 0").all() as CardRow[]).filter((c) =>
			inScope(scope, c.scope),
		),
		avg: budget == null ? avg : { ...avg, expenses: toCents(budget) },
		budgetConfigured: budget != null,
		now: today(),
		names,
	};
}

const txItem = (t: TxRow): FcItem => ({
	id: t.id,
	recurring_id: t.recurring_id,
	type: isIn(t) ? "income" : "expense",
	date: t.date,
	description: t.description,
	amount: t.amount,
	scope: t.scope,
	account: t.account,
	card: t.card,
	category: t.category,
	status: t.status,
	installment: t.installment_total ? `${t.installment_number}/${t.installment_total}` : null,
});

const recurringItem = (x: RecurringRow, date: string, ctx: FcCtx): FcItem => ({
	id: null,
	recurring_id: x.id,
	type: x.type,
	date,
	description: x.description,
	amount: x.amount,
	scope: x.scope,
	account: ctx.names.get(nameKey("accounts", x.account_id)) ?? null,
	card: ctx.names.get(nameKey("cards", x.card_id)) ?? null,
	category: ctx.names.get(nameKey("categories", x.category_id)) ?? null,
	status: "forecast",
	installment: null,
});

/**
 * Os itens do mês pela ótica do caixa: lançamentos em conta (pagos e pendentes), recorrências ainda não lançadas,
 * faturas de cartão que vencem no mês (com as compras e recorrências de cartão delas) e a estimativa variável.
 * No mês corrente entram também os pendentes e as faturas em aberto de meses anteriores (atrasados).
 * É a fonte única da projeção de caixa e da previsão do mês. Valores em centavos.
 */
function monthDetail(db: Db, m: string, scope: ScopeFilter, ctx: FcCtx) {
	const { cm, now } = ctx;
	const future = m >= cm;
	const account: FcItem[] = [];
	const seen = new Set<number>();
	const add = (t: TxRow) => {
		if (t.account_id == null || t.type === "card_payment" || seen.has(t.id)) return;
		seen.add(t.id);
		account.push(txItem(t));
	};
	for (const t of monthFlows(db, m, scope)) add(t);
	if (future) {
		const pending = queryTx(
			db,
			"t.status = 'pending' AND t.account_id IS NOT NULL AND t.date BETWEEN ? AND ? AND (? = 'all' OR t.scope = ?)",
			[m === cm ? "0000-00-00" : `${m}-01`, `${m}-31`, scope, scope],
		);
		for (const t of pending) if (scope !== "all" || t.type === "income" || t.type === "expense") add(t);
		for (const x of pendingRecurring(db, m)) {
			if (inScope(scope, x.scope) && x.account_id) {
				account.push(recurringItem(x, dateInMonth(m, x.day_of_month), ctx));
			}
		}
	}
	account.sort(
		(a, b) => a.date.localeCompare(b.date) || (a.id ?? Number.MAX_SAFE_INTEGER) - (b.id ?? Number.MAX_SAFE_INTEGER),
	);

	const invs: FcInvoice[] = [];
	for (const card of ctx.cards) {
		const mine: FcInvoice[] = invoices(db, { card: card.id, ...(m === cm ? { to: m } : { month: m }) })
			.filter((inv) => inv.month === m || inv.remaining > 0)
			.map((inv) => ({
				card_id: card.id,
				card: card.name,
				month: inv.month,
				due_date: inv.due_date,
				total: inv.total,
				paid: inv.paid,
				remaining: inv.remaining,
				items: queryTx(
					db,
					"t.card_id = ? AND t.invoice_month = ? AND t.type IN ('expense', 'income')",
					[card.id, inv.month],
					"ORDER BY t.date, t.id",
				).map(txItem),
			}));
		if (future) {
			// Recorrências no cartão ainda não lançadas cuja fatura vence neste mês.
			for (const back of [0, 1, 2]) {
				const pm = addMonths(m, -back);
				if (pm < cm) continue;
				for (const x of pendingRecurring(db, pm).filter((x) => x.card_id === card.id)) {
					const date = dateInMonth(pm, x.day_of_month);
					if (invoiceMonth(date, card.closing_day, card.due_day) !== m) continue;
					let inv = mine.find((i) => i.month === m);
					if (!inv) {
						inv = {
							card_id: card.id,
							card: card.name,
							month: m,
							due_date: dateInMonth(m, card.due_day),
							total: 0,
							paid: 0,
							remaining: 0,
							items: [],
						};
						mine.push(inv);
					}
					const signed = x.type === "expense" ? x.amount : -x.amount;
					inv.total += signed;
					inv.remaining += signed;
					inv.items.push(recurringItem(x, date, ctx));
				}
			}
		}
		invs.push(...mine);
	}

	let estIn = 0;
	let estOut = 0;
	if (future) {
		const { avg } = ctx;
		estIn = avg.income;
		estOut = avg.expenses;
		if (m === cm) {
			// Mês corrente: os dias que faltam ainda gastam no ritmo do mês, mesmo que o mês já tenha passado da
			// média (ninguém fica sem comer até o dia 30). A receita avulsa é conservadora: só o que falta da média.
			const left = (daysInMonth(m) - Number(now.slice(8, 10)) + 1) / daysInMonth(m);
			const done = monthFlows(db, m, scope).filter(
				(t) => !t.recurring_id && !t.installment_total && t.nature !== "fixed" && isIn(t),
			);
			estIn = Math.max(0, Math.min(avg.income * left, avg.income - sum(done)));
			estOut = avg.expenses * left;
		}
	}
	return { account, invoices: invs, estIn, estOut };
}

type MonthDetail = ReturnType<typeof monthDetail>;

const sumOf = (xs: { amount: number }[]) => xs.reduce((s, x) => s + x.amount, 0);
const accountSum = (d: MonthDetail, type: FcItem["type"], paid: boolean) =>
	sumOf(d.account.filter((x) => x.type === type && (x.status === "paid") === paid));
const cardsRemaining = (d: MonthDetail) => d.invoices.reduce((s, x) => s + x.remaining, 0);

/**
 * Quanto o saldo desce, no pior dia do mês, abaixo do saldo do começo do mês (no mês corrente, de hoje): as contas
 * que vencem antes de o dinheiro entrar. O variável se espalha igual pelos dias; no mesmo dia, sai antes de entrar.
 */
function monthDip(d: MonthDetail, m: string, now: string) {
	const days = daysInMonth(m);
	const first = m === now.slice(0, 7) ? Number(now.slice(8, 10)) : 1;
	const day = (date: string) =>
		date.slice(0, 7) < m ? first : Math.max(first, Math.min(days, Number(date.slice(8, 10))));
	const ins = new Array<number>(days + 1).fill(0);
	const outs = new Array<number>(days + 1).fill(0);
	for (const x of d.account) {
		if (x.status === "paid") continue;
		if (x.type === "income") ins[day(x.date)] += x.amount;
		else outs[day(x.date)] += x.amount;
	}
	for (const inv of d.invoices) outs[day(inv.due_date)] += inv.remaining;
	const n = days - first + 1;
	let run = 0;
	let low = 0;
	for (let i = first; i <= days; i++) {
		run -= outs[i] + d.estOut / n;
		low = Math.min(low, run);
		run += ins[i] + d.estIn / n;
	}
	return -low;
}

/** Projeção de caixa: saldo em conta mês a mês, com o que é conhecido + média do variável. */
export function cashflowProjection(db: Db, months = 6, scope: ScopeFilter = "all") {
	const ctx = forecastContext(db, scope);
	const balances = accountBalances(db).filter((a) => inScope(scope, a.scope));
	const startingBalance = balances.filter((a) => a.kind !== "investment").reduce((s, a) => s + a.balance, 0);
	const invested = balances.filter((a) => a.kind === "investment").reduce((s, a) => s + a.balance, 0);
	const avg = ctx.avg;
	let balance = startingBalance;
	const result = [];
	for (let i = 0; i < months; i++) {
		const m = addMonths(ctx.cm, i);
		const d = monthDetail(db, m, scope, ctx);
		const knownIn = accountSum(d, "income", false);
		const knownOut = accountSum(d, "expense", false);
		const cardsOut = cardsRemaining(d);
		const inflow = knownIn + d.estIn;
		const outflow = knownOut + cardsOut + d.estOut;
		const lowest = balance - monthDip(d, m, ctx.now);
		balance += inflow - outflow;
		result.push({
			month: m,
			inflow: {
				known: r(knownIn),
				variable_estimate: r(d.estIn),
				total: r(inflow),
			},
			outflow: {
				known: r(knownOut),
				card_invoices: r(cardsOut),
				variable_estimate: r(d.estOut),
				total: r(outflow),
			},
			net: r(inflow - outflow),
			projected_balance: r(balance),
			lowest_balance: r(lowest),
		});
	}
	return {
		scope,
		starting_balance: r(startingBalance),
		invested_in_accounts: r(invested),
		living_budget: {
			monthly: r(avg.expenses),
			source: ctx.budgetConfigured ? "configurado" : "media",
			months: ctx.budgetConfigured ? [] : avg.months,
		},
		months: result,
		assumptions: [
			"Conhecido = pendentes já lançados + recorrências do mês ainda não lançadas + faturas em aberto.",
			ctx.budgetConfigured
				? `Gastos do dia a dia = orçamento configurado (living_budget), ${brl(avg.expenses)}/mês.`
				: `Gastos do dia a dia = média mensal de lançamentos avulsos de ${avg.months.length ? avg.months.join(", ") : "nenhum mês (sem histórico)"}.`,
			"Mês atual: os dias que restam gastam no ritmo do orçamento do dia a dia, proporcional aos dias.",
			"lowest_balance = o saldo no pior dia do mês (contas que vencem antes de o dinheiro entrar).",
			"Saldo inicial = contas não arquivadas, sem as de investimento.",
			historyWarning(avg.months),
		].filter(Boolean),
	};
}

const MAX_FORECAST_MONTHS = 36;

/**
 * Tudo o que entra e sai num mês, item a item, pela ótica do caixa. Mês passado: só o realizado. Mês corrente e
 * futuros: soma o que falta (pendentes, recorrências não lançadas, faturas) e a estimativa variável; o
 * `projected_balance` é o da projeção de caixa para o fim daquele mês.
 */
export function monthForecast(db: Db, month: string, scope: ScopeFilter = "all") {
	const ctx = forecastContext(db, scope);
	const last = addMonths(ctx.cm, MAX_FORECAST_MONTHS - 1);
	if (month > last) throw new UserError(`A previsão vai até ${MAX_FORECAST_MONTHS} meses à frente (${last}).`);
	const past = month < ctx.cm;
	const d = monthDetail(db, month, scope, ctx);
	let projected: number | null = null;
	if (!past) {
		projected = accountBalances(db)
			.filter((a) => inScope(scope, a.scope) && a.kind !== "investment")
			.reduce((s, a) => s + a.balance, 0);
		for (let m = ctx.cm; m <= month; m = addMonths(m, 1)) {
			const x = m === month ? d : monthDetail(db, m, scope, ctx);
			projected +=
				accountSum(x, "income", false) + x.estIn - accountSum(x, "expense", false) - cardsRemaining(x) - x.estOut;
		}
	}
	const inRealized = accountSum(d, "income", true);
	const inUpcoming = accountSum(d, "income", false);
	const outRealized =
		accountSum(d, "expense", true) + d.invoices.filter((i) => i.month === month).reduce((s, i) => s + i.paid, 0);
	const outUpcoming = accountSum(d, "expense", false) + cardsRemaining(d);
	const out = (x: FcItem) => ({ ...x, amount: r(x.amount) });
	const inTotal = inRealized + inUpcoming + d.estIn;
	const outTotal = outRealized + outUpcoming + d.estOut;
	return {
		month,
		scope,
		is_past: past,
		income: d.account.filter((x) => x.type === "income").map(out),
		expenses: d.account.filter((x) => x.type === "expense").map(out),
		card_invoices: d.invoices.map((inv) => ({
			...inv,
			total: r(inv.total),
			paid: r(inv.paid),
			remaining: r(inv.remaining),
			items: inv.items.map(out),
		})),
		variable_estimate: past
			? null
			: { income: r(d.estIn), expenses: r(d.estOut), months: ctx.avg.months, warning: historyWarning(ctx.avg.months) },
		totals: {
			inflow: { realized: r(inRealized), upcoming: r(inUpcoming), estimate: r(d.estIn), total: r(inTotal) },
			outflow: { realized: r(outRealized), upcoming: r(outUpcoming), estimate: r(d.estOut), total: r(outTotal) },
			net: r(inTotal - outTotal),
			projected_balance: projected == null ? null : r(projected),
		},
	};
}

export function netWorth(db: Db, scope: ScopeFilter = "all") {
	const accounts = accountBalances(db).filter((a) => inScope(scope, a.scope));
	const assets = (
		db.prepare("SELECT * FROM assets ORDER BY kind, name").all() as {
			id: number;
			name: string;
			kind: string;
			scope: string;
			value: number;
			liquid: number;
			is_reserve: number;
			updated_at: string;
		}[]
	).filter((a) => inScope(scope, a.scope));
	const cardIds = new Set(
		(
			db.prepare("SELECT id, scope FROM cards").all() as {
				id: number;
				scope: string;
			}[]
		)
			.filter((c) => inScope(scope, c.scope))
			.map((c) => c.id),
	);
	const cardDebt = invoices(db)
		.filter((i) => cardIds.has(i.card_id) && i.remaining > 0)
		.reduce((s, i) => s + i.remaining, 0);
	const cash = accounts.reduce((s, a) => s + a.balance, 0);
	const positive = assets.filter((a) => a.kind !== "debt");
	const debts = assets.filter((a) => a.kind === "debt").reduce((s, a) => s + a.value, 0);
	const assetTotal = positive.reduce((s, a) => s + a.value, 0);
	const liquid = cash + positive.filter((a) => a.liquid).reduce((s, a) => s + a.value, 0);
	return {
		scope,
		net_worth: r(cash + assetTotal - debts - cardDebt),
		liquid_assets: r(liquid),
		accounts: accounts.map((a) => ({
			name: a.name,
			scope: a.scope,
			kind: a.kind,
			balance: r(a.balance),
		})),
		assets: assets.map((a) => ({
			name: a.name,
			kind: a.kind,
			scope: a.scope,
			value: r(a.value),
			liquid: Boolean(a.liquid),
			reserve: Boolean(a.is_reserve),
			updated_at: a.updated_at,
		})),
		liabilities: { card_invoices_open: r(cardDebt), debts: r(debts) },
		totals: {
			accounts: r(cash),
			assets: r(assetTotal),
			liabilities: r(debts + cardDebt),
		},
	};
}

export type ReserveTargetMode = "expenses" | "income" | "fixed";

export const reserveDefaults = {
	reserve_months: 6,
	reserve_horizon_months: 12,
	reserve_min_rate: 0.2,
	reserve_target_mode: "expenses" as ReserveTargetMode,
	reserve_target_amount: null as number | null,
	invest_share: 0.5,
	living_budget: null as number | null,
};

export function reserveSettings(db: Db) {
	const d = reserveDefaults;
	return {
		reserve_months: getSetting(db, "reserve_months", d.reserve_months),
		reserve_horizon_months: getSetting(db, "reserve_horizon_months", d.reserve_horizon_months),
		reserve_min_rate: getSetting(db, "reserve_min_rate", d.reserve_min_rate),
		reserve_target_mode: getSetting(db, "reserve_target_mode", d.reserve_target_mode),
		reserve_target_amount: getSetting(db, "reserve_target_amount", d.reserve_target_amount),
		invest_share: getSetting(db, "invest_share", d.invest_share),
		living_budget: getSetting(db, "living_budget", d.living_budget),
	};
}

const brl = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;

/** Contas e bens marcados como reserva. De uma conta conta o saldo menos reserve_excluded. */
function reserveSources(db: Db) {
	const accounts = accountBalances(db)
		.filter((a) => a.is_reserve)
		.map((a) => ({
			name: a.name,
			type: "conta",
			value: Math.max(0, a.balance - a.reserve_excluded),
			balance: a.balance,
			excluded: a.reserve_excluded,
		}));
	const assets = (
		db.prepare("SELECT name, value FROM assets WHERE is_reserve = 1 AND kind <> 'debt'").all() as {
			name: string;
			value: number;
		}[]
	).map((a) => ({ name: a.name, type: "patrimônio", value: a.value, balance: a.value, excluded: 0 }));
	return [...accounts, ...assets];
}

/**
 * Reserva de emergência. Meta: média de gastos × meses (expenses), média de renda × meses (income)
 * ou valor fixo (fixed). Quanto dá para guardar (disponível) sai da projeção de caixa (savingCapacity): o que
 * sobra depois das contas, faturas, do orçamento do dia a dia e do colchão, sem nenhum mês no vermelho — a mesma
 * folga das metas. Mês passado: a sobra realizada. Aporte = o disponível, limitado ao que falta; ao menos o que
 * falta ÷ reserve_horizon_months ou reserve_min_rate do disponível. Meta atingida: o disponível se divide entre
 * investimentos (invest_share) e dinheiro livre.
 */
export function reservePlan(db: Db, month = currentMonth()) {
	const s = reserveSettings(db);
	const prev = historyMonths(db, month);
	let avgExpenses = 0;
	let avgIncome = 0;
	for (const m of prev) {
		const rows = monthFlows(db, m, "all");
		avgExpenses += sum(rows.filter((t) => !isIn(t))) / prev.length;
		avgIncome += sum(rows.filter(isIn)) / prev.length;
	}
	const basis = prev.length ? "historico" : "recorrencias";
	if (!prev.length) {
		const templates = db.prepare("SELECT type, amount, frequency FROM recurring WHERE active = 1").all() as {
			type: string;
			amount: number;
			frequency: string;
		}[];
		const monthly = (type: string) =>
			templates
				.filter((x) => x.type === type)
				.reduce((a, x) => a + (x.frequency === "yearly" ? x.amount / 12 : x.amount), 0);
		avgExpenses = monthly("expense");
		avgIncome = monthly("income");
	}

	const items = monthItems(db, month, "all");
	const income = sumItems(items, true);
	const expenses = sumItems(items, false);
	const surplus = income - expenses;
	const positive = Math.max(0, surplus);

	const sources = reserveSources(db);
	const current = sources.reduce((a, x) => a + x.value, 0);
	const notes: (string | null)[] = [];
	let mode = s.reserve_target_mode;
	if (mode === "fixed" && !s.reserve_target_amount) {
		notes.push("Meta fixa sem reserve_target_amount: usei a média de gastos.");
		mode = "expenses";
	}
	const target =
		mode === "fixed"
			? toCents(s.reserve_target_amount ?? 0)
			: (mode === "income" ? avgIncome : avgExpenses) * s.reserve_months;
	const gap = Math.max(0, target - current);

	const cash = savingCapacity(db);
	const cap = toCents(cash.monthly_capacity);
	const past = month < currentMonth();
	const available = past ? positive : cash.starts_month && month >= cash.starts_month ? cap : 0;
	const contribution = (avail: number) =>
		avail > 0 && gap > 0
			? Math.min(avail, gap, Math.max(gap / s.reserve_horizon_months, avail * s.reserve_min_rate))
			: 0;
	const suggested = contribution(available);
	// Daqui para a frente o aporte segue a folga do caixa, que pode começar só num mês seguinte.
	const perMonth = past ? suggested : contribution(cap);
	const begin = !past && cash.starts_month && cash.starts_month > month ? cash.starts_month : month;
	const offset = monthsBetween(month, begin).length - 1;
	const monthsToTarget = gap === 0 ? 0 : perMonth > 0 ? offset + Math.ceil(gap / perMonth) : null;
	const investments = gap === 0 ? available * s.invest_share : 0;
	const projection = [];
	let acc = current;
	for (let i = 0; i < 12; i++) {
		const m = addMonths(month, i);
		if (m >= begin) acc = Math.min(target > current ? target : acc, acc + perMonth);
		projection.push({ month: m, reserve: r(acc) });
	}
	const warning = historyWarning(prev);
	return {
		month,
		settings: s,
		target_mode: mode,
		avg_monthly_expenses: r(avgExpenses),
		avg_monthly_income: r(avgIncome),
		avg_basis: basis,
		avg_months: prev,
		history_warning: warning,
		target: r(target),
		current: r(current),
		gap: r(gap),
		coverage_months: avgExpenses ? Math.round((current / avgExpenses) * 10) / 10 : null,
		month_income: r(income),
		month_expenses: r(expenses),
		month_surplus: r(surplus),
		available_to_save: r(available),
		suggested_contribution: r(suggested),
		free_after_contribution: r(available - suggested),
		distribution: {
			reserve: r(suggested),
			investments: r(investments),
			free: r(available - suggested - investments),
		},
		cash_plan: {
			monthly_capacity: cash.monthly_capacity,
			starts_month: cash.starts_month,
			living_budget: cash.living_budget,
			cushion: cash.cushion,
			cushion_margin: cash.cushion_margin,
			lowest_projected_balance: cash.lowest_projected_balance,
			lowest_month: cash.lowest_month,
			warning: cash.warning,
		},
		after_target:
			gap === 0
				? null
				: {
						from_month: monthsToTarget ? addMonths(month, monthsToTarget) : null,
						investments: r(cap * s.invest_share),
						free: r(cap * (1 - s.invest_share)),
					},
		months_to_target: monthsToTarget,
		reserve_projection: projection,
		reserve_sources: sources.map((x) => ({
			name: x.name,
			type: x.type,
			value: r(x.value),
			...(x.excluded ? { balance: r(x.balance), excluded: r(x.excluded) } : {}),
		})),
		notes: [
			...notes,
			warning,
			gap === 0
				? `Meta da reserva atingida: ${Math.round(s.invest_share * 100)}% da sobra vai para investimentos e o resto fica livre (invest_share).`
				: null,
			past
				? surplus <= 0
					? "O mês não teve sobra (receitas ≤ despesas): nada a reservar."
					: null
				: "Quanto guardar sai da projeção de caixa (a mesma folga das metas): já separa contas, faturas, o dia a dia e o colchão.",
			!past ? cash.warning : null,
			!sources.length ? "Nenhuma conta ou patrimônio marcado como reserva (is_reserve)." : null,
		].filter(Boolean),
	};
}

/**
 * Quanto do investimento garante o limite: só o aplicado (saldo inicial + aportes − resgates), nunca o rendimento,
 * e nunca mais que o saldo (uma perda ou um IR sai dele).
 */
function guaranteedAmount(db: Db, account: { id: number; balance: number }) {
	const { principal } = db
		.prepare(
			`SELECT a.initial_balance + COALESCE(SUM(CASE
				WHEN t.type = 'transfer_in' THEN t.amount WHEN t.type = 'transfer_out' THEN -t.amount END), 0) AS principal
			FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id AND t.status = 'paid'
			WHERE a.id = ? GROUP BY a.id`,
		)
		.get(account.id) as { principal: number };
	return Math.max(0, Math.min(account.balance, principal));
}

/**
 * Limite do cartão = limite próprio + o que foi aplicado no investimento que o garante (ex.: CDB Mais Limite),
 * sem o rendimento.
 * Uso previsto = faturas em aberto + recorrências no cartão até o próximo vencimento.
 */
export function cardLimit(db: Db, card: CardRow) {
	const collateral =
		card.collateral_account_id != null
			? accountBalances(db, true).find((a) => a.id === card.collateral_account_id)
			: undefined;
	if (card.credit_limit == null && !collateral) return null;
	const guaranteed = collateral ? guaranteedAmount(db, collateral) : 0;
	const limit = (card.credit_limit ?? 0) + guaranteed;
	const open = invoices(db, { card: card.id }).filter((i) => i.remaining > 0);
	const used = open.reduce((s, i) => s + i.remaining, 0);
	const cm = currentMonth();
	const until = open[0]?.due_date ?? dateInMonth(addMonths(cm, 1), card.due_day);
	let upcoming = 0;
	for (const m of [cm, addMonths(cm, 1)]) {
		for (const x of pendingRecurring(db, m)) {
			if (x.card_id !== card.id || dateInMonth(m, x.day_of_month) > until) continue;
			upcoming += x.type === "expense" ? x.amount : -x.amount;
		}
	}
	const projected = used + upcoming;
	const over = Math.max(0, projected - limit);
	return {
		limit: r(limit),
		own_limit: card.credit_limit == null ? null : r(card.credit_limit),
		collateral_account: collateral?.name ?? null,
		collateral_balance: collateral ? r(guaranteed) : null,
		used: r(used),
		available: r(limit - used),
		recurring_until_next_due: r(upcoming),
		projected_use: r(projected),
		until,
		over_limit_by: r(over),
		invest_needed: collateral ? r(over) : null,
		warning: over
			? `${card.name}: uso previsto de ${brl(projected)} até ${until} passa o limite de ${brl(limit)} em ${brl(over)}${
					collateral ? `; invista mais ${brl(over)} em ${collateral.name} para cobrir.` : "."
				}`
			: null,
	};
}

/** Contas a pagar e a receber até `days` dias (e as atrasadas), faturas a vencer e alertas de limite. */
export function upcomingBills(db: Db, days = 15) {
	const now = today();
	const until = addDays(now, days);
	const when = (date: string) => ({ days_left: daysBetween(now, date), overdue: date < now });
	const names = new Map(accountBalances(db, true).map((a) => [a.id, a.name]));
	const pending = queryTx(
		db,
		"t.status = 'pending' AND t.account_id IS NOT NULL AND t.type <> 'transfer_in' AND t.date <= ?",
		[until],
		"ORDER BY t.date, t.id",
	);
	const notGenerated = monthsBetween(currentMonth(), until.slice(0, 7)).flatMap((m) =>
		pendingRecurring(db, m).flatMap((x) => {
			const date = dateInMonth(m, x.day_of_month);
			if (!x.account_id || date > until) return [];
			return [
				{
					recurring_id: x.id,
					type: x.type,
					date,
					description: x.description,
					amount: x.amount,
					scope: x.scope,
					account: names.get(x.account_id) ?? null,
					...when(date),
				},
			];
		}),
	);
	const cardInvoices = invoices(db).filter((i) => i.remaining > 0 && i.due_date <= until);
	const cards = db.prepare("SELECT * FROM cards WHERE archived = 0").all() as CardRow[];
	const pay = pending.filter((t) => t.type !== "income");
	const receive = pending.filter((t) => t.type === "income");
	const recurringTotal = (type: string) =>
		notGenerated.filter((x) => x.type === type).reduce((s, x) => s + x.amount, 0);
	return {
		today: now,
		until,
		to_pay: pay.map((t) => ({ ...formatTx(t), ...when(t.date) })),
		to_receive: receive.map((t) => ({ ...formatTx(t), ...when(t.date) })),
		card_invoices: cardInvoices.map((i) => ({
			card: i.card,
			holder: i.holder ?? "eu",
			month: i.month,
			due_date: i.due_date,
			status: i.status,
			remaining: r(i.remaining),
			...when(i.due_date),
		})),
		recurring_not_generated: notGenerated.map((x) => ({ ...x, amount: r(x.amount) })),
		totals: {
			to_pay: r(sum(pay) + cardInvoices.reduce((s, i) => s + i.remaining, 0) + recurringTotal("expense")),
			to_receive: r(sum(receive) + recurringTotal("income")),
		},
		card_limit_alerts: cards.flatMap((c) => {
			const l = cardLimit(db, c);
			return l?.warning ? [l.warning] : [];
		}),
	};
}

type GoalRow = {
	id: number;
	name: string;
	target: number;
	deadline: string | null;
	source: "reserve" | "account" | "manual";
	account_id: number | null;
	saved: number;
	notes: string | null;
	deadline_mode: "fixed" | "auto" | "none";
	priority: number;
};

/** Margem do colchão: quanto do orçamento do dia a dia um mês pode sair mais caro sem apertar. */
const CUSHION_MARGIN = 0.2;

/**
 * Quanto dá para guardar por mês sem o caixa (PF + PJ, sem as contas de investimento) descer da margem em nenhum
 * dia dos próximos `months` meses, depois de contas, recorrências, faturas e o orçamento do dia a dia.
 * Margem = 20% do orçamento do dia a dia (um mês mais caro), que nunca vira sugestão de guardar.
 * Guardando c por mês a partir do mês s (no fim de cada mês): no fim do mês i saíram (i − s + 1) × c e, no pior
 * dia do mês i, (i − s) × c. Então c = min((fim_i − margem) ÷ (i − s + 1), (pior_i − margem) ÷ (i − s)).
 * s = o primeiro mês a partir do qual nenhum mês fica abaixo da margem mesmo sem guardar.
 * Colchão = margem + a maior descida dentro de um mês (contas antes da receita) a partir de s: o mínimo que fica
 * na conta no começo de cada mês.
 */
export function savingCapacity(db: Db, months = 12) {
	const p = cashflowProjection(db, months, "all");
	const margin = toCents(p.living_budget.monthly) * CUSHION_MARGIN;
	const ends = p.months.map((m) => toCents(m.projected_balance) - margin);
	const lows = p.months.map((m) => toCents(m.lowest_balance) - margin);
	const start = Math.max(
		0,
		ends.findLastIndex((b) => b < 0) + 1,
		lows.findLastIndex((b) => b < 0),
	);
	let capacity = 0;
	if (start < months) {
		capacity = Number.POSITIVE_INFINITY;
		for (let i = start; i < months; i++) {
			capacity = Math.min(capacity, ends[i] / (i - start + 1));
			if (i > start) capacity = Math.min(capacity, lows[i] / (i - start));
		}
		capacity = Math.max(0, Math.floor(capacity));
	}
	const startMonth = start < months ? p.months[start].month : null;
	const opening = (i: number) => toCents(i ? p.months[i - 1].projected_balance : p.starting_balance);
	const dips = p.months.map((m, i) => opening(i) - toCents(m.lowest_balance));
	const cushion = margin + Math.max(0, ...dips.slice(start < months ? start : 0));
	const lowsRaw = p.months.map((m) => toCents(m.lowest_balance));
	const low = lowsRaw.indexOf(Math.min(...lowsRaw));
	const leftovers = p.months.map((m) => toCents(m.net));
	const budget = p.living_budget;
	return {
		monthly_capacity: r(capacity),
		starts_month: capacity ? startMonth : null,
		horizon_months: months,
		living_budget: budget,
		cushion: r(cushion),
		cushion_margin: r(margin),
		avg_monthly_leftover: r(leftovers.reduce((a, b) => a + b, 0) / leftovers.length),
		lowest_projected_balance: r(lowsRaw[low]),
		lowest_month: p.months[low].month,
		months: p.months.map((m) => ({
			month: m.month,
			inflow: m.inflow.total,
			outflow: m.outflow.total,
			leftover: m.net,
			projected_balance: m.projected_balance,
			lowest_balance: m.lowest_balance,
		})),
		warning: start
			? `O caixa previsto fica ${lowsRaw[low] < 0 ? "negativo" : "abaixo da margem"} (pior dia: ${brl(lowsRaw[low])} em ${p.months[low].month}) mesmo sem guardar nada: cubra isso primeiro. ${
					capacity ? `Guardar só a partir de ${startMonth}.` : "Não há folga para guardar no horizonte."
				}`
			: capacity
				? null
				: "Sem folga para guardar sem deixar o caixa no vermelho.",
		notes: [
			"Caixa consolidado PF + PJ (o dinheiro da PJ chega à PF como distribuição de lucros).",
			`Sobra do mês = entradas − contas, recorrências, faturas previstas e o dia a dia (${brl(toCents(budget.monthly))}/mês, ${
				budget.source === "configurado" ? "orçamento configurado" : "média do histórico"
			}).`,
			`Colchão de ${brl(cushion)}: ${brl(margin)} de margem (20% do dia a dia) + ${brl(cushion - margin)} da maior descida dentro de um mês, quando as contas vencem antes de o dinheiro entrar. Ele fica na conta e nunca entra no quanto guardar.`,
			budget.source === "configurado" ? null : historyWarning(budget.months),
		].filter(Boolean),
	};
}

/**
 * Metas. Prazo fixed: quanto guardar por mês até o prazo. auto: a folga do caixa (savingCapacity), menos o que
 * as metas com prazo fixo pedem, vai para as metas automáticas uma de cada vez, por prioridade (empate: reserva
 * primeiro), e daí sai o prazo estimado. none: só progresso e quanto falta.
 */
export function goalsStatus(db: Db) {
	const rows = db
		.prepare("SELECT * FROM goals ORDER BY priority, source <> 'reserve', deadline IS NULL, deadline, id")
		.all() as GoalRow[];
	const capacity = savingCapacity(db);
	if (!rows.length) return { saving_capacity: capacity, goals: [] };
	const cm = currentMonth();
	const reserve = reserveSources(db).reduce((a, x) => a + x.value, 0);
	const accounts = new Map(accountBalances(db, true).map((a) => [a.id, a]));
	const base = rows.map((g) => {
		const account = g.account_id != null ? accounts.get(g.account_id) : undefined;
		const current = g.source === "reserve" ? reserve : g.source === "account" ? (account?.balance ?? 0) : g.saved;
		const gap = Math.max(0, g.target - current);
		const monthsLeft = g.deadline_mode === "fixed" && g.deadline ? monthsBetween(cm, g.deadline).length : null;
		const needed = monthsLeft == null ? null : gap === 0 ? 0 : monthsLeft === 0 ? gap : gap / monthsLeft;
		return { g, account, current, gap, monthsLeft, needed };
	});
	const cap = toCents(capacity.monthly_capacity);
	const free = Math.max(0, cap - base.reduce((s, x) => s + (x.needed ?? 0), 0));
	let fixedSoFar = 0;
	// As metas automáticas começam quando a folga começa (depois de um mês negativo, se houver).
	let offset = capacity.starts_month ? monthsBetween(cm, capacity.starts_month).length - 1 : 0;
	const goals = base.map(({ g, account, current, gap, monthsLeft, needed }) => {
		let monthly = needed;
		let deadline = g.deadline_mode === "fixed" ? g.deadline : null;
		let months: number | null = monthsLeft;
		let starts: string | null = null;
		let onTrack: boolean | null = null;
		let warning: string | null = null;
		if (g.deadline_mode === "fixed") {
			fixedSoFar += needed ?? 0;
			onTrack = fixedSoFar <= cap;
			if (monthsLeft === 0 && gap > 0) warning = "Prazo vencido sem atingir a meta.";
			else if (!onTrack) {
				warning = `Guardar ${brl(needed ?? 0)}/mês aqui (somado às metas antes dela) passa a folga de ${brl(cap)}/mês e deixa o caixa no vermelho.`;
			}
		} else if (g.deadline_mode === "auto") {
			if (gap === 0) {
				monthly = 0;
				months = 0;
			} else if (free > 0) {
				monthly = free;
				months = Math.ceil(gap / free);
				starts = addMonths(cm, offset);
				deadline = addMonths(cm, offset + months - 1);
				offset += months;
			} else {
				warning = "Sem folga no caixa para esta meta agora (depois das contas e das metas com prazo fixo).";
			}
		}
		return {
			id: g.id,
			name: g.name,
			target: r(g.target),
			deadline_mode: g.deadline_mode,
			priority: g.priority,
			deadline,
			estimated: g.deadline_mode === "auto",
			source: g.source,
			account: account?.name ?? null,
			current: r(current),
			gap: r(gap),
			progress_pct: Math.min(100, Math.round((current / g.target) * 1000) / 10),
			months_left: months,
			monthly_needed: monthly == null ? null : r(monthly),
			starts_month: starts,
			on_track: onTrack,
			warning,
			notes: g.notes,
		};
	});
	return { saving_capacity: capacity, goals };
}

/** Quanto sobra no mês: resultado da PJ que pode virar distribuição de lucros e a sobra da PF. */
export function monthLeftover(db: Db, month = currentMonth()) {
	const pj = monthItems(db, month, "pj");
	const distributed = pj.filter((x) => !x.inbound && x.dre_group === "distribution").reduce((s, x) => s + x.amount, 0);
	const pjIn = sumItems(pj, true);
	const pjOut = sumItems(pj, false) - distributed;
	const pjResult = pjIn - pjOut;
	const notDistributed = Math.max(0, pjResult - distributed);
	const pjCash = month === currentMonth() ? toCents(cashflowProjection(db, 1, "pj").months[0].projected_balance) : null;
	const distributable = pjCash == null ? notDistributed : Math.max(0, Math.min(notDistributed, pjCash));
	const pf = monthItems(db, month, "pf");
	const pfLeft = sumItems(pf, true) - sumItems(pf, false);
	return {
		month,
		pj: {
			income: r(pjIn),
			expenses: r(pjOut),
			result_before_distributions: r(pjResult),
			already_distributed: r(distributed),
			not_distributed: r(notDistributed),
			cash_end_of_month_projected: pjCash == null ? null : r(pjCash),
			distributable_profit: r(distributable),
		},
		pf: {
			income: r(sumItems(pf, true)),
			expenses: r(sumItems(pf, false)),
			leftover: r(pfLeft),
			leftover_if_distributed: r(pfLeft + distributable),
		},
		notes: [
			"Inclui o que já foi lançado e as recorrências do mês ainda não lançadas, por competência (data da compra).",
			"Pró-labore não é calculado aqui: lance o valor que a contabilidade informar (transferência PJ→PF com categoria Pró-labore).",
			"Distribuível = resultado da PJ no mês − pró-labore/lucros já pagos, limitado ao caixa previsto da PJ no fim do mês.",
			"Impostos que vencem no mês seguinte (ex.: DAS) precisam estar lançados para não superestimar o distribuível.",
		],
	};
}
