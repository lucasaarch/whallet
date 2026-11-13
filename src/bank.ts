import { type Db, transaction } from "./db.ts";
import {
	type AccountRow,
	accountBalances,
	type CardRow,
	type CategoryRow,
	createTransaction,
	createTransfer,
	getAccount,
	getCard,
	getSetting,
	invoices,
	payInvoice,
	queryTx,
	type Ref,
	setSetting,
	type TxRow,
} from "./ledger.ts";
import { autoSyncEnabled, type Pluggy, type PluggyAccount, type PluggyTransaction, requirePluggy } from "./pluggy.ts";
import {
	addDays,
	addMonths,
	addMonthsToDate,
	daysBetween,
	invoiceMonth,
	localDate,
	monthOf,
	toCents,
	today,
	toReais,
	UserError,
} from "./util.ts";

// Importação do banco (Open Finance, via Pluggy): vínculos, situação e sincronização.

export type BankLink = {
	pluggy_account_id: string;
	item_id: string;
	name: string;
	type: "BANK" | "CREDIT";
	account_id: number | null;
	card_id: number | null;
	sync_from: string;
	last_synced_at: string | null;
	/** Dia em que a linha de base foi tirada; null em vínculo sem linha de base. */
	baseline_date: string | null;
};

/** A linha de base lê este tanto para trás; a sincronização olha LOOKBACK_DAYS (menos, sempre dentro da base). */
const BASELINE_DAYS = 365;
const LOOKBACK_DAYS = 90;

// Cartões primeiro: as faturas precisam existir quando a conta mostrar o pagamento delas.
const allLinks = (db: Db) => db.prepare("SELECT * FROM bank_links ORDER BY type DESC, name").all() as BankLink[];

function linkView(db: Db, l: BankLink) {
	return {
		pluggy_account: l.pluggy_account_id,
		name: l.name,
		type: l.type,
		account: l.account_id ? getAccount(db, l.account_id).name : null,
		card: l.card_id ? getCard(db, l.card_id).name : null,
		sync_from: l.sync_from,
		last_synced_at: l.last_synced_at,
		baseline_date: l.baseline_date,
		baseline: baselineCount(db, l.pluggy_account_id),
		/** O Pluggy avisou (webhook) que há lançamentos novos ainda não importados. */
		has_news: webhookState(db).pending.includes(l.pluggy_account_id),
	};
}

const baselineCount = (db: Db, pluggyAccount: string): number =>
	(db.prepare("SELECT COUNT(*) AS n FROM bank_seen WHERE pluggy_account_id = ?").get(pluggyAccount) as { n: number }).n;

/**
 * Desde quando olhar o banco. O que decide se um lançamento entra é o id (fora da linha de base), não a data: uma
 * compra pode aparecer dias depois com data antiga. Por isso a janela recua além do vínculo (menos do que a linha de
 * base cobriu, para nada antigo escapar dela).
 */
function windowStart(link: BankLink): string {
	if (!link.baseline_date) return link.sync_from;
	return [addDays(today(), -LOOKBACK_DAYS), link.sync_from].sort()[0];
}

/** Saldo no banco × saldo no Whallet. No cartão compara o limite usado com as faturas em aberto. */
function balanceCheck(db: Db, link: BankLink, acc: PluggyAccount | undefined) {
	if (!acc) return null;
	const credit = acc.creditData;
	const bank = link.account_id
		? acc.balance
		: credit?.creditLimit != null && credit.availableCreditLimit != null
			? credit.creditLimit - credit.availableCreditLimit
			: acc.balance;
	if (bank == null) return null;
	const whallet = link.account_id
		? (accountBalances(db, true).find((a) => a.id === link.account_id)?.balance ?? 0)
		: invoices(db, { card: link.card_id as number }).reduce((sum, i) => sum + i.remaining, 0);
	return { bank: toReais(toCents(bank)), whallet: toReais(whallet), difference: toReais(toCents(bank) - whallet) };
}

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Conta/cartão do Whallet que parece ser esta conta do banco: mesmo escopo (CPF/CNPJ) e nome do banco. */
function suggest(
	candidates: { name: string; scope: string; institution?: string | null }[],
	acc: PluggyAccount,
	bank: string,
): string | null {
	const doc = (acc.taxNumber ?? "").replace(/\D/g, "");
	const scope =
		doc.length === 14 ? "pj" : doc.length === 11 ? "pf" : /empresa|business|\bpj\b/i.test(bank) ? "pj" : null;
	let pool = scope ? candidates.filter((c) => c.scope === scope) : candidates;
	const word = norm(bank).split(/\s+/)[0];
	const byName = word ? pool.filter((c) => norm(`${c.name} ${c.institution ?? ""}`).includes(word)) : [];
	if (byName.length) pool = byName;
	return pool.length === 1 ? pool[0].name : null;
}

