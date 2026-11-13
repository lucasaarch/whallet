import { randomUUID } from "node:crypto";
import { type Db, transaction } from "./db.ts";
import { addMonths, addMonthsToDate, dateInMonth, invoiceMonth, monthOf, today, toReais, UserError } from "./util.ts";

export type Scope = "pf" | "pj";
export type Ref = number | string;

export type AccountRow = {
	id: number;
	name: string;
	scope: Scope;
	kind: string;
	institution: string | null;
	initial_balance: number;
	is_reserve: number;
	reserve_excluded: number;
	archived: number;
};
export type CardRow = {
	id: number;
	name: string;
	scope: Scope;
	holder: string | null;
	closing_day: number;
	due_day: number;
	credit_limit: number | null;
	payment_account_id: number | null;
	collateral_account_id: number | null;
	archived: number;
};
export type CategoryRow = {
	id: number;
	name: string;
	kind: "income" | "expense";
	dre_group: string;
};
export type TxRow = {
	id: number;
	type: "income" | "expense" | "transfer_out" | "transfer_in" | "card_payment";
	date: string;
	description: string;
	amount: number;
	scope: Scope;
	account_id: number | null;
	card_id: number | null;
	category_id: number | null;
	nature: "fixed" | "variable";
	status: "paid" | "pending";
	invoice_month: string | null;
	installment_number: number | null;
	installment_total: number | null;
	group_id: string | null;
	recurring_id: number | null;
	counterparty: string | null;
	notes: string | null;
	source: string;
	/** Id do lançamento no banco (Open Finance) e o que o banco disse dele da última vez (JSON). */
	external_id: string | null;
	external_seen: string | null;
	account: string | null;
	card: string | null;
	category: string | null;
	dre_group: string | null;
};
export type RecurringRow = {
	id: number;
	type: "income" | "expense";
	description: string;
	amount: number;
	scope: Scope;
	account_id: number | null;
	card_id: number | null;
	category_id: number | null;
	nature: "fixed" | "variable";
	frequency: "monthly" | "yearly";
	day_of_month: number;
	month_of_year: number | null;
	start_month: string;
	end_month: string | null;
	counterparty: string | null;
	notes: string | null;
	active: number;
};

function byRef<T>(db: Db, table: string, ref: Ref, label: string): T {
	const row =
		typeof ref === "number"
			? db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(ref)
			: db.prepare(`SELECT * FROM ${table} WHERE name = ? COLLATE NOCASE`).get(ref.trim());
	if (!row) throw new UserError(`${label} não encontrado(a): ${ref}`);
	return row as T;
}

export const getAccount = (db: Db, ref: Ref) => byRef<AccountRow>(db, "accounts", ref, "Conta");
export const getCard = (db: Db, ref: Ref) => byRef<CardRow>(db, "cards", ref, "Cartão");

export function getCategory(db: Db, ref: Ref, kind: "income" | "expense"): CategoryRow {
	const row = (
		typeof ref === "number"
			? db.prepare("SELECT * FROM categories WHERE id = ?").get(ref)
			: db.prepare("SELECT * FROM categories WHERE name = ? COLLATE NOCASE AND kind = ?").get(ref.trim(), kind)
	) as CategoryRow | undefined;
	if (!row) {
		throw new UserError(
			`Categoria de ${kind === "income" ? "receita" : "despesa"} não encontrada: ${ref}. Use list_categories ou create_category.`,
		);
	}
	if (row.kind !== kind) throw new UserError(`A categoria ${row.name} é de ${row.kind}, não de ${kind}.`);
	return row;
}

const TX_SELECT = `
	SELECT t.*, a.name AS account, c.name AS card, g.name AS category, g.dre_group
	FROM transactions t
	LEFT JOIN accounts a ON a.id = t.account_id
	LEFT JOIN cards c ON c.id = t.card_id
	LEFT JOIN categories g ON g.id = t.category_id`;

export function queryTx(db: Db, where = "1 = 1", params: (string | number | null)[] = [], tail = ""): TxRow[] {
	return db.prepare(`${TX_SELECT} WHERE ${where} ${tail}`).all(...params) as TxRow[];
}

