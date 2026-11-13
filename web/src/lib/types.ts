// Formatos devolvidos pelas ações do back-end (src/actions.ts). Valores em reais.

export type Scope = "pf" | "pj";
export type ScopeFilter = Scope | "all";

export type Account = {
	id: number;
	name: string;
	scope: Scope;
	kind: string;
	institution: string | null;
	balance: number;
	initial_balance: number;
	is_reserve: boolean;
	reserve_excluded: number;
	archived: boolean;
};

export type LimitCheck = {
	limit: number;
	own_limit: number | null;
	collateral_account: string | null;
	collateral_balance: number | null;
	used: number;
	available: number;
	recurring_until_next_due: number;
	projected_use: number;
	until: string;
	over_limit_by: number;
	invest_needed: number | null;
	warning: string | null;
};

export type Card = {
	id: number;
	name: string;
	scope: Scope;
	holder: string;
	closing_day: number;
	due_day: number;
	credit_limit: number | null;
	used_limit: number;
	limit_check: LimitCheck | null;
	payment_account: string | null;
	next_invoice: { month: string; due_date: string; remaining: number } | null;
	archived: boolean;
};

export type Category = { id: number; name: string; kind: "income" | "expense"; dre_group: string };

export type TxType = "income" | "expense" | "transfer_out" | "transfer_in" | "card_payment";

export type Tx = {
	id: number;
	type: TxType;
	date: string;
	description: string;
	amount: number;
	scope: Scope;
	account: string | null;
	card: string | null;
	invoice_month: string | null;
	category: string | null;
	nature: "fixed" | "variable";
	status: "paid" | "pending";
	installment: string | null;
	group_id: string | null;
	recurring_id: number | null;
	counterparty: string | null;
	notes: string | null;
	source: string;
};

export type Invoice = {
	card: string;
	holder: string;
	month: string;
	closing_date: string;
	due_date: string;
	status: "open" | "closed" | "paid";
	total: number;
	paid: number;
	remaining: number;
	items?: Tx[];
};

export type CategoryTotal = {
	category: string;
	total: number;
	share_pct: number;
	avg_previous_months: number;
	change_vs_avg: number;
};

export type Due = { days_left: number; overdue: boolean };

export type Upcoming = {
	today: string;
	until: string;
	to_pay: (Tx & Due)[];
	to_receive: (Tx & Due)[];
	card_invoices: ({ card: string; holder: string; month: string; due_date: string; remaining: number } & Due)[];
	recurring_not_generated: ({
		recurring_id: number;
		type: "income" | "expense";
		date: string;
		description: string;
		amount: number;
		scope: Scope;
		account: string | null;
	} & Due)[];
	totals: { to_pay: number; to_receive: number };
	card_limit_alerts: string[];
};

export type Overview = {
	today: string;
	accounts: Account[];
	open_invoices: Invoice[];
	month: { month: string; income: number; expenses: number; result: number; top_expenses: CategoryTotal[] };
	upcoming: Upcoming;
	net_worth: number;
};

export type Recurring = {
	id: number;
	type: "income" | "expense";
	description: string;
	amount: number;
	scope: Scope;
	account: string | null;
	card: string | null;
	category: string | null;
	nature: "fixed" | "variable";
	frequency: "monthly" | "yearly";
	day_of_month: number;
	month_of_year: number | null;
	start_month: string;
	end_month: string | null;
	counterparty: string | null;
	active: boolean;
};

export type MonthlySummary = {
	month: string;
	scope: ScopeFilter;
	income: number;
	expenses: number;
	result: number;
	savings_rate_pct: number | null;
	income_by_category: { category: string; total: number }[];
	expenses_by_category: CategoryTotal[];
	expenses_by_scope: Partial<Record<Scope, number>>;
	expenses_by_nature: Partial<Record<"fixed" | "variable", number>>;
	expenses_by_payment: { payment: string; total: number }[];
	top_counterparties: { name: string; total: number }[];
	pending: { id: number; date: string; description: string; amount: number; type: string }[];
	uncategorized_count: number;
	compared_months: string[];
};

export type Trends = {
	months: { month: string; income: number; expenses: number; result: number }[];
	by_category: { category: string; values: number[]; average: number }[];
};