export async function bankStatus(db: Db, pluggy: Pluggy | null) {
	const links = allLinks(db);
	if (!pluggy) {
		return {
			configured: false,
			auto_sync: false,
			message:
				"Banco não configurado: defina PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET e PLUGGY_ITEM_IDS no servidor e reinicie.",
			items: [],
			accounts: [],
			links: links.map((l) => linkView(db, l)),
		};
	}
	const freeAccounts = accountBalances(db).filter((a) => !links.some((l) => l.account_id === a.id));
	const freeCards = (db.prepare("SELECT * FROM cards WHERE archived = 0").all() as CardRow[]).filter(
		(c) => !links.some((l) => l.card_id === c.id),
	);
	const items = [];
	const accounts = [];
	for (const id of pluggy.itemIds) {
		try {
			const item = await pluggy.item(id);
			const list = await pluggy.accounts(id);
			const bank = item.connector?.name ?? "";
			items.push({
				id,
				bank: bank || null,
				status: item.status ?? null,
				execution_status: item.executionStatus ?? null,
				last_updated_at: item.lastUpdatedAt ?? null,
				error: null as string | null,
			});
			for (const acc of list) {
				const link = links.find((l) => l.pluggy_account_id === acc.id);
				const card = link?.card_id ? getCard(db, link.card_id) : null;
				const due = localDate(acc.creditData?.balanceDueDate ?? "");
				const warnings: string[] = [];
				if (card && due && Number(due.slice(8)) !== card.due_day) {
					warnings.push(
						`O banco informa vencimento no dia ${Number(due.slice(8))}; o cartão ${card.name} está com dia ${card.due_day}. Ajuste o vencimento do cartão (update_card) para as faturas baterem.`,
					);
				}
				accounts.push({
					pluggy_account: acc.id,
					item_id: id,
					bank: bank || null,
					type: acc.type,
					subtype: acc.subtype ?? null,
					name: acc.marketingName ?? acc.name ?? acc.id,
					number: acc.number ?? null,
					balance: acc.balance ?? null,
					credit_limit: acc.creditData?.creditLimit ?? null,
					available_limit: acc.creditData?.availableCreditLimit ?? null,
					link: link ? linkView(db, link) : null,
					suggestion: link ? null : suggest(acc.type === "BANK" ? freeAccounts : freeCards, acc, bank),
					check: link ? balanceCheck(db, link, acc) : null,
					warnings,
				});
			}
		} catch (error) {
			if (!(error instanceof UserError)) throw error;
			items.push({
				id,
				bank: null,
				status: "ERROR",
				execution_status: null,
				last_updated_at: null,
				error: error.message,
			});
		}
	}
	return {
		configured: true,
		auto_sync: autoSyncEnabled(),
		webhook: webhookState(db),
		message: pluggy.itemIds.length
			? null
			: "Nenhum item informado: defina PLUGGY_ITEM_IDS (ids separados por vírgula).",
		items,
		accounts,
		links: links.map((l) => linkView(db, l)),
	};
}

export async function linkBankAccount(
	db: Db,
	pluggy: Pluggy | null,
	i: { pluggy_account: string; account?: Ref | null; card?: Ref | null; sync_from?: string },
) {
	const current = db.prepare("SELECT * FROM bank_links WHERE pluggy_account_id = ?").get(i.pluggy_account) as
		| BankLink
		| undefined;
	if (i.account != null && i.card != null) throw new UserError("Informe a conta (account) OU o cartão (card).");
	if (i.account == null && i.card == null) {
		if (i.account === undefined && i.card === undefined) {
			throw new UserError("Informe account ou card do Whallet; para desvincular, passe account: null.");
		}
		db.prepare("DELETE FROM bank_links WHERE pluggy_account_id = ?").run(i.pluggy_account);
		return { unlinked: Boolean(current), note: "Os lançamentos já importados continuam no Whallet." };
	}
	const syncFrom = i.sync_from ?? current?.sync_from ?? today();
	if (syncFrom > today()) throw new UserError("sync_from não pode ser uma data futura.");
	const api = requirePluggy(pluggy);
	let found: PluggyAccount | undefined;
	for (const id of api.itemIds) {
		found = (await api.accounts(id)).find((a) => a.id === i.pluggy_account);
		if (found) break;
	}
	if (!found) {
		throw new UserError(`Conta não encontrada no Pluggy: ${i.pluggy_account}. Veja as disponíveis em bank_status.`);
	}
	if (found.type === "BANK" && i.account == null) {
		throw new UserError("Conta bancária do banco só se vincula a uma conta do Whallet (account), não a um cartão.");
	}
	if (found.type === "CREDIT" && i.card == null) {
		throw new UserError("Cartão de crédito do banco só se vincula a um cartão do Whallet (card), não a uma conta.");
	}
	const target = i.account != null ? getAccount(db, i.account) : getCard(db, i.card as Ref);
	const column = i.account != null ? "account_id" : "card_id";
	const other = db
		.prepare(`SELECT name FROM bank_links WHERE pluggy_account_id <> ? AND ${column} = ?`)
		.get(i.pluggy_account, target.id) as { name: string } | undefined;
	if (other) {
		throw new UserError(
			`${target.name} já está vinculado(a) a outra conta do banco (${other.name}). Desvincule antes.`,
		);
	}
	// Linha de base: o Whallet já está conciliado, então o que o banco tem agora é passado e não entra. Com sync_from
	// informado, só o que é anterior a ele. Agendado em conta ainda não aconteceu: entra (ou casa) quando for efetivado.
	// Vínculo que já existia só muda de alvo; a linha de base é refeita se o dono informar sync_from de novo.
	const rebase = !current || i.sync_from !== undefined;
	const acc = found;
	const known = rebase
		? (await api.transactions(acc.id, addDays(today(), -BASELINE_DAYS))).filter(
				(t) =>
					!(acc.type === "BANK" && t.status === "PENDING") &&
					(i.sync_from === undefined || (localDate(t.date) ?? "") < syncFrom),
			)
		: [];
	transaction(db, () => {
		db.prepare(
			`INSERT INTO bank_links (pluggy_account_id, item_id, name, type, ${column}, sync_from) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (pluggy_account_id) DO UPDATE SET item_id = excluded.item_id, name = excluded.name,
				type = excluded.type, account_id = excluded.account_id, card_id = excluded.card_id, sync_from = excluded.sync_from`,
		).run(acc.id, acc.itemId, acc.marketingName ?? acc.name ?? acc.id, acc.type, target.id, syncFrom);
		if (!rebase) return;
		db.prepare("UPDATE bank_links SET baseline_date = ? WHERE pluggy_account_id = ?").run(today(), acc.id);
		db.prepare("DELETE FROM bank_seen WHERE pluggy_account_id = ?").run(acc.id);
		// O que já virou lançamento continua acompanhado pelo external_id (atualiza, some); não é linha de base.
		const add = db.prepare(
			`INSERT OR IGNORE INTO bank_seen (pluggy_account_id, external_id)
			SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE external_id = ?)`,
		);
		for (const t of known) add.run(acc.id, t.id, t.id);
	});
	const view = linkView(db, allLinks(db).find((l) => l.pluggy_account_id === acc.id) as BankLink);
	return rebase
		? {
				...view,
				note: `${view.baseline} lançamento(s) que o banco já tinha ficaram na linha de base e não serão importados: só entra o que aparecer no banco daqui em diante.`,
			}
		: view;
}