export function getTx(db: Db, id: number): TxRow {
	const [row] = queryTx(db, "t.id = ?", [id]);
	if (!row) throw new UserError(`Transação não encontrada: ${id}`);
	return row;
}

export function formatTx(t: TxRow) {
	return {
		id: t.id,
		type: t.type,
		date: t.date,
		description: t.description,
		amount: toReais(t.amount),
		scope: t.scope,
		account: t.account,
		card: t.card,
		invoice_month: t.invoice_month,
		category: t.category,
		nature: t.nature,
		status: t.status,
		installment: t.installment_total ? `${t.installment_number}/${t.installment_total}` : null,
		group_id: t.group_id,
		recurring_id: t.recurring_id,
		counterparty: t.counterparty,
		notes: t.notes,
		source: t.source,
	};
}

export type NewTx = {
	type: "income" | "expense";
	date: string;
	description: string;
	amount: number; // centavos
	account?: Ref;
	card?: Ref;
	category?: Ref;
	scope?: Scope;
	nature?: "fixed" | "variable";
	status?: "paid" | "pending";
	installments?: number;
	counterparty?: string;
	notes?: string;
	source?: string;
	recurring_id?: number;
};

const INSERT_TX = `INSERT INTO transactions
	(type, date, description, amount, scope, account_id, card_id, category_id, nature, status, invoice_month,
	 installment_number, installment_total, group_id, recurring_id, counterparty, notes, source)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Lança receita ou despesa em conta ou cartão; parcelado vira N linhas no mesmo group_id. */
export function createTransaction(db: Db, tx: NewTx): TxRow[] {
	if ((tx.account == null) === (tx.card == null)) {
		throw new UserError("Informe a conta (account) ou o cartão (card) — um dos dois.");
	}
	const account = tx.account != null ? getAccount(db, tx.account) : null;
	const card = tx.card != null ? getCard(db, tx.card) : null;
	const category = tx.category != null ? getCategory(db, tx.category, tx.type) : null;
	const n = tx.installments ?? 1;
	if (n > 1 && (!card || tx.type !== "expense")) {
		throw new UserError("Parcelamento só existe em despesa no cartão.");
	}
	const scope = tx.scope ?? (account ?? card)?.scope ?? "pf";
	const status = card ? "paid" : (tx.status ?? (tx.date <= today() ? "paid" : "pending"));
	const firstInvoice = card ? invoiceMonth(tx.date, card.closing_day, card.due_day) : null;
	const groupId = n > 1 ? randomUUID() : null;
	const base = Math.floor(tx.amount / n);
	const insert = db.prepare(INSERT_TX);
	return transaction(db, () => {
		const ids: number[] = [];
		for (let i = 0; i < n; i++) {
			const amount = i === 0 ? tx.amount - base * (n - 1) : base;
			const { lastInsertRowid } = insert.run(
				tx.type,
				addMonthsToDate(tx.date, i),
				tx.description,
				amount,
				scope,
				account?.id ?? null,
				card?.id ?? null,
				category?.id ?? null,
				tx.nature ?? "variable",
				status,
				firstInvoice ? addMonths(firstInvoice, i) : null,
				n > 1 ? i + 1 : null,
				n > 1 ? n : null,
				groupId,
				tx.recurring_id ?? null,
				tx.counterparty ?? null,
				tx.notes ?? null,
				tx.source ?? "manual",
			);
			ids.push(Number(lastInsertRowid));
		}
		return ids.map((id) => getTx(db, id));
	});
}

/** Transferência entre contas próprias. Com categoria (ex.: Pró-labore) entra no DRE de cada lado. */
export function createTransfer(
	db: Db,
	t: {
		from: Ref;
		to: Ref;
		amount: number;
		date: string;
		description: string;
		category?: string;
		notes?: string;
	},
): TxRow[] {
	const from = getAccount(db, t.from);
	const to = getAccount(db, t.to);
	if (from.id === to.id) throw new UserError("Origem e destino são a mesma conta.");
	let out: CategoryRow | null = null;
	let into: CategoryRow | null = null;
	if (t.category) {
		if (from.scope === to.scope) {
			throw new UserError(
				"Categoria em transferência só vale entre PJ e PF (ex.: pró-labore, distribuição de lucros).",
			);
		}
		out = getCategory(db, t.category, "expense");
		into = getCategory(db, t.category, "income");
	}
	const status = t.date <= today() ? "paid" : "pending";
	const groupId = randomUUID();
	const insert = db.prepare(INSERT_TX);
	return transaction(db, () => {
		const ids = [
			[from, "transfer_out", out],
			[to, "transfer_in", into],
		].map(([acc, type, cat]) => {
			const a = acc as AccountRow;
			const { lastInsertRowid } = insert.run(
				type as string,
				t.date,
				t.description,
				t.amount,
				a.scope,
				a.id,
				null,
				(cat as CategoryRow | null)?.id ?? null,
				"variable",
				status,
				null,
				null,
				null,
				groupId,
				null,
				null,
				t.notes ?? null,
				"manual",
			);
			return Number(lastInsertRowid);
		});
		return ids.map((id) => getTx(db, id));
	});
}

export function accountBalances(db: Db, includeArchived = false) {
	const rows = db
		.prepare(
			`SELECT a.*, a.initial_balance + COALESCE(SUM(CASE
				WHEN t.type IN ('income', 'transfer_in') THEN t.amount
				WHEN t.type IN ('expense', 'transfer_out', 'card_payment') THEN -t.amount END), 0) AS balance
			FROM accounts a
			LEFT JOIN transactions t ON t.account_id = a.id AND t.status = 'paid'
			${includeArchived ? "" : "WHERE a.archived = 0"}
			GROUP BY a.id ORDER BY a.scope, a.name`,
		)
		.all() as (AccountRow & { balance: number })[];
	return rows;
}

export type Invoice = {
	card_id: number;
	card: string;
	holder: string | null;
	month: string;
	closing_date: string;
	due_date: string;
	total: number;
	paid: number;
	remaining: number;
	status: "open" | "closed" | "paid";
};

/** Faturas por cartão e mês (mês = mês do vencimento). */
export function invoices(db: Db, filter: { card?: Ref; month?: string; from?: string; to?: string } = {}): Invoice[] {
	const cards =
		filter.card != null ? [getCard(db, filter.card)] : (db.prepare("SELECT * FROM cards").all() as CardRow[]);
	const out: Invoice[] = [];
	const now = today();
	for (const card of cards) {
		const rows = db
			.prepare(
				`SELECT invoice_month AS month,
					SUM(CASE WHEN type = 'expense' THEN amount WHEN type = 'income' THEN -amount ELSE 0 END) AS total,
					SUM(CASE WHEN type = 'card_payment' THEN amount ELSE 0 END) AS paid
				FROM transactions WHERE card_id = ? AND invoice_month IS NOT NULL
				GROUP BY invoice_month ORDER BY invoice_month`,
			)
			.all(card.id) as { month: string; total: number; paid: number }[];
		for (const r of rows) {
			if (filter.month && r.month !== filter.month) continue;
			if (filter.from && r.month < filter.from) continue;
			if (filter.to && r.month > filter.to) continue;
			const closingMonth = card.due_day > card.closing_day ? r.month : addMonths(r.month, -1);
			const closing_date = dateInMonth(closingMonth, card.closing_day);
			const remaining = Math.max(0, r.total - r.paid);
			out.push({
				card_id: card.id,
				card: card.name,
				holder: card.holder,
				month: r.month,
				closing_date,
				due_date: dateInMonth(r.month, card.due_day),
				total: r.total,
				paid: r.paid,
				remaining,
				status: remaining === 0 ? "paid" : now >= closing_date ? "closed" : "open",
			});
		}
	}
	return out.sort((a, b) => a.month.localeCompare(b.month) || a.card.localeCompare(b.card));
}

export function payInvoice(
	db: Db,
	p: {
		card: Ref;
		month: string;
		account?: Ref;
		amount?: number;
		date?: string;
	},
): TxRow {
	const card = getCard(db, p.card);
	const accountRef = p.account ?? card.payment_account_id;
	if (accountRef == null) throw new UserError("Informe a conta que paga a fatura (account).");
	const account = getAccount(db, accountRef);
	const [inv] = invoices(db, { card: card.id, month: p.month });
	if (!inv) throw new UserError(`Não há fatura de ${card.name} em ${p.month}.`);
	const amount = p.amount ?? inv.remaining;
	if (amount <= 0) throw new UserError("Essa fatura já está paga.");
	const date = p.date ?? today();
	const { lastInsertRowid } = db
		.prepare(
			`INSERT INTO transactions (type, date, description, amount, scope, account_id, card_id, status, invoice_month)
			VALUES ('card_payment', ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			date,
			`Fatura ${card.name} ${p.month}`,
			amount,
			account.scope,
			account.id,
			card.id,
			date <= today() ? "paid" : "pending",
			p.month,
		);
	return getTx(db, Number(lastInsertRowid));
}

