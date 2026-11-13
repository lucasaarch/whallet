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
	return {
		cm,
		cards: (db.prepare("SELECT * FROM cards WHERE archived = 0").all() as CardRow[]).filter((c) =>
			inScope(scope, c.scope),
		),
		avg: variableAverages(db, cm, scope),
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
			// Mês corrente: só o que ainda falta da média, proporcional aos dias restantes.
			const left = (daysInMonth(m) - Number(now.slice(8, 10)) + 1) / daysInMonth(m);
			const done = monthFlows(db, m, scope).filter(
				(t) => !t.recurring_id && !t.installment_total && t.nature !== "fixed",
			);
			estIn = Math.max(0, Math.min(avg.income * left, avg.income - sum(done.filter(isIn))));
			estOut = Math.max(0, Math.min(avg.expenses * left, avg.expenses - sum(done.filter((t) => !isIn(t)))));
		}
	}
	return { account, invoices: invs, estIn, estOut };
}

type MonthDetail = ReturnType<typeof monthDetail>;

const sumOf = (xs: { amount: number }[]) => xs.reduce((s, x) => s + x.amount, 0);
const accountSum = (d: MonthDetail, type: FcItem["type"], paid: boolean) =>
	sumOf(d.account.filter((x) => x.type === type && (x.status === "paid") === paid));
const cardsRemaining = (d: MonthDetail) => d.invoices.reduce((s, x) => s + x.remaining, 0);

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
		});
	}
	return {
		scope,
		starting_balance: r(startingBalance),
		invested_in_accounts: r(invested),
		months: result,
		assumptions: [
			"Conhecido = pendentes já lançados + recorrências do mês ainda não lançadas + faturas em aberto.",
			`Variável = média mensal de lançamentos avulsos de ${avg.months.length ? avg.months.join(", ") : "nenhum mês (sem histórico)"}.`,
			"Mês atual: só o que ainda falta da média variável, proporcional aos dias que restam.",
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
 * ou valor fixo (fixed). Aporte sugerido no mês: o que sobra, limitado ao que falta; nunca menos que
 * reserve_min_rate da sobra enquanto a meta não foi atingida. Meta atingida: a sobra se divide entre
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

	let suggested = 0;
	if (surplus > 0 && gap > 0) {
		suggested = Math.min(surplus, gap, Math.max(gap / s.reserve_horizon_months, surplus * s.reserve_min_rate));
	}
	const monthsToTarget = gap === 0 ? 0 : suggested > 0 ? Math.ceil(gap / suggested) : null;
	const investments = gap === 0 ? positive * s.invest_share : 0;
	const projection = [];
	let acc = current;
	for (let i = 1; i <= 12; i++) {
		acc = Math.min(target > current ? target : acc, acc + suggested);
		projection.push({ month: addMonths(month, i - 1), reserve: r(acc) });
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
		suggested_contribution: r(suggested),
		free_after_contribution: r(surplus - suggested),
		distribution: {
			reserve: r(suggested),
			investments: r(investments),
			free: r(positive - suggested - investments),
		},
		after_target:
			gap === 0
				? null
				: {
						from_month: monthsToTarget ? addMonths(month, monthsToTarget) : null,
						investments: r(positive * s.invest_share),
						free: r(positive * (1 - s.invest_share)),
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
			surplus <= 0 ? "O mês não tem sobra (receitas ≤ despesas): nada a reservar." : null,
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

/**
 * Quanto dá para guardar por mês sem o caixa (PF + PJ, sem as contas de investimento) ficar negativo em
 * nenhum dos próximos `months` meses, depois de contas, recorrências, faturas e média dos variáveis.
 * Se o caixa já fica negativo em algum mês mesmo sem guardar nada, guardar só começa depois do último mês
 * negativo (s). Guardando c por mês a partir de s, no mês i saíram (i − s + 1) × c: c = min(saldo_i ÷ (i − s + 1)).
 */
export function savingCapacity(db: Db, months = 12) {
	const p = cashflowProjection(db, months, "all");
	const balances = p.months.map((m) => toCents(m.projected_balance));
	const start = balances.findLastIndex((b) => b < 0) + 1;
	const rest = balances.slice(start);
	const capacity = rest.length ? Math.max(0, Math.floor(Math.min(...rest.map((b, i) => b / (i + 1))))) : 0;
	const startMonth = start < months ? p.months[start].month : null;
	const low = balances.indexOf(Math.min(...balances));
	const leftovers = p.months.map((m) => toCents(m.net));
	return {
		monthly_capacity: r(capacity),
		starts_month: capacity ? startMonth : null,
		horizon_months: months,
		avg_monthly_leftover: r(leftovers.reduce((a, b) => a + b, 0) / leftovers.length),
		lowest_projected_balance: r(balances[low]),
		lowest_month: p.months[low].month,
		months: p.months.map((m) => ({
			month: m.month,
			inflow: m.inflow.total,
			outflow: m.outflow.total,
			leftover: m.net,
			projected_balance: m.projected_balance,
		})),
		warning: start
			? `O caixa previsto fica negativo (mínimo de ${brl(balances[low])} em ${p.months[low].month}) mesmo sem guardar nada: cubra isso primeiro. ${
					capacity ? `Guardar só a partir de ${startMonth}.` : "Não há folga para guardar no horizonte."
				}`
			: capacity
				? null
				: "Sem folga para guardar sem deixar o caixa no vermelho.",
		notes: [
			"Caixa consolidado PF + PJ (o dinheiro da PJ chega à PF como distribuição de lucros).",
			"Sobra do mês = entradas − contas, recorrências, faturas previstas e média dos gastos variáveis.",
			historyWarning(variableAverages(db, currentMonth(), "all").months),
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