// ---------- Sincronização ----------

/** O que o banco disse de um lançamento; fica em external_seen para a próxima vez só mexer no que o banco mudou. */
type Seen = {
	date: string;
	/** Data crua do banco (em parcelas, `date` é a da compra + n−1 meses). */
	bank_date: string;
	amount: number;
	description: string;
	pending: boolean;
	invoice_month: string | null;
};
type BankTx = Seen & { id: string; out: boolean; installment: [number, number] | null; raw: PluggyTransaction };

type Entry = { date: string; description: string; amount: number };
type AccountResult = {
	pluggy_account: string;
	name: string;
	type: "BANK" | "CREDIT";
	whallet: string;
	from: string;
	to: string | null;
	create: (Entry & {
		type: string;
		category: string | null;
		invoice_month: string | null;
		installment: string | null;
	})[];
	link: (Entry & { id: number; by: "manual" | "recurring"; matched: Entry })[];
	update: (Entry & { id: number; changes: string[] })[];
	transfers: (Entry & { from: string; to: string })[];
	card_payments: (Entry & { card: string; invoice_month: string })[];
	needs_review: (Entry & { direction: "in" | "out"; reason: string; ids?: number[]; suggestions?: string[] })[];
	skipped: (Entry & { reason: string })[];
	vanished: (Entry & { id: number })[];
	unchanged: number;
	/** Quantos lançamentos do banco estão na linha de base do vínculo (fora da importação). */
	baseline: number;
	balance: ReturnType<typeof balanceCheck>;
};

type Fetched = {
	link: BankLink;
	/** false = conta buscada só para achar a outra perna de uma transferência. */
	target: boolean;
	from: string;
	to: string | null;
	raw: PluggyTransaction[];
	/** billId → vencimento. */
	bills: Map<string, string>;
};
type Plan = Fetched & {
	account: AccountRow | null;
	card: CardRow | null;
	existing: { row: TxRow; tx: BankTx }[];
	matches: { row: TxRow; tx: BankTx; by: "manual" | "recurring" | "relink" }[];
	/** Sem par no Whallet: vira lançamento novo, transferência, pagamento de fatura ou revisão. */
	fresh: BankTx[];
	done: Set<BankTx>;
	orphans: TxRow[];
	result: AccountResult;
};

const entry = (t: { date: string; description: string; amount: number }): Entry => ({
	date: t.date,
	description: t.description,
	amount: toReais(t.amount),
});
const brl = (cents: number) => `R$ ${toReais(cents).toFixed(2).replace(".", ",")}`;
const seenJson = (t: Seen) =>
	JSON.stringify({
		date: t.date,
		bank_date: t.bank_date,
		amount: t.amount,
		description: t.description,
		pending: t.pending,
		invoice_month: t.invoice_month,
	} satisfies Seen);

function seenOf(row: TxRow): Seen {
	const fallback = {
		date: row.date,
		bank_date: row.date,
		amount: row.amount,
		description: row.description,
		pending: false,
		invoice_month: row.invoice_month,
	};
	try {
		return row.external_seen ? { ...fallback, ...(JSON.parse(row.external_seen) as Partial<Seen>) } : fallback;
	} catch {
		return fallback;
	}
}

