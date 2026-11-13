import type { Db } from "./db.ts";
import {
	accountBalances,
	type CardRow,
	currentMonth,
	getSetting,
	invoices,
	pendingRecurring,
	queryTx,
	type TxRow,
} from "./ledger.ts";
import { addMonths, dateInMonth, daysInMonth, invoiceMonth, monthsBetween, today, toReais } from "./util.ts";

export type ScopeFilter = "pf" | "pj" | "all";

const r = toReais;
const isIn = (t: TxRow) => t.type === "income" || t.type === "transfer_in";

/**
 * Entradas e saídas que contam como resultado no período, pela data (competência).
 * Fora: pagamento de fatura (a compra já contou) e transferências entre contas próprias.
 * Transferência PJ↔PF com categoria (pró-labore, lucros) conta em cada lado, mas não no consolidado.
 */
export function flows(db: Db, fromDate: string, toDate: string, scope: ScopeFilter = "all"): TxRow[] {
	return queryTx(
		db,
		`t.date BETWEEN ? AND ? AND t.type <> 'card_payment'
		AND (t.type IN ('income', 'expense') OR (? <> 'all' AND t.category_id IS NOT NULL))
		AND (? = 'all' OR t.scope = ?)`,
		[fromDate, toDate, scope, scope, scope],
		"ORDER BY t.date, t.id",
	);
}

const monthFlows = (db: Db, month: string, scope: ScopeFilter) => flows(db, `${month}-01`, `${month}-31`, scope);

function sumBy<K extends string>(rows: TxRow[], key: (t: TxRow) => K) {
	const map = new Map<K, number>();
	for (const t of rows) map.set(key(t), (map.get(key(t)) ?? 0) + t.amount);
	return map;
}

const sum = (rows: TxRow[]) => rows.reduce((s, t) => s + t.amount, 0);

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