/** Recorrências que valem para o mês e ainda não viraram transação. */
export function pendingRecurring(db: Db, month: string): RecurringRow[] {
	const rows = db
		.prepare(
			`SELECT r.* FROM recurring r
			WHERE r.active = 1 AND r.start_month <= ? AND (r.end_month IS NULL OR r.end_month >= ?)
			AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.recurring_id = r.id AND substr(t.date, 1, 7) = ?)`,
		)
		.all(month, month, month) as RecurringRow[];
	return rows.filter((r) => r.frequency === "monthly" || r.month_of_year === Number(month.slice(5, 7)));
}

/**
 * Lançamento do mês que já é esta recorrência, feito à mão (ou vindo do banco) antes dela existir: mesma conta ou
 * cartão, mesmo tipo, sem recorrência, e mesma descrição ou mesmo valor com a mesma categoria ou o mesmo favorecido.
 * O mais perto do dia da recorrência.
 */
function unlinkedTwin(db: Db, r: RecurringRow, month: string): number | null {
	const row = db
		.prepare(
			`SELECT id FROM transactions
			WHERE recurring_id IS NULL AND type = ? AND substr(date, 1, 7) = ?
			AND account_id IS ? AND card_id IS ?
			AND (lower(trim(description)) = lower(trim(?))
				OR (amount = ? AND (category_id = ? OR lower(trim(counterparty)) = lower(trim(?)))))
			ORDER BY abs(CAST(substr(date, 9, 2) AS INTEGER) - ?), amount <> ?, id LIMIT 1`,
		)
		.get(
			r.type,
			month,
			r.account_id,
			r.card_id,
			r.description,
			r.amount,
			r.category_id,
			r.counterparty,
			r.day_of_month,
			r.amount,
		) as { id: number } | undefined;
	return row?.id ?? null;
}

