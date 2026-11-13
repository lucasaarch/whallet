import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

// Cada item roda uma vez, em ordem; PRAGMA user_version guarda até onde foi.
const migrations: string[] = [
	`
	CREATE TABLE accounts (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		scope TEXT NOT NULL CHECK (scope IN ('pf', 'pj')),
		kind TEXT NOT NULL CHECK (kind IN ('checking', 'savings', 'investment', 'cash', 'other')),
		institution TEXT,
		initial_balance INTEGER NOT NULL DEFAULT 0,
		is_reserve INTEGER NOT NULL DEFAULT 0,
		archived INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (datetime('now'))
	);

	CREATE TABLE cards (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		scope TEXT NOT NULL CHECK (scope IN ('pf', 'pj')),
		holder TEXT,
		closing_day INTEGER NOT NULL CHECK (closing_day BETWEEN 1 AND 31),
		due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
		credit_limit INTEGER,
		payment_account_id INTEGER REFERENCES accounts (id),
		archived INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (datetime('now'))
	);

	CREATE TABLE categories (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL COLLATE NOCASE,
		kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
		dre_group TEXT NOT NULL CHECK (dre_group IN ('revenue', 'deduction', 'cost', 'expense', 'financial', 'distribution', 'other')),
		UNIQUE (name, kind)
	);

	CREATE TABLE recurring (
		id INTEGER PRIMARY KEY,
		type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
		description TEXT NOT NULL,
		amount INTEGER NOT NULL CHECK (amount > 0),
		scope TEXT NOT NULL CHECK (scope IN ('pf', 'pj')),
		account_id INTEGER REFERENCES accounts (id),
		card_id INTEGER REFERENCES cards (id),
		category_id INTEGER REFERENCES categories (id),
		nature TEXT NOT NULL DEFAULT 'fixed' CHECK (nature IN ('fixed', 'variable')),
		frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'yearly')),
		day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
		month_of_year INTEGER CHECK (month_of_year BETWEEN 1 AND 12),
		start_month TEXT NOT NULL,
		end_month TEXT,
		counterparty TEXT,
		notes TEXT,
		active INTEGER NOT NULL DEFAULT 1,
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		CHECK ((account_id IS NULL) <> (card_id IS NULL))
	);

	CREATE TABLE transactions (
		id INTEGER PRIMARY KEY,
		type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer_out', 'transfer_in', 'card_payment')),
		date TEXT NOT NULL,
		description TEXT NOT NULL,
		amount INTEGER NOT NULL CHECK (amount > 0),
		scope TEXT NOT NULL CHECK (scope IN ('pf', 'pj')),
		account_id INTEGER REFERENCES accounts (id),
		card_id INTEGER REFERENCES cards (id),
		category_id INTEGER REFERENCES categories (id),
		nature TEXT NOT NULL DEFAULT 'variable' CHECK (nature IN ('fixed', 'variable')),
		status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'pending')),
		invoice_month TEXT,
		installment_number INTEGER,
		installment_total INTEGER,
		group_id TEXT,
		recurring_id INTEGER REFERENCES recurring (id) ON DELETE SET NULL,
		counterparty TEXT,
		notes TEXT,
		source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'receipt', 'recurring', 'ai')),
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		CHECK (account_id IS NOT NULL OR card_id IS NOT NULL)
	);
	CREATE INDEX transactions_date ON transactions (date);
	CREATE INDEX transactions_invoice ON transactions (card_id, invoice_month);
	CREATE INDEX transactions_group ON transactions (group_id);
	CREATE UNIQUE INDEX transactions_recurring_month ON transactions (recurring_id, substr(date, 1, 7)) WHERE recurring_id IS NOT NULL;

	CREATE TABLE assets (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		kind TEXT NOT NULL CHECK (kind IN ('investment', 'real_estate', 'vehicle', 'equity', 'receivable', 'other', 'debt')),
		scope TEXT NOT NULL CHECK (scope IN ('pf', 'pj')),
		value INTEGER NOT NULL,
		is_reserve INTEGER NOT NULL DEFAULT 0,
		liquid INTEGER NOT NULL DEFAULT 0,
		notes TEXT,
		updated_at TEXT NOT NULL
	);

	CREATE TABLE asset_valuations (
		id INTEGER PRIMARY KEY,
		asset_id INTEGER NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
		date TEXT NOT NULL,
		value INTEGER NOT NULL
	);

	CREATE TABLE settings (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);
	`,
	`
	-- Parte do saldo que não conta como reserva (ex.: CDB que garante o limite do cartão).
	ALTER TABLE accounts ADD COLUMN reserve_excluded INTEGER NOT NULL DEFAULT 0;
	-- Investimento que garante limite do cartão (ex.: CDB Mais Limite): o saldo soma ao limite.
	ALTER TABLE cards ADD COLUMN collateral_account_id INTEGER REFERENCES accounts (id);

	CREATE TABLE goals (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		target INTEGER NOT NULL CHECK (target > 0),
		deadline TEXT,
		source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('reserve', 'account', 'manual')),
		account_id INTEGER REFERENCES accounts (id),
		saved INTEGER NOT NULL DEFAULT 0,
		notes TEXT,
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		CHECK ((source = 'account') = (account_id IS NOT NULL))
	);

	INSERT OR IGNORE INTO categories (name, kind, dre_group) VALUES ('Fatura de cartão (sem detalhe)', 'expense', 'expense');
	`,
	`
	-- Prazo da meta: fixed = prazo informado, auto = o sistema estima pela folga do caixa, none = sem prazo.
	ALTER TABLE goals ADD COLUMN deadline_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (deadline_mode IN ('fixed', 'auto', 'none'));
	-- Ordem em que as metas automáticas recebem a folga (menor primeiro).
	ALTER TABLE goals ADD COLUMN priority INTEGER NOT NULL DEFAULT 1;
	UPDATE goals SET deadline_mode = 'none' WHERE deadline IS NULL;
	`,
];