function setTx(db: Db, id: number, fields: Record<string, string | number | null>) {
	const keys = Object.keys(fields);
	db.prepare(`UPDATE transactions SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(
		...Object.values(fields),
		id,
	);
}

function normalize(raw: PluggyTransaction, card: CardRow | null, bills: Map<string, string>): BankTx | null {
	const bankDate = localDate(raw.date);
	const value = raw.amountInAccountCurrency ?? raw.amount;
	if (!bankDate || typeof value !== "number" || !Number.isFinite(value)) return null;
	const meta = raw.creditCardMetadata;
	const n = meta?.installmentNumber ?? 0;
	const total = meta?.totalInstallments ?? 0;
	const installment: [number, number] | null = card && n >= 1 && total > 1 ? [n, total] : null;
	const purchase = installment ? localDate(meta?.purchaseDate ?? "") : null;
	let invoice: string | null = null;
	if (card) {
		// A fatura é a que o banco diz (vencimento do bill); sem isso, vale a regra do cartão no Whallet.
		const due = meta?.billId ? bills.get(meta.billId) : undefined;
		invoice = due
			? monthOf(due)
			: purchase
				? addMonths(invoiceMonth(purchase, card.closing_day, card.due_day), n - 1)
				: invoiceMonth(bankDate, card.closing_day, card.due_day);
	}
	return {
		id: raw.id,
		// Cartão: positivo é compra, negativo é pagamento/estorno. Conta: vale o tipo (o sinal varia entre bancos).
		out: card ? value > 0 : raw.type ? raw.type === "DEBIT" : value < 0,
		date: purchase ? addMonthsToDate(purchase, n - 1) : bankDate,
		bank_date: bankDate,
		amount: Math.abs(toCents(value)),
		description: (raw.description ?? "").trim().slice(0, 300) || "Lançamento do banco",
		pending: raw.status === "PENDING",
		invoice_month: invoice,
		installment,
		raw,
	};
}

const text = (tx: BankTx) => norm(tx.description);
const pluggyCategory = (tx: BankTx) => tx.raw.category ?? "";
const operation = (tx: BankTx) => tx.raw.operationType ?? "";

function skipReason(tx: BankTx, card: boolean): string | null {
	if (tx.amount === 0) return "valor zero";
	if (!card && tx.pending) return "agendado/pendente no banco: entra quando for efetivado";
	if (
		card &&
		!tx.out &&
		(/^PAGAMENTO/.test(operation(tx)) ||
			/credit card payment/i.test(pluggyCategory(tx)) ||
			/pagamento|pagto/.test(text(tx)))
	) {
		return "pagamento de fatura: entra pelo lado da conta que pagou";
	}
	return null;
}

/** Distância em dias se o lançamento do Whallet é o mesmo do banco (mesmo valor, data próxima); null se não é. */
function exactFit(row: TxRow, tx: BankTx, card: boolean): number | null {
	const types = card
		? [tx.out ? "expense" : "income"]
		: tx.out
			? ["expense", "transfer_out", "card_payment"]
			: ["income", "transfer_in"];
	if (!types.includes(row.type)) return null;
	const sameParcel =
		tx.installment && row.installment_total
			? row.installment_number === tx.installment[0] && row.installment_total === tx.installment[1]
			: null;
	if (sameParcel === false) return null;
	// Parcelado lançado à mão: o Whallet põe os centavos da divisão na 1ª parcela, o banco pode pôr em outra.
	const tolerance = sameParcel && tx.installment ? tx.installment[1] : 0;
	if (Math.abs(row.amount - tx.amount) > tolerance) return null;
	const days = Math.abs(daysBetween(row.date, tx.date));
	return days <= 3 || (card && row.invoice_month === tx.invoice_month) ? days : null;
}

/**
 * Recorrência do mês ainda não confirmada pelo banco: valor até ±15% e data até ±5 dias. Não exige status pendente:
 * no cartão ela nasce paga, e na conta o dono pode ter dado baixa sem acertar o valor.
 */
function recurringFit(row: TxRow, tx: BankTx): number | null {
	if (!row.recurring_id || tx.installment || row.type !== (tx.out ? "expense" : "income")) return null;
	const days = Math.abs(daysBetween(row.date, tx.date));
	const diff = Math.abs(row.amount - tx.amount);
	return days <= 5 && diff <= row.amount * 0.15 ? diff + days / 10 : null;
}

/**
 * Casa cada lançamento do banco com no máximo um do Whallet (e vice-versa), do mais parecido para o menos.
 * Se sobra outro candidato livre para o mesmo lançamento do banco, a escolha é dúvida: ele não casa com nenhum
 * (`unsure`, com os candidatos) e fica para o dono, em vez de arriscar o errado ou duplicar.
 */
function assign(
	txs: BankTx[],
	rows: TxRow[],
	fit: (row: TxRow, tx: BankTx) => number | null,
	taken: Set<number>,
): { matched: Map<BankTx, TxRow>; unsure: Map<BankTx, TxRow[]> } {
	const pairs: { tx: BankTx; row: TxRow; distance: number }[] = [];
	for (const tx of txs) {
		for (const row of rows) {
			const distance = taken.has(row.id) ? null : fit(row, tx);
			if (distance != null) pairs.push({ tx, row, distance });
		}
	}
	pairs.sort((a, b) => a.distance - b.distance || a.row.id - b.row.id);
	const chosen = new Map<BankTx, (typeof pairs)[number]>();
	for (const p of pairs) {
		if (chosen.has(p.tx) || taken.has(p.row.id)) continue;
		taken.add(p.row.id);
		chosen.set(p.tx, p);
	}
	const matched = new Map<BankTx, TxRow>();
	const unsure = new Map<BankTx, TxRow[]>();
	for (const [tx, pick] of chosen) {
		const rivals = pairs.filter((p) => p.tx === tx && !taken.has(p.row.id));
		// O escolhido continua reservado: ninguém mais casa com ele nesta rodada.
		if (rivals.length)
			unsure.set(
				tx,
				[pick, ...rivals].map((p) => p.row),
			);
		else matched.set(tx, pick.row);
	}
	return { matched, unsure };
}

/** Só leitura: separa o que o banco mandou em já importado, casado com lançamento existente, novo e pulado. */
function plan(db: Db, f: Fetched): Plan {
	const account = f.link.account_id ? getAccount(db, f.link.account_id) : null;
	const card = f.link.card_id ? getCard(db, f.link.card_id) : null;
	const inWindow = (date: string) => date >= f.from && (!f.to || date <= f.to);
	const result: AccountResult = {
		pluggy_account: f.link.pluggy_account_id,
		name: f.link.name,
		type: f.link.type,
		whallet: (account ?? card)?.name ?? "",
		from: f.from,
		to: f.to,
		create: [],
		link: [],
		update: [],
		transfers: [],
		card_payments: [],
		needs_review: [],
		skipped: [],
		vanished: [],
		unchanged: 0,
		baseline: 0,
		balance: null,
	};
	const baseline = new Set(
		(
			db.prepare("SELECT external_id FROM bank_seen WHERE pluggy_account_id = ?").all(f.link.pluggy_account_id) as {
				external_id: string;
			}[]
		).map((r) => r.external_id),
	);
	result.baseline = baseline.size;
	const ids = new Set<string>();
	const existing: Plan["existing"] = [];
	const candidates: BankTx[] = [];
	for (const raw of f.raw) {
		const tx = normalize(raw, card, f.bills);
		if (!tx || ids.has(tx.id)) continue;
		ids.add(tx.id);
		// Linha de base: já estava no banco ao vincular. Não entra, não atualiza e não conta como sumido.
		if (baseline.has(tx.id)) continue;
		if (!inWindow(tx.bank_date)) continue;
		const [row] = queryTx(db, "t.external_id = ?", [tx.id]);
		const reason = row ? null : skipReason(tx, Boolean(card));
		if (row) existing.push({ row, tx });
		else if (reason) result.skipped.push({ ...entry(tx), reason });
		else candidates.push(tx);
	}
	// O pagamento de fatura mora na conta e no cartão; quem o trouxe do banco foi a conta.
	const rows = account
		? queryTx(db, "t.account_id = ?", [account.id])
		: queryTx(db, "t.card_id = ? AND t.type <> 'card_payment'", [card?.id ?? 0]);
	// Importados que o banco não mandou mais. O id muda quando o banco corrige o lançamento (ou confirma um
	// pendente), então eles também podem casar com um lançamento "novo" em vez de virar duplicata.
	const orphans = rows.filter((r) => r.external_id && !ids.has(r.external_id) && inWindow(seenOf(r).bank_date));
	const manual = rows.filter((r) => !r.external_id);
	const taken = new Set<number>();
	const exact = assign(candidates, [...manual, ...orphans], (row, tx) => exactFit(row, tx, Boolean(card)), taken);
	const rest = candidates.filter((tx) => !exact.matched.has(tx) && !exact.unsure.has(tx));
	const recurring = assign(rest, manual, recurringFit, taken);
	const doubts = [
		[
			exact.unsure,
			"Se um deles está repetido, apague; se são lançamentos diferentes, este casa sozinho quando o outro também aparecer no banco.",
		],
		[
			recurring.unsure,
			"Acerte o valor do lançamento certo para o do banco (update_transaction): o próximo sync casa com ele.",
		],
	] as const;
	for (const [unsure, how] of doubts) {
		for (const [tx, list] of unsure) {
			const names = list.map((r) => `#${r.id} ${r.description} de ${r.date}`).join("; ");
			result.needs_review.push({
				...entry(tx),
				direction: tx.out ? "out" : "in",
				reason: `Mais de um lançamento do Whallet pode ser este (${names}): nada foi importado, para não duplicar. ${how}`,
				ids: list.map((r) => r.id),
			});
		}
	}
	return {
		...f,
		account,
		card,
		existing,
		matches: [
			...[...exact.matched].map(([tx, row]) => ({
				row,
				tx,
				by: row.external_id ? ("relink" as const) : row.recurring_id ? ("recurring" as const) : ("manual" as const),
			})),
			...[...recurring.matched].map(([tx, row]) => ({ row, tx, by: "recurring" as const })),
		],
		fresh: rest
			.filter((tx) => !recurring.matched.has(tx) && !recurring.unsure.has(tx))
			.sort((a, b) => a.date.localeCompare(b.date)),
		done: new Set(),
		orphans: orphans.filter((r) => !taken.has(r.id)),
		result,
	};
}