/**
 * Cria as transações das recorrências do mês (pendentes até a data). Idempotente. Se o mês já tem o lançamento
 * (feito antes da recorrência), ele passa a ser o da recorrência em vez de nascer outro igual.
 */
export function generateRecurring(db: Db, month: string): TxRow[] {
	const created: TxRow[] = [];
	for (const r of pendingRecurring(db, month)) {
		const twin = unlinkedTwin(db, r, month);
		if (twin) {
			db.prepare("UPDATE transactions SET recurring_id = ? WHERE id = ?").run(r.id, twin);
			continue;
		}
		created.push(
			...createTransaction(db, {
				type: r.type,
				date: dateInMonth(month, r.day_of_month),
				description: r.description,
				amount: r.amount,
				account: r.account_id ?? undefined,
				card: r.card_id ?? undefined,
				category: r.category_id ?? undefined,
				scope: r.scope,
				nature: r.nature,
				status: "pending",
				counterparty: r.counterparty ?? undefined,
				notes: r.notes ?? undefined,
				source: "recurring",
				recurring_id: r.id,
			}),
		);
	}
	return created;
}

export const currentMonth = () => monthOf(today());

export function getSetting<T>(db: Db, key: string, fallback: T): T {
	const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
	return row ? (JSON.parse(row.value) as T) : fallback;
}

export function setSetting(db: Db, key: string, value: unknown): void {
	db.prepare(
		"INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
	).run(key, JSON.stringify(value));
}
