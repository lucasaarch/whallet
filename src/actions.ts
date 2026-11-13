import { z } from "zod";
import { type Ai, type Content, requireAi } from "./ai.ts";
import { bankStatus, linkBankAccount, syncBank } from "./bank.ts";
import type { Db } from "./db.ts";
import {
	accountBalances,
	type CardRow,
	type CategoryRow,
	createTransaction,
	createTransfer,
	currentMonth,
	formatTx,
	generateRecurring,
	getAccount,
	getCard,
	getCategory,
	getSetting,
	getTx,
	invoices,
	payInvoice,
	queryTx,
	type RecurringRow,
	setSetting,
} from "./ledger.ts";
import type { Pluggy } from "./pluggy.ts";
import {
	cardLimit,
	cashflowProjection,
	dre,
	goalsStatus,
	monthLeftover,
	monthlySummary,
	netWorth,
	reserveDefaults,
	reservePlan,
	reserveSettings,
	upcomingBills,
} from "./reports.ts";
import { addMonths, invoiceMonth, isDate, isMonth, monthsBetween, toCents, today, toReais, UserError } from "./util.ts";

export type Ctx = { db: Db; ai: Ai | null; pluggy: Pluggy | null };

export type Action = {
	name: string;
	description: string;
	input: z.ZodObject<z.ZodRawShape>;
	readOnly: boolean;
	destructive: boolean;
	run: (ctx: Ctx, input: Record<string, unknown>) => unknown;
};

function action<S extends z.ZodRawShape>(
	name: string,
	description: string,
	shape: S,
	run: (ctx: Ctx, input: z.infer<z.ZodObject<S>>) => unknown,
	opts: { readOnly?: boolean; destructive?: boolean } = {},
): Action {
	return {
		name,
		description,
		input: z.object(shape) as unknown as z.ZodObject<z.ZodRawShape>,
		readOnly: opts.readOnly ?? false,
		destructive: opts.destructive ?? false,
		run: run as Action["run"],
	};
}

const ref = (what: string) => z.union([z.number().int().positive(), z.string().min(1)]).describe(`${what}: id ou nome`);
const money = (what = "Valor") => z.number().positive().describe(`${what} em reais (ex.: 129.90)`);
const date = (what = "Data") => z.string().refine(isDate, "use AAAA-MM-DD").describe(`${what} (AAAA-MM-DD)`);
const month = (what = "Mês") => z.string().refine(isMonth, "use AAAA-MM").describe(`${what} (AAAA-MM)`);
const scope = z.enum(["pf", "pj"]).describe("pf = pessoa física, pj = empresa");
const scopeFilter = z.enum(["pf", "pj", "all"]).default("all").describe("pf, pj ou all (consolidado)");
const nature = z.enum(["fixed", "variable"]).describe("fixed = custo fixo, variable = variável");
const accountKind = z.enum(["checking", "savings", "investment", "cash", "other"]);
const dreGroup = z
	.enum(["revenue", "deduction", "cost", "expense", "financial", "distribution", "other"])
	.describe(
		"Linha do DRE: revenue (receita), deduction (impostos sobre receita), cost (custo direto), expense (despesa), financial (juros/tarifas/rendimentos), distribution (pró-labore/lucros), other",
	);
const assetKind = z.enum(["investment", "real_estate", "vehicle", "equity", "receivable", "other", "debt"]);

function updateRow(db: Db, table: string, id: number, fields: Record<string, unknown>) {
	const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
	if (!entries.length) throw new UserError("Nada para alterar.");
	db.prepare(`UPDATE ${table} SET ${entries.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`).run(
		...entries.map(([, v]) => (typeof v === "boolean" ? Number(v) : (v as string | number | null))),
		id,
	);
}

const reserveExcluded = z
	.number()
	.min(0)
	.describe("Parte do saldo, em reais, que não conta como reserva (ex.: CDB que garante o limite do cartão)");
const creditLimit = z
	.number()
	.positive()
	.describe("Limite próprio em reais. Com collateral_account, o saldo desse investimento soma ao limite");
const collateralAccount = ref("Conta de investimento que garante o limite (ex.: CDB Mais Limite)");

/** undefined = não mexe, null = limpa, ref = id da conta. */
const accountId = (db: Db, v: number | string | null | undefined) =>
	v === undefined ? undefined : v === null ? null : getAccount(db, v).id;

const bool = (v: boolean | undefined) => (v === undefined ? undefined : Number(v));
const cents = (v: number | undefined | null) => (v == null ? v : toCents(v));

function formatAccount(a: ReturnType<typeof accountBalances>[number]) {
	return {
		id: a.id,
		name: a.name,
		scope: a.scope,
		kind: a.kind,
		institution: a.institution,
		balance: toReais(a.balance),
		initial_balance: toReais(a.initial_balance),
		is_reserve: Boolean(a.is_reserve),
		reserve_excluded: toReais(a.reserve_excluded),
		archived: Boolean(a.archived),
	};
}

function accountView(db: Db, id: number) {
	const a = accountBalances(db, true).find((x) => x.id === id);
	if (!a) throw new UserError(`Conta não encontrada: ${id}`);
	return formatAccount(a);
}

function formatCard(db: Db, c: CardRow) {
	const payment = c.payment_account_id ? getAccount(db, c.payment_account_id).name : null;
	const limit = cardLimit(db, c);
	const open = invoices(db, { card: c.id }).filter((i) => i.remaining > 0);
	return {
		id: c.id,
		name: c.name,
		scope: c.scope,
		holder: c.holder ?? "eu",
		closing_day: c.closing_day,
		due_day: c.due_day,
		credit_limit: c.credit_limit == null ? null : toReais(c.credit_limit),
		used_limit: toReais(open.reduce((s, i) => s + i.remaining, 0)),
		limit_check: limit,
		payment_account: payment,
		next_invoice: open[0]
			? {
					month: open[0].month,
					due_date: open[0].due_date,
					remaining: toReais(open[0].remaining),
				}
			: null,
		archived: Boolean(c.archived),
	};
}

function formatInvoice(db: Db, i: ReturnType<typeof invoices>[number], items: boolean) {
	return {
		card: i.card,
		holder: i.holder ?? "eu",
		month: i.month,
		closing_date: i.closing_date,
		due_date: i.due_date,
		status: i.status,
		total: toReais(i.total),
		paid: toReais(i.paid),
		remaining: toReais(i.remaining),
		...(items
			? {
					items: queryTx(
						db,
						"t.card_id = ? AND t.invoice_month = ?",
						[i.card_id, i.month],
						"ORDER BY t.date, t.id",
					).map(formatTx),
				}
			: {}),
	};
}