/** Lançamento de recorrência não troca de mês (um por recorrência por mês). */
const dateFor = (row: TxRow, date: string) =>
	row.recurring_id && monthOf(date) !== monthOf(row.date) ? row.date : date;

/** Já importado: só muda o que o banco mudou desde a última vez (o que o dono editou fica). */
function refresh(db: Db, p: Plan, row: TxRow, tx: BankTx, relinked: boolean) {
	const old = seenOf(row);
	const changes: string[] = relinked ? ["o banco trocou o id do lançamento"] : [];
	const set: Record<string, string | number | null> = {};
	if (old.amount !== tx.amount) {
		set.amount = tx.amount;
		changes.push(`valor ${brl(old.amount)} → ${brl(tx.amount)}`);
	}
	if (old.date !== tx.date) {
		set.date = dateFor(row, tx.date);
		changes.push(`data ${old.date} → ${tx.date}`);
	}
	if (old.description !== tx.description) {
		if (row.description === old.description) set.description = tx.description;
		changes.push("descrição");
	}
	if (p.card && old.invoice_month !== tx.invoice_month) {
		set.invoice_month = tx.invoice_month;
		changes.push(`fatura ${old.invoice_month} → ${tx.invoice_month}`);
	}
	if (old.pending !== tx.pending) changes.push(tx.pending ? "voltou a pendente no banco" : "confirmado pelo banco");
	if (!changes.length) {
		p.result.unchanged++;
		return;
	}
	setTx(db, row.id, { ...set, external_id: tx.id, external_seen: seenJson(tx) });
	p.result.update.push({ id: row.id, ...entry(tx), changes });
}

/** Lançamento que já existia (manual ou de recorrência) passa a ser o do banco: o banco manda em data e valor. */
function adopt(db: Db, p: Plan, row: TxRow, tx: BankTx, by: "manual" | "recurring") {
	setTx(db, row.id, {
		external_id: tx.id,
		external_seen: seenJson(tx),
		amount: tx.amount,
		date: dateFor(row, tx.date),
		...(p.card ? { invoice_month: tx.invoice_month } : { status: "paid" }),
	});
	p.result.link.push({ id: row.id, ...entry(tx), by, matched: entry(row) });
}

/** Marca um lançamento recém-criado pelo ledger como vindo do banco. */
function stamp(db: Db, id: number, tx: BankTx, extra: Record<string, string | number | null> = {}) {
	setTx(db, id, { external_id: tx.id, external_seen: seenJson(tx), source: "bank", date: tx.date, ...extra });
}

const findCategory = (db: Db, name: string, kind: "income" | "expense") =>
	db.prepare("SELECT * FROM categories WHERE name = ? COLLATE NOCASE AND kind = ?").get(name, kind) as
		| CategoryRow
		| undefined;