const defaultCategories: [string, "income" | "expense", string][] = [
	["Faturamento PJ", "income", "revenue"],
	["Salário", "income", "revenue"],
	["Freelance", "income", "revenue"],
	["Pró-labore", "income", "distribution"],
	["Distribuição de lucros", "income", "distribution"],
	["Rendimentos", "income", "financial"],
	["Reembolso", "income", "other"],
	["Outras receitas", "income", "other"],
	["Impostos", "expense", "deduction"],
	["Contabilidade", "expense", "expense"],
	["Ferramentas e software", "expense", "expense"],
	["Assinaturas", "expense", "expense"],
	["Transporte", "expense", "expense"],
	["Alimentação", "expense", "expense"],
	["Mercado", "expense", "expense"],
	["Moradia", "expense", "expense"],
	["Contas da casa", "expense", "expense"],
	["Saúde", "expense", "expense"],
	["Educação", "expense", "expense"],
	["Lazer", "expense", "expense"],
	["Vestuário", "expense", "expense"],
	["Cuidados pessoais", "expense", "expense"],
	["Viagens", "expense", "expense"],
	["Presentes e doações", "expense", "expense"],
	["Equipamentos", "expense", "cost"],
	["Tarifas bancárias", "expense", "financial"],
	["Juros e multas", "expense", "financial"],
	["Pró-labore", "expense", "distribution"],
	["Distribuição de lucros", "expense", "distribution"],
	["Outras despesas", "expense", "other"],
];

export function openDb(path: string): Db {
	if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
	const { user_version } = db.prepare("PRAGMA user_version").get() as {
		user_version: number;
	};
	for (let v = user_version; v < migrations.length; v++) {
		transaction(db, () => {
			db.exec(migrations[v]);
			if (v === 0) {
				const insert = db.prepare("INSERT INTO categories (name, kind, dre_group) VALUES (?, ?, ?)");
				for (const c of defaultCategories) insert.run(...c);
			}
			db.exec(`PRAGMA user_version = ${v + 1}`);
		});
	}
	return db;
}

export function transaction<T>(db: Db, fn: () => T): T {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = fn();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