function formatRecurring(db: Db, r: RecurringRow) {
	return {
		id: r.id,
		type: r.type,
		description: r.description,
		amount: toReais(r.amount),
		scope: r.scope,
		account: r.account_id ? getAccount(db, r.account_id).name : null,
		card: r.card_id ? getCard(db, r.card_id).name : null,
		category: r.category_id
			? (db.prepare("SELECT name FROM categories WHERE id = ?").get(r.category_id) as { name: string }).name
			: null,
		nature: r.nature,
		frequency: r.frequency,
		day_of_month: r.day_of_month,
		month_of_year: r.month_of_year,
		start_month: r.start_month,
		end_month: r.end_month,
		counterparty: r.counterparty,
		active: Boolean(r.active),
	};
}

const settingsShape = {
	reserve_months: z.number().positive().max(36).optional().describe("Meses de gastos que a reserva cobre (padrão 6)"),
	reserve_horizon_months: z
		.number()
		.int()
		.positive()
		.max(120)
		.optional()
		.describe("Em quantos meses quer completar a reserva (padrão 12)"),
	reserve_min_rate: z
		.number()
		.min(0)
		.max(1)
		.optional()
		.describe("Fração mínima da sobra do mês que vai para a reserva até a meta (padrão 0.2)"),
	reserve_target_mode: z
		.enum(["expenses", "income", "fixed"])
		.optional()
		.describe(
			"Como calcular a meta da reserva: expenses = média de gastos × reserve_months (padrão), income = média de renda × reserve_months, fixed = reserve_target_amount",
		),
	reserve_target_amount: z
		.number()
		.positive()
		.nullable()
		.optional()
		.describe("Meta fixa da reserva em reais (ex.: 60000), usada com reserve_target_mode=fixed"),
	invest_share: z
		.number()
		.min(0)
		.max(1)
		.optional()
		.describe("Depois da meta da reserva, fração da sobra que vai para investimentos; o resto fica livre (padrão 0.5)"),
	notes_for_ai: z.string().max(4000).optional().describe("Contexto pessoal que a IA deve considerar nos conselhos"),
};

function snapshot(db: Db) {
	const m = currentMonth();
	return {
		today: today(),
		current_month: monthlySummary(db, m),
		previous_months: [1, 2, 3].map((i) => {
			const s = monthlySummary(db, addMonths(m, -i));
			return {
				month: s.month,
				income: s.income,
				expenses: s.expenses,
				result: s.result,
				top: s.expenses_by_category.slice(0, 6),
			};
		}),
		net_worth: netWorth(db),
		projection: cashflowProjection(db, 6).months,
		reserve: reservePlan(db, m),
		leftover: monthLeftover(db, m),
		goals: goalsStatus(db),
		upcoming: upcomingBills(db, 15),
		notes_for_ai: getSetting<string | null>(db, "notes_for_ai", null),
	};
}

const ADVISOR_SYSTEM = `Você é o consultor financeiro pessoal do dono deste sistema: um desenvolvedor que trabalha como PJ,
tira pró-labore e distribuição de lucros da empresa e tem gastos pessoais na PF. Responda sempre em português do Brasil,
direto, com números em reais (R$). Baseie-se só nos dados fornecidos; diga quando faltar informação. Não invente lançamentos.`;

function receiptSchema(categories: string[]) {
	return {
		type: "object",
		additionalProperties: false,
		required: [
			"type",
			"date",
			"amount",
			"description",
			"counterparty",
			"category",
			"payment_method",
			"card_last_digits",
			"installments",
			"items",
			"confidence",
			"notes",
		],
		properties: {
			type: { type: "string", enum: ["income", "expense"] },
			date: {
				type: ["string", "null"],
				format: "date",
				description: "Data da operação",
			},
			amount: { type: "number", description: "Valor total em reais" },
			description: {
				type: "string",
				description: "Descrição curta do que foi pago ou recebido",
			},
			counterparty: {
				type: ["string", "null"],
				description: "Estabelecimento, empresa ou pessoa",
			},
			category: {
				anyOf: [{ type: "string", enum: categories }, { type: "null" }],
			},
			payment_method: {
				type: "string",
				enum: ["pix", "debit", "credit", "cash", "boleto", "transfer", "other"],
			},
			card_last_digits: { type: ["string", "null"] },
			installments: {
				type: "integer",
				description: "Número de parcelas (1 se à vista)",
			},
			items: {
				type: "array",
				items: {
					type: "object",
					additionalProperties: false,
					required: ["description", "amount"],
					properties: {
						description: { type: "string" },
						amount: { type: "number" },
					},
				},
			},
			confidence: { type: "number", description: "0 a 1" },
			notes: { type: ["string", "null"] },
		},
	};
}

type Receipt = {
	type: "income" | "expense";
	date: string | null;
	amount: number;
	description: string;
	counterparty: string | null;
	category: string | null;
	payment_method: string;
	card_last_digits: string | null;
	installments: number;
	items: { description: string; amount: number }[];
	confidence: number;
	notes: string | null;
};

const txFields = {
	description: z.string().min(1).max(300).describe("Descrição"),
	category: ref("Categoria").optional().describe("Categoria (id ou nome). Veja list_categories."),
	scope: scope.optional().describe("pf ou pj. Padrão: o da conta/cartão"),
	nature: nature.optional().describe("fixed ou variable (padrão variable)"),
	counterparty: z.string().max(200).optional().describe("Estabelecimento, cliente ou pessoa"),
	notes: z.string().max(2000).optional(),
};