/** Projeção de caixa: saldo em conta mês a mês, com o que é conhecido + média do variável. */
export function cashflowProjection(db: Db, months = 6, scope: ScopeFilter = "all") {
	const cm = currentMonth();
	const balances = accountBalances(db).filter((a) => inScope(scope, a.scope));
	let balance = balances.filter((a) => a.kind !== "investment").reduce((s, a) => s + a.balance, 0);
	const invested = balances.filter((a) => a.kind === "investment").reduce((s, a) => s + a.balance, 0);
	const cards = (db.prepare("SELECT * FROM cards WHERE archived = 0").all() as CardRow[]).filter((c) =>
		inScope(scope, c.scope),
	);
	const avg = variableAverages(db, cm, scope);
	const now = today();
	const result = [];
	for (let i = 0; i < months; i++) {
		const m = addMonths(cm, i);
		const pending = queryTx(
			db,
			"t.status = 'pending' AND t.account_id IS NOT NULL AND t.date BETWEEN ? AND ? AND (? = 'all' OR t.scope = ?)",
			[i === 0 ? "0000-00-00" : `${m}-01`, `${m}-31`, scope, scope],
		).filter((t) => scope !== "all" || t.type === "income" || t.type === "expense" || t.type === "card_payment");
		const recurring = pendingRecurring(db, m).filter((x) => inScope(scope, x.scope));
		let knownIn = 0;
		let knownOut = 0;
		for (const t of pending) {
			if (t.type === "card_payment") continue; // já está no restante da fatura
			if (isIn(t)) knownIn += t.amount;
			else knownOut += t.amount;
		}
		for (const x of recurring.filter((x) => x.account_id)) {
			if (x.type === "income") knownIn += x.amount;
			else knownOut += x.amount;
		}
		let cardsOut = 0;
		for (const card of cards) {
			const inv = invoices(db, {
				card: card.id,
				...(i === 0 ? { to: m } : { month: m }),
			});
			cardsOut += inv.reduce((s, x) => s + x.remaining, 0);
			// Recorrências no cartão ainda não lançadas cuja fatura vence neste mês.
			for (const back of [0, 1, 2]) {
				const pm = addMonths(m, -back);
				if (pm < cm) continue;
				for (const x of pendingRecurring(db, pm).filter((x) => x.card_id === card.id)) {
					if (invoiceMonth(dateInMonth(pm, x.day_of_month), card.closing_day, card.due_day) === m) {
						cardsOut += x.type === "expense" ? x.amount : -x.amount;
					}
				}
			}
		}
		let estIn = avg.income;
		let estOut = avg.expenses;
		if (i === 0) {
			// Mês corrente: só o que falta da média, proporcional aos dias restantes.
			const left = (daysInMonth(m) - Number(now.slice(8, 10)) + 1) / daysInMonth(m);
			const done = monthFlows(db, m, scope).filter(
				(t) => !t.recurring_id && !t.installment_total && t.nature !== "fixed",
			);
			estIn = Math.max(0, Math.min(avg.income * left, avg.income - sum(done.filter(isIn))));
			estOut = Math.max(0, Math.min(avg.expenses * left, avg.expenses - sum(done.filter((t) => !isIn(t)))));
		}
		const inflow = knownIn + estIn;
		const outflow = knownOut + cardsOut + estOut;
		balance += inflow - outflow;
		result.push({
			month: m,
			inflow: {
				known: r(knownIn),
				variable_estimate: r(estIn),
				total: r(inflow),
			},
			outflow: {
				known: r(knownOut),
				card_invoices: r(cardsOut),
				variable_estimate: r(estOut),
				total: r(outflow),
			},
			net: r(inflow - outflow),
			projected_balance: r(balance),
		});
	}
	return {
		scope,
		starting_balance: r(balances.filter((a) => a.kind !== "investment").reduce((s, a) => s + a.balance, 0)),
		invested_in_accounts: r(invested),
		months: result,
		assumptions: [
			"Conhecido = pendentes já lançados + recorrências do mês ainda não lançadas + faturas em aberto.",
			`Variável = média mensal de lançamentos avulsos de ${avg.months.length ? avg.months.join(", ") : "nenhum mês (sem histórico)"}.`,
			"Mês atual: só o que ainda falta da média variável, proporcional aos dias que restam.",
			"Saldo inicial = contas não arquivadas, sem as de investimento.",
		],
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

export const reserveDefaults = {
	reserve_months: 6,
	reserve_horizon_months: 12,
	reserve_min_rate: 0.2,
};

export function reserveSettings(db: Db) {
	return {
		reserve_months: getSetting(db, "reserve_months", reserveDefaults.reserve_months),
		reserve_horizon_months: getSetting(db, "reserve_horizon_months", reserveDefaults.reserve_horizon_months),
		reserve_min_rate: getSetting(db, "reserve_min_rate", reserveDefaults.reserve_min_rate),
	};
}

/**
 * Reserva de emergência: meta = média de gastos mensais × meses de cobertura.
 * Aporte sugerido no mês: o que sobra, limitado ao que falta; nunca menos que
 * reserve_min_rate da sobra enquanto a meta não foi atingida.
 */
export function reservePlan(db: Db, month = currentMonth()) {
	const s = reserveSettings(db);
	const prev = historyMonths(db, month);
	let avgExpenses = 0;
	for (const m of prev) avgExpenses += sum(monthFlows(db, m, "all").filter((t) => !isIn(t))) / prev.length;
	const fixedTemplates = (
		db.prepare("SELECT type, amount, frequency FROM recurring WHERE active = 1").all() as {
			type: string;
			amount: number;
			frequency: string;
		}[]
	)
		.filter((x) => x.type === "expense")
		.reduce((s2, x) => s2 + (x.frequency === "yearly" ? x.amount / 12 : x.amount), 0);
	const basis = prev.length ? "historico" : "recorrencias";
	if (!prev.length) avgExpenses = fixedTemplates;

	const rows = monthFlows(db, month, "all");
	const recurring = pendingRecurring(db, month);
	const income =
		sum(rows.filter(isIn)) + recurring.filter((x) => x.type === "income").reduce((a, x) => a + x.amount, 0);
	const expenses =
		sum(rows.filter((t) => !isIn(t))) + recurring.filter((x) => x.type === "expense").reduce((a, x) => a + x.amount, 0);
	const surplus = income - expenses;

	const reserveAccounts = accountBalances(db).filter((a) => a.is_reserve);
	const reserveAssets = db.prepare("SELECT name, value FROM assets WHERE is_reserve = 1 AND kind <> 'debt'").all() as {
		name: string;
		value: number;
	}[];
	const current = reserveAccounts.reduce((a, x) => a + x.balance, 0) + reserveAssets.reduce((a, x) => a + x.value, 0);
	const target = avgExpenses * s.reserve_months;
	const gap = Math.max(0, target - current);

	let suggested = 0;
	if (surplus > 0 && gap > 0) {
		suggested = Math.min(surplus, gap, Math.max(gap / s.reserve_horizon_months, surplus * s.reserve_min_rate));
	}
	const monthsToTarget = gap === 0 ? 0 : suggested > 0 ? Math.ceil(gap / suggested) : null;
	const projection = [];
	let acc = current;
	for (let i = 1; i <= 12; i++) {
		acc = Math.min(target > current ? target : acc, acc + suggested);
		projection.push({ month: addMonths(month, i - 1), reserve: r(acc) });
	}
	return {
		month,
		settings: s,
		avg_monthly_expenses: r(avgExpenses),
		avg_basis: basis,
		avg_months: prev,
		target: r(target),
		current: r(current),
		gap: r(gap),
		coverage_months: avgExpenses ? Math.round((current / avgExpenses) * 10) / 10 : null,
		month_income: r(income),
		month_expenses: r(expenses),
		month_surplus: r(surplus),
		suggested_contribution: r(suggested),
		free_after_contribution: r(surplus - suggested),
		months_to_target: monthsToTarget,
		reserve_projection: projection,
		reserve_sources: [
			...reserveAccounts.map((a) => ({
				name: a.name,
				type: "conta",
				value: r(a.balance),
			})),
			...reserveAssets.map((a) => ({
				name: a.name,
				type: "patrimônio",
				value: r(a.value),
			})),
		],
		notes: [
			gap === 0 ? "Meta da reserva atingida: a sobra pode ir para investimentos de longo prazo." : null,
			surplus <= 0 ? "O mês não tem sobra (receitas ≤ despesas): nada a reservar." : null,
			!reserveAccounts.length && !reserveAssets.length
				? "Nenhuma conta ou patrimônio marcado como reserva (is_reserve)."
				: null,
		].filter(Boolean),
	};
}