// Categoria do Pluggy (em inglês) ou tipo da operação → categoria do Whallet. A primeira que casar vale.
const EXPENSE_CATEGORIES: [RegExp, string][] = [
	[/TARIFA|\bfees?\b/i, "Tarifas bancárias"],
	[/JUROS|ENCARGOS|interests? charged|late payment|overdraft/i, "Juros e multas"],
	[/grocer|supermarket/i, "Mercado"],
	[/eating out|food delivery|food and drink|restaurant/i, "Alimentação"],
	[/taxi|ride-hailing|transport|car rental|bicycle|gas station|parking|toll|automotive|vehicle/i, "Transporte"],
	[/\btax(es)?\b/i, "Impostos"],
	[/airline|airport|accommodation|travel|mileage|hotel/i, "Viagens"],
	[/\brent\b|housing|houseware|condominium/i, "Moradia"],
	[/utilit|electricity|water|\bgas\b|internet|mobile|telecommunication|\btv\b/i, "Contas da casa"],
	[/pharmacy|health|hospital|clinic|dentist|optometry|medical|wellness|fitness/i, "Saúde"],
	[/education|school|university|course|bookstore|kindergarten/i, "Educação"],
	[/streaming|digital services|subscription/i, "Assinaturas"],
	[/gaming|leisure|entertainment|tickets|cinema|lottery|gambling/i, "Lazer"],
	[/clothing/i, "Vestuário"],
	[/electronics|office supplies/i, "Equipamentos"],
	[/donation|gift/i, "Presentes e doações"],
	[/accounting/i, "Contabilidade"],
	[/software/i, "Ferramentas e software"],
	[/beauty|personal care|laundry/i, "Cuidados pessoais"],
];
const INCOME_CATEGORIES: [RegExp, string][] = [
	[/FOLHA_PAGAMENTO|PORTABILIDADE_SALARIO|salary/i, "Salário"],
	[/RENDIMENTO|proceeds|dividend|interest/i, "Rendimentos"],
	[/ESTORNO|CASHBACK|refund/i, "Reembolso"],
];

function mapCategory(db: Db, tx: BankTx, kind: "income" | "expense"): CategoryRow | undefined {
	const hint = `${operation(tx)} ${pluggyCategory(tx)}`;
	const name = (kind === "expense" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES).find(([re]) => re.test(hint))?.[1];
	return (
		(name && findCategory(db, name, kind)) ||
		findCategory(db, kind === "expense" ? "Outras despesas" : "Outras receitas", kind)
	);
}

const counterparty = (tx: BankTx) =>
	(tx.out
		? (tx.raw.paymentData?.receiver?.name ?? tx.raw.merchant?.businessName ?? tx.raw.merchant?.name)
		: tx.raw.paymentData?.payer?.name
	)
		?.trim()
		.slice(0, 200) || undefined;

function importCard(db: Db, p: Plan, tx: BankTx) {
	const card = p.card as CardRow;
	const type = tx.out ? "expense" : "income";
	// Estorno/cashback: receita no cartão, que abate a fatura.
	const category = tx.out
		? mapCategory(db, tx, "expense")
		: (findCategory(db, "Reembolso", "income") ?? mapCategory(db, tx, "income"));
	const [row] = createTransaction(db, {
		type,
		date: tx.date,
		description: tx.description,
		amount: tx.amount,
		card: card.id,
		category: category?.id,
		counterparty: counterparty(tx),
		source: "bank",
	});
	// Uma linha por parcela, como o banco manda (nada de parcelado nativo: as outras parcelas vêm do banco).
	stamp(db, row.id, tx, {
		invoice_month: tx.invoice_month,
		installment_number: tx.installment?.[0] ?? null,
		installment_total: tx.installment?.[1] ?? null,
	});
	p.result.create.push({
		...entry(tx),
		type,
		category: category?.name ?? null,
		invoice_month: tx.invoice_month,
		installment: tx.installment ? tx.installment.join("/") : null,
	});
}

/** Saída numa conta e entrada em outra, mesmo valor, até 1 dia de diferença → transferência do ledger. */
function pairTransfers(db: Db, plans: Plan[]) {
	const open = plans.filter((p) => p.account).flatMap((p) => p.fresh.map((tx) => ({ p, tx })));
	const pairs = [];
	for (const o of open.filter((x) => x.tx.out)) {
		for (const i of open.filter((x) => !x.tx.out)) {
			if (o.p === i.p || o.tx.amount !== i.tx.amount || (!o.p.target && !i.p.target)) continue;
			const days = Math.abs(daysBetween(o.tx.date, i.tx.date));
			if (days <= 1) pairs.push({ o, i, days });
		}
	}
	pairs.sort((a, b) => a.days - b.days);
	for (const { o, i } of pairs) {
		if (o.p.done.has(o.tx) || i.p.done.has(i.tx)) continue;
		o.p.done.add(o.tx);
		i.p.done.add(i.tx);
		const from = o.p.account as AccountRow;
		const to = i.p.account as AccountRow;
		const [outRow, inRow] = createTransfer(db, {
			from: from.id,
			to: to.id,
			amount: o.tx.amount,
			date: o.tx.date,
			description: o.tx.description,
		});
		stamp(db, outRow.id, o.tx, { status: "paid" });
		stamp(db, inRow.id, i.tx, { status: "paid", description: i.tx.description });
		(o.p.target ? o.p : i.p).result.transfers.push({ ...entry(o.tx), from: from.name, to: to.name });
	}
}