export type DreLines = {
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

export type Dre = {
	scope: ScopeFilter;
	from: string;
	to: string;
	months: (DreLines & { month: string })[];
	total: DreLines;
	detail_by_category: { direction: "in" | "out"; group: string; category: string; total: number }[];
	notes: string | null;
};

export type Projection = {
	scope: ScopeFilter;
	starting_balance: number;
	invested_in_accounts: number;
	months: {
		month: string;
		inflow: { known: number; variable_estimate: number; total: number };
		outflow: { known: number; card_invoices: number; variable_estimate: number; total: number };
		net: number;
		projected_balance: number;
	}[];
	assumptions: string[];
};

export type ForecastItem = {
	id: number | null;
	recurring_id: number | null;
	type: "income" | "expense";
	date: string;
	description: string;
	amount: number;
	scope: Scope;
	account: string | null;
	card: string | null;
	category: string | null;
	/** paid = pago/recebido (ou lançado no cartão); pending = lançado e em aberto; forecast = recorrência ainda não lançada. */
	status: "paid" | "pending" | "forecast";
	installment: string | null;
};

export type ForecastInvoice = {
	card_id: number;
	card: string;
	month: string;
	due_date: string;
	total: number;
	paid: number;
	remaining: number;
	items: ForecastItem[];
};

export type MonthForecast = {
	month: string;
	scope: ScopeFilter;
	is_past: boolean;
	income: ForecastItem[];
	expenses: ForecastItem[];
	card_invoices: ForecastInvoice[];
	variable_estimate: { income: number; expenses: number; months: string[]; warning: string | null } | null;
	totals: {
		inflow: { realized: number; upcoming: number; estimate: number; total: number };
		outflow: { realized: number; upcoming: number; estimate: number; total: number };
		net: number;
		projected_balance: number | null;
	};
};

export type NetWorth = {
	scope: ScopeFilter;
	net_worth: number;
	liquid_assets: number;
	accounts: { name: string; scope: Scope; kind: string; balance: number }[];
	assets: {
		name: string;
		kind: string;
		scope: Scope;
		value: number;
		liquid: boolean;
		reserve: boolean;
		updated_at: string;
	}[];
	liabilities: { card_invoices_open: number; debts: number };
	totals: { accounts: number; assets: number; liabilities: number };
};

export type Asset = {
	id: number;
	name: string;
	kind: string;
	scope: Scope;
	value: number;
	is_reserve: boolean;
	liquid: boolean;
	notes: string | null;
	updated_at: string;
};

export type ReserveSettings = {
	reserve_months: number;
	reserve_horizon_months: number;
	reserve_min_rate: number;
	reserve_target_mode: "expenses" | "income" | "fixed";
	reserve_target_amount: number | null;
	invest_share: number;
	living_budget: number | null;
};

export type Settings = ReserveSettings & { notes_for_ai: string | null; defaults: ReserveSettings };

export type ReservePlan = {
	month: string;
	settings: ReserveSettings;
	target_mode: string;
	avg_monthly_expenses: number;
	avg_monthly_income: number;
	avg_basis: string;
	avg_months: string[];
	history_warning: string | null;
	target: number;
	current: number;
	gap: number;
	coverage_months: number | null;
	month_income: number;
	month_expenses: number;
	month_surplus: number;
	available_to_save: number;
	suggested_contribution: number;
	free_after_contribution: number;
	distribution: { reserve: number; investments: number; free: number };
	cash_plan: {
		monthly_capacity: number;
		starts_month: string | null;
		living_budget: LivingBudget;
		cushion: number;
		cushion_margin: number;
		lowest_projected_balance: number;
		lowest_month: string;
		warning: string | null;
	};
	after_target: { from_month: string | null; investments: number; free: number } | null;
	months_to_target: number | null;
	reserve_projection: { month: string; reserve: number }[];
	reserve_sources: { name: string; type: string; value: number; balance?: number; excluded?: number }[];
	notes: string[];
	ai?:
		| string
		| null
		| {
				model: string;
				recommended_contribution: number;
				reasoning: string;
				adjustments: string[];
				warnings: string[];
		  };
	ai_error?: string;
};

export type LivingBudget = { monthly: number; source: "configurado" | "media"; months: string[] };

export type SavingCapacity = {
	monthly_capacity: number;
	starts_month: string | null;
	horizon_months: number;
	living_budget: LivingBudget;
	cushion: number;
	cushion_margin: number;
	avg_monthly_leftover: number;
	lowest_projected_balance: number;
	lowest_month: string;
	months: {
		month: string;
		inflow: number;
		outflow: number;
		leftover: number;
		projected_balance: number;
		lowest_balance: number;
	}[];
	warning: string | null;
	notes: string[];
};

export type Goal = {
	id: number;
	name: string;
	target: number;
	deadline_mode: "fixed" | "auto" | "none";
	priority: number;
	deadline: string | null;
	estimated: boolean;
	source: "reserve" | "account" | "manual";
	account: string | null;
	current: number;
	gap: number;
	progress_pct: number;
	months_left: number | null;
	monthly_needed: number | null;
	starts_month: string | null;
	on_track: boolean | null;
	warning: string | null;
	notes: string | null;
};

export type Goals = { saving_capacity: SavingCapacity; goals: Goal[] };

export type Leftover = {
	month: string;
	pj: {
		income: number;
		expenses: number;
		result_before_distributions: number;
		already_distributed: number;
		not_distributed: number;
		cash_end_of_month_projected: number | null;
		distributable_profit: number;
	};
	pf: { income: number; expenses: number; leftover: number; leftover_if_distributed: number };
	notes: string[];
};

export type Receipt = {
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

// ---------- Banco (Open Finance, via Pluggy) ----------

export type BankLink = {
	pluggy_account: string;
	name: string;
	type: "BANK" | "CREDIT";
	account: string | null;
	card: string | null;
	sync_from: string;
	last_synced_at: string | null;
	/** Dia em que a linha de base foi tirada e quantos lançamentos do banco ficaram nela (fora da importação). */
	baseline_date: string | null;
	baseline: number;
	/** O Pluggy avisou (webhook) que há lançamentos novos ainda não importados. */
	has_news: boolean;
};

/** Saldo no banco × no Whallet (no cartão: limite usado × faturas em aberto). */
export type BankCheck = { bank: number; whallet: number; difference: number };

export type BankItem = {
	id: string;
	bank: string | null;
	status: string | null;
	execution_status: string | null;
	last_updated_at: string | null;
	error: string | null;
};

export type BankAccount = {
	pluggy_account: string;
	item_id: string;
	bank: string | null;
	type: "BANK" | "CREDIT";
	subtype: string | null;
	name: string;
	number: string | null;
	balance: number | null;
	credit_limit: number | null;
	available_limit: number | null;
	link: BankLink | null;
	/** Nome da conta/cartão do Whallet que parece ser esta. */
	suggestion: string | null;
	check: BankCheck | null;
	warnings: string[];
};

export type BankStatus = {
	configured: boolean;
	auto_sync: boolean;
	/** Último aviso do Pluggy e contas com novidades (ausente sem credenciais). */
	webhook?: { last_event: string | null; last_event_at: string | null; pending: string[] };
	message: string | null;
	items: BankItem[];
	accounts: BankAccount[];
	links: BankLink[];
};

export type BankEntry = { date: string; description: string; amount: number };

export type BankSyncAccount = {
	pluggy_account: string;
	name: string;
	type: "BANK" | "CREDIT";
	whallet: string;
	from: string;
	to: string | null;
	create: (BankEntry & {
		type: TxType;
		category: string | null;
		invoice_month: string | null;
		installment: string | null;
	})[];
	link: (BankEntry & { id: number; by: "manual" | "recurring"; matched: BankEntry })[];
	update: (BankEntry & { id: number; changes: string[] })[];
	transfers: (BankEntry & { from: string; to: string })[];
	card_payments: (BankEntry & { card: string; invoice_month: string })[];
	needs_review: (BankEntry & { direction: "in" | "out"; reason: string; ids?: number[]; suggestions?: string[] })[];
	skipped: (BankEntry & { reason: string })[];
	vanished: (BankEntry & { id: number })[];
	unchanged: number;
	baseline: number;
	balance: BankCheck | null;
};

export type BankSync = {
	dry_run: boolean;
	totals: Record<
		"create" | "link" | "update" | "transfers" | "card_payments" | "needs_review" | "skipped" | "vanished",
		number
	>;
	accounts: BankSyncAccount[];
};