export const actions: Action[] = [
	// ---------- Visão geral ----------
	action(
		"get_overview",
		"Panorama rápido: saldos das contas, faturas abertas, resumo do mês atual, contas e faturas dos próximos 10 dias (com alertas de limite) e patrimônio. Bom primeiro passo.",
		{},
		({ db }) => {
			const m = currentMonth();
			const s = monthlySummary(db, m);
			const limit = addMonths(m, 1);
			return {
				today: today(),
				accounts: accountBalances(db).map(formatAccount),
				open_invoices: invoices(db, { to: limit })
					.filter((i) => i.remaining > 0)
					.map((i) => formatInvoice(db, i, false)),
				month: {
					month: m,
					income: s.income,
					expenses: s.expenses,
					result: s.result,
					top_expenses: s.expenses_by_category.slice(0, 5),
				},
				upcoming: upcomingBills(db, 10),
				net_worth: netWorth(db).net_worth,
			};
		},
		{ readOnly: true },
	),

	// ---------- Contas ----------
	action(
		"list_accounts",
		"Lista as contas (PF e PJ) com saldo atual.",
		{ include_archived: z.boolean().default(false) },
		({ db }, i) => accountBalances(db, i.include_archived).map(formatAccount),
		{ readOnly: true },
	),
	action(
		"create_account",
		"Cadastra uma conta bancária, carteira ou conta de investimento, PF ou PJ.",
		{
			name: z.string().min(1).max(100),
			scope,
			kind: accountKind.default("checking").describe("checking, savings, investment, cash, other"),
			institution: z.string().max(100).optional(),
			initial_balance: z.number().default(0).describe("Saldo atual/inicial em reais"),
			is_reserve: z.boolean().default(false).describe("Conta onde fica a reserva de emergência"),
			reserve_excluded: reserveExcluded.default(0),
		},
		({ db }, i) => {
			const { lastInsertRowid } = db
				.prepare(
					"INSERT INTO accounts (name, scope, kind, institution, initial_balance, is_reserve, reserve_excluded) VALUES (?, ?, ?, ?, ?, ?, ?)",
				)
				.run(
					i.name,
					i.scope,
					i.kind,
					i.institution ?? null,
					toCents(i.initial_balance),
					Number(i.is_reserve),
					toCents(i.reserve_excluded),
				);
			return accountView(db, Number(lastInsertRowid));
		},
	),
	action(
		"update_account",
		"Altera uma conta (nome, tipo, banco, saldo inicial, reserva, parte fora da reserva, arquivar).",
		{
			account: ref("Conta"),
			name: z.string().min(1).max(100).optional(),
			scope: scope.optional(),
			kind: accountKind.optional(),
			institution: z.string().max(100).nullable().optional(),
			initial_balance: z.number().optional(),
			is_reserve: z.boolean().optional(),
			reserve_excluded: reserveExcluded.optional(),
			archived: z.boolean().optional(),
		},
		({ db }, i) => {
			const a = getAccount(db, i.account);
			updateRow(db, "accounts", a.id, {
				name: i.name,
				scope: i.scope,
				kind: i.kind,
				institution: i.institution,
				initial_balance: cents(i.initial_balance),
				is_reserve: bool(i.is_reserve),
				reserve_excluded: cents(i.reserve_excluded),
				archived: bool(i.archived),
			});
			return accountView(db, a.id);
		},
	),

	// ---------- Cartões ----------
	action(
		"list_cards",
		"Lista os cartões (meus ou de outras pessoas) com fechamento, vencimento, limite usado e próxima fatura.",
		{ include_archived: z.boolean().default(false) },
		({ db }, i) =>
			(
				db
					.prepare(`SELECT * FROM cards ${i.include_archived ? "" : "WHERE archived = 0"} ORDER BY name`)
					.all() as CardRow[]
			).map((c) => formatCard(db, c)),
		{ readOnly: true },
	),
	action(
		"create_card",
		"Cadastra um cartão de crédito. holder vazio = cartão meu; preencha com o nome do dono quando for cartão de outra pessoa.",
		{
			name: z.string().min(1).max(100).describe("Apelido, ex.: Nubank PF"),
			scope,
			closing_day: z.number().int().min(1).max(31).describe("Dia do fechamento da fatura"),
			due_day: z.number().int().min(1).max(31).describe("Dia do vencimento"),
			holder: z.string().max(100).optional().describe("Dono do cartão, se não for meu"),
			credit_limit: creditLimit.optional(),
			payment_account: ref("Conta que paga a fatura").optional(),
			collateral_account: collateralAccount.optional(),
		},
		({ db }, i) => {
			const { lastInsertRowid } = db
				.prepare(
					"INSERT INTO cards (name, scope, closing_day, due_day, holder, credit_limit, payment_account_id, collateral_account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
				)
				.run(
					i.name,
					i.scope,
					i.closing_day,
					i.due_day,
					i.holder ?? null,
					cents(i.credit_limit) ?? null,
					accountId(db, i.payment_account) ?? null,
					accountId(db, i.collateral_account) ?? null,
				);
			return formatCard(db, getCard(db, Number(lastInsertRowid)));
		},
	),
	action(
		"update_card",
		"Altera um cartão (nome, dias de fechamento/vencimento, dono, limite, investimento que garante o limite, conta de pagamento, arquivar). Não recalcula faturas antigas.",
		{
			card: ref("Cartão"),
			name: z.string().min(1).max(100).optional(),
			scope: scope.optional(),
			closing_day: z.number().int().min(1).max(31).optional(),
			due_day: z.number().int().min(1).max(31).optional(),
			holder: z.string().max(100).nullable().optional(),
			credit_limit: creditLimit.nullable().optional(),
			payment_account: ref("Conta").nullable().optional(),
			collateral_account: collateralAccount.nullable().optional(),
			archived: z.boolean().optional(),
		},
		({ db }, i) => {
			const c = getCard(db, i.card);
			updateRow(db, "cards", c.id, {
				name: i.name,
				scope: i.scope,
				closing_day: i.closing_day,
				due_day: i.due_day,
				holder: i.holder,
				credit_limit: cents(i.credit_limit),
				payment_account_id: accountId(db, i.payment_account),
				collateral_account_id: accountId(db, i.collateral_account),
				archived: bool(i.archived),
			});
			return formatCard(db, getCard(db, c.id));
		},
	),
	action(
		"get_card_invoices",
		"Faturas de cartão: total, pago, restante, fechamento e vencimento. Filtre por cartão e/ou mês (mês do vencimento).",
		{
			card: ref("Cartão").optional(),
			month: month("Mês do vencimento").optional(),
			only_open: z.boolean().default(false).describe("Só faturas com saldo a pagar"),
			include_items: z.boolean().default(false).describe("Inclui as compras de cada fatura"),
		},
		({ db }, i) =>
			invoices(db, { card: i.card, month: i.month })
				.filter((x) => !i.only_open || x.remaining > 0)
				.map((x) => formatInvoice(db, x, i.include_items)),
		{ readOnly: true },
	),
	action(
		"pay_card_invoice",
		"Registra o pagamento de uma fatura cujas compras estão lançadas no cartão (sai da conta, não conta como despesa de novo). Sem amount, paga o restante. Se as compras não foram lançadas, lance o pagamento como despesa na conta com a categoria 'Fatura de cartão (sem detalhe)'.",
		{
			card: ref("Cartão"),
			month: month("Mês da fatura (vencimento)"),
			account: ref("Conta que paga").optional().describe("Padrão: conta de pagamento do cartão"),
			amount: money().optional(),
			date: date("Data do pagamento").optional(),
		},
		({ db }, i) => formatTx(payInvoice(db, { ...i, amount: cents(i.amount) ?? undefined })),
	),

	// ---------- Categorias ----------
	action(
		"list_categories",
		"Lista as categorias de receita e despesa com a linha do DRE de cada uma.",
		{ kind: z.enum(["income", "expense"]).optional() },
		({ db }, i) =>
			db
				.prepare(`SELECT * FROM categories ${i.kind ? "WHERE kind = ?" : ""} ORDER BY kind, name`)
				.all(...(i.kind ? [i.kind] : [])),
		{ readOnly: true },
	),
	action(
		"create_category",
		"Cria uma categoria de receita ou despesa.",
		{
			name: z.string().min(1).max(80),
			kind: z.enum(["income", "expense"]),
			dre_group: dreGroup,
		},
		({ db }, i) => {
			const { lastInsertRowid } = db
				.prepare("INSERT INTO categories (name, kind, dre_group) VALUES (?, ?, ?)")
				.run(i.name, i.kind, i.dre_group);
			return db.prepare("SELECT * FROM categories WHERE id = ?").get(Number(lastInsertRowid));
		},
	),
	action(
		"update_category",
		"Renomeia uma categoria ou muda sua linha do DRE.",
		{
			id: z.number().int().positive(),
			name: z.string().min(1).max(80).optional(),
			dre_group: dreGroup.optional(),
		},
		({ db }, i) => {
			updateRow(db, "categories", i.id, {
				name: i.name,
				dre_group: i.dre_group,
			});
			return db.prepare("SELECT * FROM categories WHERE id = ?").get(i.id);
		},
	),

	// ---------- Transações ----------
	action(
		"create_transaction",
		"Lança uma receita ou despesa numa conta ou num cartão. No cartão, a fatura é calculada pelo fechamento; com installments > 1 vira parcelas mensais. Data futura em conta fica pendente.",
		{
			type: z.enum(["income", "expense"]).describe("income = receita, expense = despesa"),
			amount: money("Valor total"),
			date: date().optional().describe("Padrão: hoje"),
			account: ref("Conta").optional(),
			card: ref("Cartão").optional(),
			installments: z.number().int().min(1).max(48).optional().describe("Parcelas (só cartão)"),
			status: z.enum(["paid", "pending"]).optional().describe("Só para conta; padrão pelo dia"),
			...txFields,
		},
		({ db }, i) =>
			createTransaction(db, {
				...i,
				date: i.date ?? today(),
				amount: toCents(i.amount),
			}).map(formatTx),
	),
	action(
		"create_transfer",
		"Transfere entre contas próprias (ex.: PJ → PF, aporte em investimento). Para pró-labore ou distribuição de lucros PJ → PF, passe category 'Pró-labore' ou 'Distribuição de lucros' para entrar no DRE.",
		{
			from: ref("Conta de origem"),
			to: ref("Conta de destino"),
			amount: money(),
			date: date().optional().describe("Padrão: hoje"),
			description: z.string().min(1).max(300).default("Transferência"),
			category: z.string().optional().describe("Nome da categoria (só PJ ↔ PF)"),
			notes: z.string().max(2000).optional(),
		},
		({ db }, i) =>
			createTransfer(db, {
				...i,
				date: i.date ?? today(),
				amount: toCents(i.amount),
			}).map(formatTx),
	),
	action(
		"list_transactions",
		"Busca lançamentos com filtros (período, mês, PF/PJ, conta, cartão, fatura, categoria, tipo, status, texto).",
		{
			from: date("De").optional(),
			to: date("Até").optional(),
			month: month().optional(),
			scope: scope.optional(),
			account: ref("Conta").optional(),
			card: ref("Cartão").optional(),
			invoice_month: month("Mês da fatura").optional(),
			category: z.string().optional().describe("Nome da categoria; 'none' = sem categoria"),
			type: z.enum(["income", "expense", "transfer_out", "transfer_in", "card_payment"]).optional(),
			status: z.enum(["paid", "pending"]).optional(),
			nature: nature.optional(),
			search: z.string().optional().describe("Texto na descrição, estabelecimento ou notas"),
			limit: z.number().int().min(1).max(500).default(100),
		},
		({ db }, i) => {
			const where: string[] = [];
			const params: (string | number)[] = [];
			const add = (sql: string, ...p: (string | number)[]) => {
				where.push(sql);
				params.push(...p);
			};
			if (i.from) add("t.date >= ?", i.from);
			if (i.to) add("t.date <= ?", i.to);
			if (i.month) add("substr(t.date, 1, 7) = ?", i.month);
			if (i.scope) add("t.scope = ?", i.scope);
			if (i.account != null) add("t.account_id = ?", getAccount(db, i.account).id);
			if (i.card != null) add("t.card_id = ?", getCard(db, i.card).id);
			if (i.invoice_month) add("t.invoice_month = ?", i.invoice_month);
			if (i.category === "none") add("t.category_id IS NULL");
			else if (i.category) add("g.name = ? COLLATE NOCASE", i.category);
			if (i.type) add("t.type = ?", i.type);
			if (i.status) add("t.status = ?", i.status);
			if (i.nature) add("t.nature = ?", i.nature);
			if (i.search) {
				const q = `%${i.search}%`;
				add("(t.description LIKE ? OR t.counterparty LIKE ? OR t.notes LIKE ?)", q, q, q);
			}
			const rows = queryTx(
				db,
				where.join(" AND ") || "1 = 1",
				params,
				`ORDER BY t.date DESC, t.id DESC LIMIT ${i.limit}`,
			);
			return { count: rows.length, transactions: rows.map(formatTx) };
		},
		{ readOnly: true },
	),
	action(
		"update_transaction",
		"Corrige um lançamento: valor, data, descrição, categoria, PF/PJ, natureza, status (marcar pendente como pago), estabelecimento, notas.",
		{
			id: z.number().int().positive(),
			amount: money().optional(),
			date: date().optional(),
			description: z.string().min(1).max(300).optional(),
			category: ref("Categoria").nullable().optional(),
			scope: scope.optional(),
			nature: nature.optional(),
			status: z.enum(["paid", "pending"]).optional(),
			counterparty: z.string().max(200).nullable().optional(),
			notes: z.string().max(2000).nullable().optional(),
		},
		({ db }, i) => {
			const t = getTx(db, i.id);
			if (t.type === "card_payment" && i.category !== undefined) {
				throw new UserError("Pagamento de fatura não tem categoria.");
			}
			const kind = t.type === "income" || t.type === "transfer_in" ? "income" : "expense";
			let invoice: string | undefined;
			if (i.date && t.card_id && !t.installment_total && t.type !== "card_payment") {
				const card = getCard(db, t.card_id);
				invoice = invoiceMonth(i.date, card.closing_day, card.due_day);
			}
			updateRow(db, "transactions", t.id, {
				amount: cents(i.amount),
				date: i.date,
				invoice_month: invoice,
				description: i.description,
				category_id:
					i.category === undefined ? undefined : i.category === null ? null : getCategory(db, i.category, kind).id,
				scope: i.scope,
				nature: i.nature,
				status: t.card_id && t.type !== "card_payment" ? undefined : i.status,
				counterparty: i.counterparty,
				notes: i.notes,
			});
			return formatTx(getTx(db, t.id));
		},
	),
	action(
		"delete_transaction",
		"Apaga um lançamento. Em transferências e parcelamentos, whole_group apaga todas as partes (padrão).",
		{ id: z.number().int().positive(), whole_group: z.boolean().default(true) },
		({ db }, i) => {
			const t = getTx(db, i.id);
			const res =
				t.group_id && i.whole_group
					? db.prepare("DELETE FROM transactions WHERE group_id = ?").run(t.group_id)
					: db.prepare("DELETE FROM transactions WHERE id = ?").run(t.id);
			return { deleted: Number(res.changes) };
		},
		{ destructive: true },
	),

	// ---------- Recorrências ----------
	action(
		"list_recurring",
		"Lista custos fixos e receitas recorrentes (aluguel, assinaturas, salário, pró-labore etc.).",
		{ include_inactive: z.boolean().default(false) },
		({ db }, i) =>
			(
				db
					.prepare(
						`SELECT * FROM recurring ${i.include_inactive ? "" : "WHERE active = 1"} ORDER BY type, day_of_month`,
					)
					.all() as RecurringRow[]
			).map((r) => formatRecurring(db, r)),
		{ readOnly: true },
	),
	action(
		"create_recurring",
		"Cadastra uma receita ou custo que se repete todo mês (ou todo ano), numa conta ou cartão. O lançamento do mês é criado como pendente; quando pagar/receber, use update_transaction status=paid (ajustando o valor se mudou) em vez de lançar outro.",
		{
			type: z.enum(["income", "expense"]),
			amount: money(),
			day_of_month: z.number().int().min(1).max(31).describe("Dia do mês em que vence/entra"),
			account: ref("Conta").optional(),
			card: ref("Cartão").optional(),
			frequency: z.enum(["monthly", "yearly"]).default("monthly"),
			month_of_year: z.number().int().min(1).max(12).optional().describe("Mês, se anual"),
			start_month: month("Começa em").optional().describe("Padrão: mês atual"),
			end_month: month("Termina em").optional(),
			...txFields,
			nature: nature.default("fixed"),
		},
		({ db }, i) => {
			if ((i.account == null) === (i.card == null)) throw new UserError("Informe account ou card — um dos dois.");
			if (i.frequency === "yearly" && !i.month_of_year)
				throw new UserError("Recorrência anual precisa de month_of_year.");
			const account = i.account != null ? getAccount(db, i.account) : null;
			const card = i.card != null ? getCard(db, i.card) : null;
			const category = i.category != null ? getCategory(db, i.category, i.type) : null;
			const { lastInsertRowid } = db
				.prepare(
					`INSERT INTO recurring (type, description, amount, scope, account_id, card_id, category_id, nature, frequency,
						day_of_month, month_of_year, start_month, end_month, counterparty, notes)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					i.type,
					i.description,
					toCents(i.amount),
					i.scope ?? account?.scope ?? card?.scope ?? "pf",
					account?.id ?? null,
					card?.id ?? null,
					category?.id ?? null,
					i.nature,
					i.frequency,
					i.day_of_month,
					i.month_of_year ?? null,
					i.start_month ?? currentMonth(),
					i.end_month ?? null,
					i.counterparty ?? null,
					i.notes ?? null,
				);
			const generated =
				(i.start_month ?? currentMonth()) <= currentMonth() ? generateRecurring(db, currentMonth()) : [];
			const r = db.prepare("SELECT * FROM recurring WHERE id = ?").get(Number(lastInsertRowid)) as RecurringRow;
			return {
				recurring: formatRecurring(db, r),
				generated_this_month: generated.map(formatTx),
			};
		},
	),
	action(
		"update_recurring",
		"Altera uma recorrência (valor, dia, descrição, categoria, fim, ativa). Vale para os próximos lançamentos.",
		{
			id: z.number().int().positive(),
			amount: money().optional(),
			day_of_month: z.number().int().min(1).max(31).optional(),
			description: z.string().min(1).max(300).optional(),
			category: ref("Categoria").nullable().optional(),
			nature: nature.optional(),
			end_month: month().nullable().optional(),
			counterparty: z.string().max(200).nullable().optional(),
			notes: z.string().max(2000).nullable().optional(),
			active: z.boolean().optional(),
		},
		({ db }, i) => {
			const r = db.prepare("SELECT * FROM recurring WHERE id = ?").get(i.id) as RecurringRow | undefined;
			if (!r) throw new UserError(`Recorrência não encontrada: ${i.id}`);
			updateRow(db, "recurring", r.id, {
				amount: cents(i.amount),
				day_of_month: i.day_of_month,
				description: i.description,
				category_id:
					i.category === undefined ? undefined : i.category === null ? null : getCategory(db, i.category, r.type).id,
				nature: i.nature,
				end_month: i.end_month,
				counterparty: i.counterparty,
				notes: i.notes,
				active: bool(i.active),
			});
			return formatRecurring(db, db.prepare("SELECT * FROM recurring WHERE id = ?").get(r.id) as RecurringRow);
		},
	),
	action(
		"delete_recurring",
		"Apaga uma recorrência. Os lançamentos já criados ficam; delete_pending=true também apaga os pendentes dela.",
		{
			id: z.number().int().positive(),
			delete_pending: z.boolean().default(false),
		},
		({ db }, i) => {
			const pending = i.delete_pending
				? Number(db.prepare("DELETE FROM transactions WHERE recurring_id = ? AND status = 'pending'").run(i.id).changes)
				: 0;
			const res = db.prepare("DELETE FROM recurring WHERE id = ?").run(i.id);
			if (!res.changes) throw new UserError(`Recorrência não encontrada: ${i.id}`);
			return { deleted: true, pending_deleted: pending };
		},
		{ destructive: true },
	),
	action(
		"generate_recurring",
		"Cria os lançamentos das recorrências de um mês (o mês atual já é gerado sozinho). Não duplica.",
		{ month: month().optional().describe("Padrão: mês atual") },
		({ db }, i) => generateRecurring(db, i.month ?? currentMonth()).map(formatTx),
	),

	// ---------- Patrimônio ----------
	action(
		"list_assets",
		"Lista patrimônio fora das contas: investimentos, imóveis, veículos, participação na empresa, valores a receber e dívidas.",
		{},
		({ db }) =>
			(db.prepare("SELECT * FROM assets ORDER BY kind, name").all() as Record<string, unknown>[]).map((a) => ({
				...a,
				value: toReais(a.value as number),
				is_reserve: Boolean(a.is_reserve),
				liquid: Boolean(a.liquid),
			})),
		{ readOnly: true },
	),
	action(
		"upsert_asset",
		"Cadastra um bem/investimento/dívida ou atualiza o valor dele (guarda o histórico). kind=debt é dívida e subtrai do patrimônio.",
		{
			name: z.string().min(1).max(100),
			value: z.number().min(0).describe("Valor atual em reais"),
			kind: assetKind.optional().describe("investment, real_estate, vehicle, equity, receivable, other, debt"),
			scope: scope.optional(),
			is_reserve: z.boolean().optional().describe("Conta como reserva de emergência"),
			liquid: z.boolean().optional().describe("Tem liquidez (dá para sacar rápido)"),
			date: date("Data da avaliação").optional(),
			notes: z.string().max(2000).nullable().optional(),
		},
		({ db }, i) => {
			const when = i.date ?? today();
			const existing = db.prepare("SELECT id FROM assets WHERE name = ? COLLATE NOCASE").get(i.name) as
				| { id: number }
				| undefined;
			let id: number;
			if (existing) {
				id = existing.id;
				updateRow(db, "assets", id, {
					value: toCents(i.value),
					kind: i.kind,
					scope: i.scope,
					is_reserve: bool(i.is_reserve),
					liquid: bool(i.liquid),
					notes: i.notes,
					updated_at: when,
				});
			} else {
				if (!i.kind || !i.scope) throw new UserError("Para cadastrar, informe kind e scope.");
				id = Number(
					db
						.prepare(
							"INSERT INTO assets (name, kind, scope, value, is_reserve, liquid, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
						)
						.run(
							i.name,
							i.kind,
							i.scope,
							toCents(i.value),
							Number(i.is_reserve ?? false),
							Number(i.liquid ?? i.kind === "investment"),
							i.notes ?? null,
							when,
						).lastInsertRowid,
				);
			}
			db.prepare("INSERT INTO asset_valuations (asset_id, date, value) VALUES (?, ?, ?)").run(
				id,
				when,
				toCents(i.value),
			);
			const a = db.prepare("SELECT * FROM assets WHERE id = ?").get(id) as Record<string, number>;
			return {
				...a,
				value: toReais(a.value),
				is_reserve: Boolean(a.is_reserve),
				liquid: Boolean(a.liquid),
			};
		},
	),
	action(
		"get_asset_history",
		"Histórico de valores de um bem ou investimento.",
		{ name: z.string().min(1) },
		({ db }, i) => {
			const a = db.prepare("SELECT id FROM assets WHERE name = ? COLLATE NOCASE").get(i.name) as
				| { id: number }
				| undefined;
			if (!a) throw new UserError(`Bem não encontrado: ${i.name}`);
			return (
				db.prepare("SELECT date, value FROM asset_valuations WHERE asset_id = ? ORDER BY date, id").all(a.id) as {
					date: string;
					value: number;
				}[]
			).map((v) => ({ date: v.date, value: toReais(v.value) }));
		},
		{ readOnly: true },
	),
	action(
		"delete_asset",
		"Apaga um bem e seu histórico.",
		{ name: z.string().min(1) },
		({ db }, i) => {
			const res = db.prepare("DELETE FROM assets WHERE name = ? COLLATE NOCASE").run(i.name);
			if (!res.changes) throw new UserError(`Bem não encontrado: ${i.name}`);
			return { deleted: true };
		},
		{ destructive: true },
	),

	// ---------- Relatórios ----------
	action(
		"monthly_summary",
		"Resumo de um mês: receitas, despesas, resultado, taxa de poupança, gastos por categoria (com comparação à média dos 3 meses anteriores), fixo × variável, PF × PJ, por cartão/conta, maiores estabelecimentos e pendências.",
		{
			month: month().optional().describe("Padrão: mês atual"),
			scope: scopeFilter,
		},
		({ db }, i) => monthlySummary(db, i.month ?? currentMonth(), i.scope),
		{ readOnly: true },
	),
	action(
		"spending_trends",
		"Evolução mês a mês de receitas, despesas e de cada categoria de gasto — mostra onde está gastando mais ou menos.",
		{ months: z.number().int().min(2).max(24).default(6), scope: scopeFilter },
		({ db }, i) => {
			const to = currentMonth();
			const list = monthsBetween(addMonths(to, -(i.months - 1)), to).map((m) => monthlySummary(db, m, i.scope));
			const categories = new Map<string, number[]>();
			list.forEach((s, idx) => {
				for (const c of s.expenses_by_category) {
					const values = categories.get(c.category) ?? Array<number>(list.length).fill(0);
					values[idx] = c.total;
					categories.set(c.category, values);
				}
			});
			return {
				months: list.map((s) => ({
					month: s.month,
					income: s.income,
					expenses: s.expenses,
					result: s.result,
				})),
				by_category: [...categories]
					.map(([category, values]) => ({
						category,
						values,
						average: Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100,
					}))
					.sort((a, b) => b.average - a.average),
			};
		},
		{ readOnly: true },
	),
	action(
		"dre",
		"DRE (demonstração de resultado) por mês e total do período, para PF, PJ ou consolidado: receita bruta, impostos, custos, despesas fixas/variáveis, resultado financeiro, resultado líquido, distribuições (pró-labore/lucros).",
		{
			from_month: month("De").optional().describe("Padrão: 5 meses atrás"),
			to_month: month("Até").optional().describe("Padrão: mês atual"),
			scope: scopeFilter,
		},
		({ db }, i) => {
			const to = i.to_month ?? currentMonth();
			return dre(db, i.from_month ?? addMonths(to, -5), to, i.scope);
		},
		{ readOnly: true },
	),
	action(
		"cashflow_projection",
		"Projeção de caixa: quanto vai entrar, sair e sobrar em conta nos próximos meses (recorrências, pendentes, faturas e média dos variáveis).",
		{ months: z.number().int().min(1).max(36).default(6), scope: scopeFilter },
		({ db }, i) => cashflowProjection(db, i.months, i.scope),
		{ readOnly: true },
	),
	action(
		"net_worth",
		"Patrimônio líquido: contas + bens/investimentos − dívidas − faturas em aberto, com liquidez.",
		{ scope: scopeFilter },
		({ db }, i) => netWorth(db, i.scope),
		{ readOnly: true },
	),
	action(
		"reserve_plan",
		"Calcula a reserva de emergência e quanto guardar no mês (pelo faturamento e despesas do mês, média de gastos, meta e reserva atual), com projeção. Com use_ai, o Grok revisa o valor e explica.",
		{
			month: month().optional().describe("Padrão: mês atual"),
			use_ai: z.boolean().default(true).describe("Pedir a recomendação do Grok (precisa de XAI_API_KEY)"),
		},
		async ({ db, ai }, i) => {
			const plan = reservePlan(db, i.month ?? currentMonth());
			if (!i.use_ai || !ai) return { ...plan, ai: ai ? null : "IA não configurada (XAI_API_KEY)" };
			try {
				const summary = monthlySummary(db, plan.month);
				const advice = await ai.json<{
					recommended_contribution: number;
					reasoning: string;
					adjustments: string[];
					warnings: string[];
				}>({
					system: `${ADVISOR_SYSTEM}\nRevise o cálculo de reserva de emergência e recomende quanto guardar neste mês.`,
					user: JSON.stringify({
						plan,
						month_summary: summary,
						notes: getSetting<string | null>(db, "notes_for_ai", null),
					}),
					name: "reserve_advice",
					schema: {
						type: "object",
						additionalProperties: false,
						required: ["recommended_contribution", "reasoning", "adjustments", "warnings"],
						properties: {
							recommended_contribution: {
								type: "number",
								description: "Valor em reais para a reserva neste mês",
							},
							reasoning: { type: "string" },
							adjustments: { type: "array", items: { type: "string" } },
							warnings: { type: "array", items: { type: "string" } },
						},
					},
				});
				return { ...plan, ai: { model: ai.model, ...advice } };
			} catch (error) {
				return { ...plan, ai_error: (error as Error).message };
			}
		},
		{ readOnly: true },
	),

	action(
		"upcoming_bills",
		"Lembretes: contas pendentes a pagar e a receber (inclui atrasadas), recorrências ainda não lançadas, faturas que vencem nos próximos dias e alertas de limite de cartão.",
		{ days: z.number().int().min(1).max(90).default(15).describe("Quantos dias à frente olhar") },
		({ db }, i) => upcomingBills(db, i.days),
		{ readOnly: true },
	),
	action(
		"month_leftover",
		"Visão PF + PJ do que sobra no mês: resultado da PJ que pode virar distribuição de lucros (limitado ao caixa da PJ) e quanto sobra na PF. Pró-labore não é calculado: vem da contabilidade.",
		{ month: month().optional().describe("Padrão: mês atual") },
		({ db }, i) => monthLeftover(db, i.month ?? currentMonth()),
		{ readOnly: true },
	),

	// ---------- Metas ----------
	action(
		"list_goals",
		"Metas e a folga do caixa (saving_capacity): quanto dá para guardar por mês sem o caixa PF + PJ ficar negativo depois de contas, recorrências e faturas. Prazo fixed: quanto guardar por mês até o prazo. auto: valor por mês e prazo estimado pela folga, por prioridade. none: só progresso e quanto falta.",
		{},
		({ db }) => goalsStatus(db),
		{ readOnly: true },
	),
	action(
		"upsert_goal",
		"Cria ou altera uma meta (pelo nome). O progresso vem da reserva (source=reserve), do saldo de uma conta (source=account) ou do valor informado em saved (source=manual). Prazo: fixed (deadline ou months), auto (o sistema estima pela folga do caixa) ou none.",
		{
			name: z.string().min(1).max(100),
			target: money("Meta").optional().describe("Valor da meta em reais (obrigatório ao criar)"),
			deadline_mode: z
				.enum(["fixed", "auto", "none"])
				.optional()
				.describe(
					"fixed = prazo informado (padrão com deadline/months), auto = o sistema calcula valor e prazo pela folga do caixa, none = sem prazo (padrão sem deadline)",
				),
			priority: z
				.number()
				.int()
				.min(1)
				.max(100)
				.optional()
				.describe("Ordem em que as metas auto recebem a folga (1 primeiro; empate: reserva primeiro)"),
			deadline: month("Prazo")
				.nullable()
				.optional()
				.describe("Mês do prazo (AAAA-MM), com prazo fixo; null tira o prazo"),
			months: z
				.number()
				.int()
				.min(1)
				.max(600)
				.optional()
				.describe("Alternativa ao deadline: prazo em meses, contando o atual"),
			source: z.enum(["reserve", "account", "manual"]).optional().describe("De onde vem o progresso (padrão manual)"),
			account: ref("Conta").optional().describe("Conta, com source=account"),
			saved: z.number().min(0).optional().describe("Já guardado em reais, com source=manual"),
			notes: z.string().max(2000).nullable().optional(),
		},
		({ db }, i) => {
			const existing = db.prepare("SELECT * FROM goals WHERE name = ? COLLATE NOCASE").get(i.name) as
				| { id: number; source: string; account_id: number | null; deadline: string | null; deadline_mode: string }
				| undefined;
			const given = i.months ? addMonths(currentMonth(), i.months - 1) : i.deadline;
			const mode =
				i.deadline_mode ?? (given ? "fixed" : i.deadline === null ? "none" : (existing?.deadline_mode ?? "none"));
			const deadline = mode === "fixed" ? (given ?? existing?.deadline ?? null) : null;
			if (mode === "fixed" && !deadline) throw new UserError("Com prazo fixo, informe deadline (AAAA-MM) ou months.");
			const source = i.source ?? existing?.source ?? "manual";
			const accountRef = i.account != null ? getAccount(db, i.account).id : (existing?.account_id ?? null);
			const account_id = source === "account" ? accountRef : null;
			if (source === "account" && account_id == null) throw new UserError("Com source=account, informe account.");
			if (existing) {
				updateRow(db, "goals", existing.id, {
					target: cents(i.target),
					deadline,
					deadline_mode: mode,
					priority: i.priority,
					source,
					account_id,
					saved: cents(i.saved),
					notes: i.notes,
				});
			} else {
				if (i.target == null) throw new UserError("Para criar a meta, informe target.");
				db.prepare(
					"INSERT INTO goals (name, target, deadline, deadline_mode, priority, source, account_id, saved, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
				).run(
					i.name,
					toCents(i.target),
					deadline,
					mode,
					i.priority ?? 1,
					source,
					account_id,
					toCents(i.saved ?? 0),
					i.notes ?? null,
				);
			}
			return goalsStatus(db).goals.find((g) => g.name.toLowerCase() === i.name.toLowerCase());
		},
	),
	action(
		"delete_goal",
		"Apaga uma meta.",
		{ name: z.string().min(1) },
		({ db }, i) => {
			const res = db.prepare("DELETE FROM goals WHERE name = ? COLLATE NOCASE").run(i.name);
			if (!res.changes) throw new UserError(`Meta não encontrada: ${i.name}`);
			return { deleted: true };
		},
		{ destructive: true },
	),

	// ---------- IA ----------
	action(
		"read_receipt",
		"Lê um comprovante, nota ou print (imagem JPG/PNG em base64 ou URL, ou texto) com o Grok e extrai data, valor, estabelecimento, categoria e forma de pagamento. Com save=true e account ou card, já lança a transação.",
		{
			image_base64: z.string().optional().describe("Imagem em base64 (sem o prefixo data:)"),
			mime_type: z.enum(["image/jpeg", "image/png"]).default("image/jpeg"),
			image_url: z.string().url().optional(),
			text: z.string().max(20000).optional().describe("Texto do comprovante, se não for imagem"),
			hint: z.string().max(1000).optional().describe("Contexto do dono, ex.: 'isso é da PJ', 'almoço do trabalho'"),
			save: z.boolean().default(false),
			account: ref("Conta").optional(),
			card: ref("Cartão").optional(),
			scope: scope.optional(),
			category: ref("Categoria").optional().describe("Força a categoria em vez da sugerida"),
			nature: nature.optional(),
		},
		async ({ db, ai }, i) => {
			const grok = requireAi(ai);
			if (!i.image_base64 && !i.image_url && !i.text) {
				throw new UserError("Envie image_base64, image_url ou text.");
			}
			const categories = db.prepare("SELECT name, kind FROM categories ORDER BY kind, name").all() as Pick<
				CategoryRow,
				"name" | "kind"
			>[];
			const parts: Exclude<Content, string> = [
				{
					type: "text",
					text: `Hoje é ${today()}. Extraia os dados deste comprovante.${i.hint ? ` Contexto do dono: ${i.hint}` : ""}\nCategorias de despesa: ${categories
						.filter((c) => c.kind === "expense")
						.map((c) => c.name)
						.join(", ")}.\nCategorias de receita: ${categories
						.filter((c) => c.kind === "income")
						.map((c) => c.name)
						.join(", ")}.${i.text ? `\n\nComprovante:\n${i.text}` : ""}`,
				},
			];
			if (i.image_base64) {
				parts.push({
					type: "image_url",
					image_url: { url: `data:${i.mime_type};base64,${i.image_base64}` },
				});
			}
			if (i.image_url) parts.push({ type: "image_url", image_url: { url: i.image_url } });
			const extracted = await grok.json<Receipt>({
				system:
					"Você extrai dados de comprovantes brasileiros (Pix, nota fiscal, cupom, fatura, boleto, recibo). Valores em reais. Se não souber um campo, use null. Escolha a categoria só da lista dada.",
				user: parts,
				name: "receipt",
				schema: receiptSchema([...new Set(categories.map((c) => c.name))]),
			});
			if (!i.save) return { extracted, saved: null };
			if (i.account == null && i.card == null) {
				return {
					extracted,
					saved: null,
					missing: "Informe account ou card para lançar.",
				};
			}
			const known = (name: string | null) =>
				name && categories.some((c) => c.name === name && c.kind === extracted.type) ? name : undefined;
			const saved = createTransaction(db, {
				type: extracted.type,
				date: extracted.date && isDate(extracted.date) ? extracted.date : today(),
				description: extracted.description,
				amount: toCents(extracted.amount),
				account: i.account,
				card: i.card,
				scope: i.scope,
				category: i.category ?? known(extracted.category),
				nature: i.nature,
				installments: i.card != null && extracted.installments > 1 ? extracted.installments : undefined,
				counterparty: extracted.counterparty ?? undefined,
				notes: extracted.notes ?? undefined,
				source: "receipt",
			});
			return { extracted, saved: saved.map(formatTx) };
		},
	),
	action(
		"ask_advisor",
		"Pergunta livre ao Grok sobre as finanças (ex.: 'onde posso cortar?', 'dá para comprar X em 10x?'), com o panorama atual, os 3 últimos meses, a projeção e a reserva como contexto.",
		{ question: z.string().min(3).max(4000) },
		async ({ db, ai }, i) => {
			const grok = requireAi(ai);
			const answer = await grok.text({
				system: ADVISOR_SYSTEM,
				user: `Dados financeiros (JSON):\n${JSON.stringify(snapshot(db))}\n\nPergunta: ${i.question}`,
			});
			return { model: grok.model, answer };
		},
		{ readOnly: true },
	),

	// ---------- Banco (Open Finance, via Pluggy) ----------
	action(
		"bank_status",
		"Situação da ligação com o banco (Open Finance, via Pluggy): se está configurada, as conexões (items), as contas e cartões que o banco expõe, a qual conta/cartão do Whallet cada um está vinculado (ou a sugestão de vínculo), o último sync e a diferença entre o saldo do banco e o do Whallet.",
		{},
		({ db, pluggy }) => bankStatus(db, pluggy),
		{ readOnly: true },
	),
	action(
		"link_bank_account",
		"Vincula uma conta do banco (id em bank_status) a uma conta do Whallet (account) ou, se for cartão de crédito, a um cartão (card). O Whallet já está conciliado: ao vincular, tudo que o banco já tem vira linha de base (não é importado, nunca) e só entra o que aparecer no banco depois. sync_from é opcional: só informe se o dono quiser trazer também o que o banco já tem a partir dessa data (a linha de base fica com o que é anterior). account: null desvincula (o que já foi importado fica).",
		{
			pluggy_account: z.string().min(1).describe("Id da conta no Pluggy (bank_status)"),
			account: ref("Conta do Whallet").nullable().optional(),
			card: ref("Cartão do Whallet").nullable().optional(),
			sync_from: date("Importar também o que o banco já tem a partir desta data")
				.optional()
				.describe("Padrão: hoje, sem importar nada do que o banco já tem. Informar de novo refaz a linha de base"),
		},
		({ db, pluggy }, i) => linkBankAccount(db, pluggy, i),
	),
	action(
		"sync_bank",
		"Traz para as contas vinculadas os lançamentos que apareceram no banco depois do vínculo (o que já estava lá é a linha de base e não entra; baseline diz quantos são). Por padrão (dry_run=true) só mostra o que faria: create (novos), link (casou com lançamento manual ou recorrência), update, transfers (entre contas próprias), card_payments (pagamento de fatura), needs_review (o dono decide: mais de um lançamento manual pode ser o do banco, aplicação/resgate, retirada PJ → PF sem categoria, fatura sem cartão), skipped, vanished (importados que sumiram do banco; nada é apagado) e o saldo do banco × Whallet. Mostre a prévia ao dono e só então rode com dry_run=false. Rodar de novo não duplica.",
		{
			dry_run: z.boolean().default(true).describe("true (padrão) só simula; false grava"),
			from: date("De").optional().describe("Só restringe: o que está na linha de base não entra"),
			to: date("Até").optional(),
			pluggy_account: z.string().min(1).optional().describe("Só esta conta do banco; padrão: todas as vinculadas"),
		},
		({ db, pluggy }, i) => syncBank(db, pluggy, i),
	),

	// ---------- Configurações ----------
	action(
		"get_settings",
		"Configurações da reserva e o contexto pessoal usado pela IA.",
		{},
		({ db }) => ({
			...reserveSettings(db),
			notes_for_ai: getSetting<string | null>(db, "notes_for_ai", null),
			defaults: reserveDefaults,
		}),
		{ readOnly: true },
	),
	action(
		"update_settings",
		"Altera configurações da reserva e o contexto pessoal da IA.",
		settingsShape,
		({ db }, i) => {
			for (const [k, v] of Object.entries(i)) if (v !== undefined) setSetting(db, k, v);
			return reserveSettings(db);
		},
	),
];