/** Lançamento de conta sem par: pagamento de fatura, rendimento, aplicação/resgate ou despesa/receita comum. */
function importBank(db: Db, p: Plan, tx: BankTx) {
	const account = p.account as AccountRow;
	const review = (reason: string) =>
		p.result.needs_review.push({ ...entry(tx), direction: tx.out ? "out" : "in", reason });
	const category = pluggyCategory(tx);
	const desc = text(tx);

	if (tx.out) {
		const sure =
			operation(tx) === "PAGAMENTO_FATURA" ||
			/credit card payment/i.test(category) ||
			/fatura.*(cartao|credito)|(cartao|credito).*fatura/.test(desc);
		// "Fatura" sozinha também é conta de luz ou telefone: só vale se o valor for o de uma fatura de cartão.
		const maybe = !sure && /\bfatura\b/.test(desc);
		if (sure || maybe) {
			const near = invoices(db).filter(
				(inv) =>
					Math.abs(daysBetween(inv.due_date, tx.date)) <= 10 &&
					getCard(db, inv.card_id).scope === account.scope &&
					(sure || inv.remaining === tx.amount || inv.total === tx.amount),
			);
			const cards = [...new Set(near.map((inv) => inv.card))];
			const [inv] = near;
			if (cards.length === 1 && inv.remaining > 0) {
				const row = payInvoice(db, {
					card: inv.card_id,
					month: inv.month,
					account: account.id,
					amount: tx.amount,
					date: tx.date,
				});
				stamp(db, row.id, tx, { status: "paid", notes: tx.description });
				p.result.card_payments.push({ ...entry(tx), card: inv.card, invoice_month: inv.month });
				return;
			}
			if (sure || near.length) {
				const scope = account.scope.toUpperCase();
				review(
					cards.length > 1
						? `Pagamento de fatura, mas mais de um cartão ${scope} tem fatura vencendo perto (${cards.join(", ")}): lance com pay_card_invoice no cartão certo.`
						: cards.length === 1
							? `Pagamento de fatura, mas a fatura ${inv.card} ${inv.month} já consta como paga: confira se é duplicado ou de outra fatura (pay_card_invoice).`
							: `Pagamento de fatura, mas nenhum cartão ${scope} tem fatura lançada vencendo a até 10 dias de ${tx.date}: importe o cartão ou lance com pay_card_invoice; sem as compras lançadas, lance como despesa "Fatura de cartão (sem detalhe)".`,
				);
				return;
			}
		}
	}

	const isYield =
		!tx.out &&
		(operation(tx) === "RENDIMENTO_APLIC_FINANCEIRA" || /rendimento/.test(desc) || /proceeds|dividend/i.test(category));
	if (
		!isYield &&
		(/APLIC/.test(operation(tx)) ||
			/\b(aplicacao|resgate|cdb|rdb|lci|lca|tesouro direto|poupanca|investimento|previdencia)\b/.test(desc) ||
			/investment|fixed income|mutual fund|variable income|pension/i.test(category))
	) {
		review(
			`${tx.out ? "Aplicação em" : "Resgate de"} investimento: não é despesa nem receita. Se o investimento é uma conta do Whallet, lance com create_transfer (o próximo sync casa com ele); se não é, ajuste o saldo da conta ou o patrimônio.`,
		);
		return;
	}

	const type = tx.out ? "expense" : "income";
	const cat = isYield
		? (findCategory(db, "Rendimentos", "income") ?? mapCategory(db, tx, "income"))
		: mapCategory(db, tx, type);
	const [row] = createTransaction(db, {
		type,
		date: tx.date,
		description: tx.description,
		amount: tx.amount,
		account: account.id,
		category: cat?.id,
		status: "paid",
		counterparty: counterparty(tx),
		source: "bank",
	});
	stamp(db, row.id, tx);
	p.result.create.push({ ...entry(tx), type, category: cat?.name ?? null, invoice_month: null, installment: null });
}

/** Aplica tudo dentro da transação aberta por syncBank. `firstNewId`: ids a partir dele nasceram nesta execução. */
function apply(db: Db, fetched: Fetched[], pluggyAccounts: Map<string, PluggyAccount>, dryRun: boolean) {
	const { firstNewId } = db.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS firstNewId FROM transactions").get() as {
		firstNewId: number;
	};
	const plans = fetched.map((f) => plan(db, f));
	const targets = plans.filter((p) => p.target);
	for (const p of targets) {
		for (const { row, tx } of p.existing) refresh(db, p, row, tx, false);
		for (const { row, tx, by } of p.matches) {
			if (by === "relink") refresh(db, p, row, tx, true);
			else adopt(db, p, row, tx, by);
		}
	}
	for (const p of targets) if (p.card) for (const tx of p.fresh) importCard(db, p, tx);
	pairTransfers(db, plans);
	for (const p of targets) {
		if (p.account) for (const tx of p.fresh) if (!p.done.has(tx)) importBank(db, p, tx);
	}

	// Retirada PJ → PF importada fica sem categoria até o dono dizer o que é (aparece em toda sincronização).
	const reviewed = new Set<number>();
	const uncategorized = db.prepare(
		`SELECT o.id AS out_id, i.id AS in_id, o.date, o.description, o.amount
		FROM transactions o JOIN transactions i ON i.group_id = o.group_id AND i.type = 'transfer_in'
		WHERE o.type = 'transfer_out' AND o.source = 'bank' AND o.scope = 'pj' AND i.scope = 'pf'
			AND o.category_id IS NULL AND i.category_id IS NULL AND o.date >= ? AND ? IN (o.account_id, i.account_id)
		ORDER BY o.date, o.id`,
	);
	// Aparece na conta PJ (de onde saiu); se só a PF foi sincronizada, nela.
	const bySide = (scope: string) => targets.filter((t) => t.account?.scope === scope);
	for (const p of [...bySide("pj"), ...bySide("pf")]) {
		const rows = uncategorized.all(p.from, p.account?.id ?? 0) as (Entry & { out_id: number; in_id: number })[];
		for (const r of rows) {
			if (reviewed.has(r.out_id)) continue;
			reviewed.add(r.out_id);
			p.result.needs_review.push({
				...entry(r),
				direction: "out",
				reason:
					'Transferência PJ → PF sem categoria: se foi retirada, marque as duas pernas com "Distribuição de lucros" ou "Pró-labore" (update_transaction) para entrar no DRE.',
				suggestions: ["Distribuição de lucros", "Pró-labore"],
				// Na pré-visualização, o que acabou de nascer ainda não existe de verdade.
				...(dryRun && r.out_id >= firstNewId ? {} : { ids: [r.out_id, r.in_id] }),
			});
		}
	}
	for (const p of targets) {
		for (const r of p.orphans) p.result.vanished.push({ id: r.id, ...entry(r) });
		p.result.balance = balanceCheck(db, p.link, pluggyAccounts.get(p.link.pluggy_account_id));
	}
	return targets.map((p) => p.result);
}

const COUNTED = [
	"create",
	"link",
	"update",
	"transfers",
	"card_payments",
	"needs_review",
	"skipped",
	"vanished",
] as const;

/**
 * Traz os lançamentos do banco para as contas vinculadas. Com dry_run (padrão) faz tudo e desfaz: a pré-visualização
 * é exatamente o que a importação gravaria.
 */
export async function syncBank(
	db: Db,
	pluggy: Pluggy | null,
	input: { dry_run?: boolean; from?: string; to?: string; pluggy_account?: string } = {},
) {
	const api = requirePluggy(pluggy);
	const dryRun = input.dry_run ?? true;
	if (input.from && input.to && input.from > input.to) throw new UserError("from não pode ser depois de to.");
	const links = allLinks(db);
	if (!links.length) throw new UserError("Nenhuma conta do banco vinculada: veja bank_status e use link_bank_account.");
	const wanted = links.filter((l) => !input.pluggy_account || l.pluggy_account_id === input.pluggy_account);
	if (!wanted.length) throw new UserError(`A conta ${input.pluggy_account} não está vinculada (link_bank_account).`);

	// 1. Tudo que depende da rede vem antes; a gravação depois é síncrona e atômica.
	const pluggyAccounts = new Map<string, PluggyAccount>();
	for (const itemId of new Set(wanted.map((l) => l.item_id))) {
		for (const acc of await api.accounts(itemId)) pluggyAccounts.set(acc.id, acc);
	}
	const fetched: Fetched[] = [];
	for (const link of links) {
		const target = wanted.includes(link);
		if (!target && link.type !== "BANK") continue;
		const start = windowStart(link);
		const from = input.from && input.from > start ? input.from : start;
		const to = input.to ?? null;
		const bills = new Map<string, string>();
		let raw: PluggyTransaction[] = [];
		if (!to || to >= from) {
			// O filtro do banco é em UTC: pede um dia a mais e corta pela data local.
			raw = await api.transactions(link.pluggy_account_id, from, to ? addDays(to, 1) : undefined);
			if (link.type === "CREDIT") {
				for (const bill of await api.bills(link.pluggy_account_id)) {
					const due = localDate(bill.dueDate);
					if (due) bills.set(bill.id, due);
				}
			}
		}
		fetched.push({ link, target, from, to, raw, bills });
	}

	// 2. Grava (ou só simula).
	db.exec("BEGIN IMMEDIATE");
	try {
		const accounts = apply(db, fetched, pluggyAccounts, dryRun);
		if (!dryRun) {
			const mark = db.prepare("UPDATE bank_links SET last_synced_at = ? WHERE pluggy_account_id = ?");
			for (const link of wanted) mark.run(new Date().toISOString(), link.pluggy_account_id);
			const state = webhookState(db);
			const done = new Set(wanted.map((l) => l.pluggy_account_id));
			if (state.pending.some((id) => done.has(id))) {
				setSetting(db, WEBHOOK_KEY, { ...state, pending: state.pending.filter((id) => !done.has(id)) });
			}
		}
		db.exec(dryRun ? "ROLLBACK" : "COMMIT");
		const totals = Object.fromEntries(
			COUNTED.map((k) => [k, accounts.reduce((sum, a) => sum + a[k].length, 0)]),
		) as Record<(typeof COUNTED)[number], number>;
		return { dry_run: dryRun, totals, accounts };
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

export const linkedCount = (db: Db): number =>
	(db.prepare("SELECT COUNT(*) AS n FROM bank_links").get() as { n: number }).n;

let syncQueue: Promise<unknown> = Promise.resolve();

/** Importações de fundo (timer e webhook), uma de cada vez. */
export function queueSync(db: Db, pluggy: Pluggy, pluggyAccount?: string) {
	const run = syncQueue.then(() => syncBank(db, pluggy, { dry_run: false, pluggy_account: pluggyAccount }));
	syncQueue = run.catch(() => {});
	return run;
}

// ---------- Webhook do Pluggy ----------
// O aviso é só um sinal: nada do corpo vira lançamento; a importação relê a API com a nossa chave.

const WEBHOOK_KEY = "bank_webhook";
type WebhookState = { last_event: string | null; last_event_at: string | null; pending: string[] };

export const webhookState = (db: Db): WebhookState =>
	getSetting<WebhookState>(db, WEBHOOK_KEY, { last_event: null, last_event_at: null, pending: [] });

/**
 * Registra um aviso do Pluggy e devolve as contas vinculadas a importar agora (só com sync automático). Sem ele, as
 * contas ficam marcadas com novidades até a próxima importação. Item que não está em PLUGGY_ITEM_IDS é ignorado.
 */
export function recordWebhook(
	db: Db,
	pluggy: Pluggy,
	body: { event?: unknown; itemId?: unknown; accountId?: unknown },
	autoSync: boolean,
): string[] {
	const event = typeof body.event === "string" ? body.event.slice(0, 60) : "";
	const itemId = typeof body.itemId === "string" ? body.itemId : "";
	if (!event || !pluggy.itemIds.includes(itemId)) return [];
	const state = webhookState(db);
	state.last_event = event;
	state.last_event_at = new Date().toISOString();
	let accounts: string[] = [];
	if (event.startsWith("transactions/")) {
		accounts = allLinks(db)
			.filter(
				(l) => l.item_id === itemId && (typeof body.accountId !== "string" || l.pluggy_account_id === body.accountId),
			)
			.map((l) => l.pluggy_account_id);
		if (!autoSync) state.pending = [...new Set([...state.pending, ...accounts])];
	}
	setSetting(db, WEBHOOK_KEY, state);
	return autoSync ? accounts : [];
}
