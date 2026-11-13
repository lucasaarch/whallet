import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { after, beforeEach, describe, test } from "node:test";
import { serve } from "@hono/node-server";
import type { PluggyTransaction } from "../src/pluggy.ts";
import { type FakeBank, fakeBank, fakePluggy } from "./fake-pluggy.ts";

process.env.WHALLET_TODAY = "2026-11-13";

const { actions } = await import("../src/actions.ts");
const { migrate, openDb } = await import("../src/db.ts");
const { autoSyncEnabled, createPluggy, pluggyFromEnv } = await import("../src/pluggy.ts");
const { runAction } = await import("../src/server.ts");

// Um Pluggy falso de verdade na rede (porta livre): o cliente é exercitado inteiro, do /auth à paginação.
let bank: FakeBank = fakeBank();
const server = serve({ fetch: (req) => fakePluggy(bank).fetch(req), port: 0 });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as { port: number };
after(() => server.close());

const client = (secret = bank.clientSecret) =>
	createPluggy({
		clientId: bank.clientId,
		clientSecret: secret,
		itemIds: bank.items.map((i) => i.id),
		baseUrl: `http://127.0.0.1:${port}`,
	});

type Ctx = Parameters<typeof runAction>[0];
let ctx: Ctx;
// biome-ignore lint/suspicious/noExplicitAny: resultado JSON livre nos testes
type Json = any;
const call = async (name: string, input: Record<string, unknown> = {}): Promise<Json> => {
	const action = actions.find((a) => a.name === name);
	assert.ok(action, `ação ${name}`);
	return runAction(ctx, action, input);
};

const PF = "pf-conta";
const PJ = "pj-conta";
const CARD = "pf-cartao";

/** Lançamento como o Pluggy manda; `amount` com o sinal do banco. */
const tx = (id: string, date: string, amount: number, extra: Partial<PluggyTransaction> = {}): PluggyTransaction => ({
	id,
	date: date.length === 10 ? `${date}T00:00:00.000Z` : date,
	amount,
	description: id,
	type: amount < 0 ? "CREDIT" : "DEBIT",
	status: "POSTED",
	...extra,
});
/** Na conta o valor vem positivo e o sentido está no tipo. */
const debit = (id: string, date: string, amount: number, extra: Partial<PluggyTransaction> = {}) =>
	tx(id, date, amount, { type: "DEBIT", ...extra });
const credit = (id: string, date: string, amount: number, extra: Partial<PluggyTransaction> = {}) =>
	tx(id, date, amount, { type: "CREDIT", ...extra });

const sync = (input: Record<string, unknown> = {}) => call("sync_bank", { dry_run: false, ...input });
const listed = async (filter: Record<string, unknown> = {}) => (await call("list_transactions", filter)).transactions;
const result = (r: Json, pluggyAccount: string) => r.accounts.find((a: Json) => a.pluggy_account === pluggyAccount);

beforeEach(async () => {
	bank = fakeBank({
		items: [
			{ id: "item-pf", status: "UPDATED", lastUpdatedAt: "2026-11-13T09:00:00.000Z", connector: { name: "Inter" } },
			{
				id: "item-pj",
				status: "UPDATED",
				lastUpdatedAt: "2026-11-13T09:00:00.000Z",
				connector: { name: "Inter Empresas" },
			},
		],
		accounts: [
			{
				id: PF,
				itemId: "item-pf",
				type: "BANK",
				name: "Conta Corrente",
				number: "0001/123-4",
				balance: 1000,
				taxNumber: "123.456.789-09",
			},
			{
				id: CARD,
				itemId: "item-pf",
				type: "CREDIT",
				name: "Inter Black",
				number: "1234",
				balance: 0,
				creditData: { creditLimit: 5000, availableCreditLimit: 5000, balanceDueDate: "2026-11-10T00:00:00.000Z" },
			},
			{
				id: PJ,
				itemId: "item-pj",
				type: "BANK",
				name: "Conta PJ",
				number: "0001/999-0",
				balance: 10000,
				taxNumber: "12.345.678/0001-90",
			},
		],
		transactions: { [PF]: [], [PJ]: [], [CARD]: [] },
		bills: { [CARD]: [{ id: "fatura-nov", dueDate: "2026-11-10T00:00:00.000Z" }] },
	});
	ctx = { db: openDb(":memory:"), ai: null, pluggy: client() };
	await call("create_account", { name: "Inter PF", scope: "pf", institution: "Inter", initial_balance: 1000 });
	await call("create_account", { name: "Inter PJ", scope: "pj", institution: "Inter", initial_balance: 10000 });
	// Fecha dia 3, vence dia 10: compra de 10/10 cai na fatura de novembro.
	await call("create_card", {
		name: "Cartão Inter",
		scope: "pf",
		closing_day: 3,
		due_day: 10,
		payment_account: "Inter PF",
	});
	await call("link_bank_account", { pluggy_account: PF, account: "Inter PF", sync_from: "2026-10-01" });
	await call("link_bank_account", { pluggy_account: PJ, account: "Inter PJ", sync_from: "2026-10-01" });
	await call("link_bank_account", { pluggy_account: CARD, card: "Cartão Inter", sync_from: "2026-10-01" });
});

describe("cliente do Pluggy", () => {
	test("autentica uma vez, renova a chave vencida e pagina", async () => {
		bank.pageSize = 2;
		bank.transactions[PF] = [1, 2, 3, 4, 5].map((n) => debit(`t${n}`, "2026-11-01", n));
		const before = bank.authCalls;
		const api = client();
		assert.equal((await api.accounts("item-pf")).length, 2);
		assert.equal((await api.transactions(PF, "2026-10-01")).length, 5);
		assert.equal(bank.authCalls, before + 1);
		bank.apiKey = null; // venceu
		assert.equal((await api.item("item-pf")).connector?.name, "Inter");
		assert.equal(bank.authCalls, before + 2);
	});

	test("erro não vaza o segredo nem a chave", async () => {
		await assert.rejects(client("segredo-errado").accounts("item-pf"), (error: Error) => {
			assert.match(error.message, /recusou as credenciais/);
			assert.doesNotMatch(error.message, /segredo/);
			return true;
		});
		await assert.rejects(client().item("nao-existe"), (error: Error) => {
			assert.match(error.message, /404/);
			assert.doesNotMatch(error.message, /chave-\d|segredo/);
			return true;
		});
	});

	test("envs: sem credenciais fica desligado; sync automático só com true", () => {
		assert.equal(pluggyFromEnv({ PLUGGY_CLIENT_ID: "a" }), null);
		const api = pluggyFromEnv({ PLUGGY_CLIENT_ID: "a", PLUGGY_CLIENT_SECRET: "b", PLUGGY_ITEM_IDS: " um, dois ," });
		assert.deepEqual(api?.itemIds, ["um", "dois"]);
		assert.equal(autoSyncEnabled({}), false);
		assert.equal(autoSyncEnabled({ PLUGGY_AUTO_SYNC: "1" }), false);
		assert.equal(autoSyncEnabled({ PLUGGY_AUTO_SYNC: "true" }), true);
	});

	test("rede fora vira erro em português", async () => {
		const api = createPluggy({ clientId: "a", clientSecret: "b", itemIds: [], baseUrl: "http://127.0.0.1:1" });
		await assert.rejects(api.accounts("x"), /Não consegui falar com o Pluggy/);
	});
});

describe("vínculos", () => {
	test("sem credenciais: não configurado, e as ações explicam", async () => {
		ctx = { ...ctx, pluggy: null };
		const status = await call("bank_status");
		assert.equal(status.configured, false);
		assert.equal(status.links.length, 3);
		await assert.rejects(call("sync_bank"), /PLUGGY_CLIENT_ID/);
		// desvincular não depende do banco
		assert.equal((await call("link_bank_account", { pluggy_account: PF, account: null })).unlinked, true);
	});

	test("bank_status: items, contas, vínculo, sugestão e saldo banco × Whallet", async () => {
		await call("link_bank_account", { pluggy_account: PJ, account: null });
		ctx = {
			...ctx,
			pluggy: createPluggy({
				clientId: bank.clientId,
				clientSecret: bank.clientSecret,
				itemIds: ["item-pf", "item-pj", "sumiu"],
				baseUrl: `http://127.0.0.1:${port}`,
			}),
		};
		bank.accounts[0].balance = 900;
		const status = await call("bank_status");
		assert.equal(status.configured, true);
		assert.deepEqual(
			status.items.map((i: Json) => [i.id, i.bank, i.status]),
			[
				["item-pf", "Inter", "UPDATED"],
				["item-pj", "Inter Empresas", "UPDATED"],
				["sumiu", null, "ERROR"],
			],
		);
		const pf = status.accounts.find((a: Json) => a.pluggy_account === PF);
		assert.equal(pf.link.account, "Inter PF");
		assert.deepEqual(pf.check, { bank: 900, whallet: 1000, difference: -100 });
		const pj = status.accounts.find((a: Json) => a.pluggy_account === PJ);
		assert.equal(pj.link, null);
		assert.equal(pj.suggestion, "Inter PJ"); // CNPJ → conta PJ
		const card = status.accounts.find((a: Json) => a.pluggy_account === CARD);
		assert.equal(card.link.card, "Cartão Inter");
		assert.equal(card.credit_limit, 5000);
	});

	test("valida o tipo, exige data inicial e não vincula a mesma conta duas vezes", async () => {
		await call("link_bank_account", { pluggy_account: PJ, account: null });
		await assert.rejects(
			call("link_bank_account", { pluggy_account: PJ, card: "Cartão Inter", sync_from: "2026-10-01" }),
			/só se vincula a uma conta/,
		);
		await assert.rejects(call("link_bank_account", { pluggy_account: PJ, account: "Inter PJ" }), /sync_from/);
		await assert.rejects(
			call("link_bank_account", { pluggy_account: PJ, account: "Inter PF", sync_from: "2026-10-01" }),
			/já está vinculado/,
		);
		await assert.rejects(
			call("link_bank_account", { pluggy_account: "outra", account: "Inter PJ", sync_from: "2026-10-01" }),
			/não encontrada no Pluggy/,
		);
		const link = await call("link_bank_account", { pluggy_account: PJ, account: "Inter PJ", sync_from: "2026-11-01" });
		assert.equal(link.sync_from, "2026-11-01");
	});
});

describe("sync_bank", () => {
	test("dry_run é o padrão e não grava; a importação grava o mesmo; rodar de novo não duplica", async () => {
		bank.transactions[PF] = [
			debit("mercado", "2026-11-02", 50, { category: "Groceries", paymentData: { receiver: { name: "Mercado Bom" } } }),
			credit("pix", "2026-11-03", 200, { paymentData: { payer: { name: "Fulano" } } }),
			// 02h UTC ainda é dia 4 em São Paulo; valor negativo com tipo DEBIT também é saída
			debit("tarifa", "2026-11-05T02:00:00.000Z", -10, { operationType: "TARIFA_SERVICOS_AVULSOS" }),
			debit("agendado", "2026-11-20", 30, { status: "PENDING" }),
			debit("antigo", "2026-09-15", 99),
		];
		bank.accounts[0].balance = 1140;

		const preview = await call("sync_bank", { from: "2026-01-01" });
		assert.equal(preview.dry_run, true);
		assert.deepEqual(preview.totals, {
			create: 3,
			link: 0,
			update: 0,
			transfers: 0,
			card_payments: 0,
			needs_review: 0,
			skipped: 1,
			vanished: 0,
		});
		assert.equal(result(preview, PF).from, "2026-10-01"); // nunca antes do sync_from
		assert.deepEqual(result(preview, PF).balance, { bank: 1140, whallet: 1140, difference: 0 });
		assert.equal((await listed()).length, 0);
		assert.equal((await call("bank_status")).accounts[0].link.last_synced_at, null);

		const real = await sync();
		assert.deepEqual(real.accounts, preview.accounts);
		const rows = await listed();
		assert.deepEqual(
			rows.map((r: Json) => [r.date, r.type, r.amount, r.category, r.counterparty, r.status, r.source]),
			[
				["2026-11-04", "expense", 10, "Tarifas bancárias", null, "paid", "bank"],
				["2026-11-03", "income", 200, "Outras receitas", "Fulano", "paid", "bank"],
				["2026-11-02", "expense", 50, "Mercado", "Mercado Bom", "paid", "bank"],
			],
		);
		assert.match(result(real, PF).skipped[0].reason, /pendente/);
		assert.ok((await call("bank_status")).accounts[0].link.last_synced_at);

		const again = await sync();
		assert.equal(again.totals.create, 0);
		assert.equal(result(again, PF).unchanged, 3);
		assert.equal((await listed()).length, 3);
	});

	test("casa com lançamento manual e com recorrência pendente, sem duplicar", async () => {
		const [manual] = await call("create_transaction", {
			type: "expense",
			amount: 50,
			date: "2026-11-01",
			account: "Inter PF",
			description: "Compra do mês",
			category: "Mercado",
		});
		// mesmo valor, longe demais: não casa
		await call("create_transaction", {
			type: "expense",
			amount: 50,
			date: "2026-10-20",
			account: "Inter PF",
			description: "Outra coisa",
		});
		const { generated_this_month } = await call("create_recurring", {
			type: "expense",
			amount: 100,
			day_of_month: 10,
			account: "Inter PF",
			description: "Internet",
			category: "Contas da casa",
		});
		assert.equal(generated_this_month[0].status, "pending");
		bank.transactions[PF] = [
			debit("b-mercado", "2026-11-02", 50, { description: "PIX MERCADO BOM" }),
			debit("b-net", "2026-11-11", 104.9, { description: "CLARO NET" }),
		];

		const r = result(await sync(), PF);
		assert.equal(r.create.length, 0);
		assert.deepEqual(
			r.link.map((l: Json) => [l.id, l.by, l.amount, l.matched.amount]),
			[
				[manual.id, "manual", 50, 50],
				[generated_this_month[0].id, "recurring", 104.9, 100],
			],
		);
		const rows = await listed({ from: "2026-11-01" });
		assert.deepEqual(
			rows.map((x: Json) => [x.date, x.description, x.amount, x.category, x.status, x.source]),
			[
				["2026-11-11", "Internet", 104.9, "Contas da casa", "paid", "recurring"],
				["2026-11-02", "Compra do mês", 50, "Mercado", "paid", "manual"],
			],
		);
		const again = result(await sync(), PF);
		assert.equal(again.link.length + again.create.length + again.update.length, 0);
		assert.equal((await listed()).length, 3);

		// valor exato numa linha de recorrência: a prévia diz que casou com a recorrência, não com um manual
		const stream = await call("create_recurring", {
			type: "expense",
			amount: 30,
			day_of_month: 12,
			account: "Inter PF",
			description: "Streaming",
		});
		bank.transactions[PF].push(debit("b-stream", "2026-11-12", 30, { description: "NETFLIX.COM" }));
		assert.deepEqual(
			result(await sync(), PF).link.map((l: Json) => [l.id, l.by]),
			[[stream.generated_this_month[0].id, "recurring"]],
		);
	});

	test("cartão: uma linha por parcela, fatura pelo bill ou pela compra + n−1 meses, estorno abate, pagamento pula", async () => {
		const parcel = (n: number, extra: Partial<PluggyTransaction> = {}) =>
			tx(`loja-${n}`, "2026-10-10", 100, {
				description: `LOJA ${n}/3`,
				category: "Electronics",
				creditCardMetadata: { installmentNumber: n, totalInstallments: 3, purchaseDate: "2026-10-10T15:00:00.000Z" },
				...extra,
			});
		bank.bills[CARD].push({ id: "fatura-dez", dueDate: "2026-12-10T00:00:00.000Z" });
		bank.transactions[CARD] = [
			parcel(1),
			parcel(2, { status: "PENDING" }),
			parcel(3, { status: "PENDING" }),
			// pela regra do cartão cairia em novembro; o banco diz que é a de dezembro
			tx("uber", "2026-11-01", 40, { category: "Taxi and ride-hailing", creditCardMetadata: { billId: "fatura-dez" } }),
			tx("estorno", "2026-11-02", -15, { operationType: "ESTORNO", description: "ESTORNO LOJA" }),
			tx("pagamento", "2026-10-10", -300, { operationType: "PAGAMENTO_FATURA", description: "PAGAMENTO RECEBIDO" }),
		];
		const r = result(await sync(), CARD);
		assert.match(r.skipped[0].reason, /pagamento de fatura/);
		const rows = (await listed({ card: "Cartão Inter" })).reverse();
		assert.deepEqual(
			rows.map((x: Json) => [x.date, x.type, x.amount, x.invoice_month, x.installment, x.category, x.group_id]),
			[
				["2026-10-10", "expense", 100, "2026-11", "1/3", "Equipamentos", null],
				["2026-11-01", "expense", 40, "2026-12", null, "Transporte", null],
				["2026-11-02", "income", 15, "2026-11", null, "Reembolso", null],
				["2026-11-10", "expense", 100, "2026-12", "2/3", "Equipamentos", null],
				["2026-12-10", "expense", 100, "2027-01", "3/3", "Equipamentos", null],
			],
		);
		const invoices = await call("get_card_invoices", { card: "Cartão Inter" });
		assert.deepEqual(
			invoices.map((i: Json) => [i.month, i.total]),
			[
				["2026-11", 85],
				["2026-12", 140],
				["2027-01", 100],
			],
		);
		// limite usado no banco × faturas em aberto no Whallet
		assert.deepEqual(r.balance, { bank: 0, whallet: 325, difference: -325 });
	});

	test("parcelado lançado à mão casa parcela a parcela", async () => {
		await call("create_transaction", {
			type: "expense",
			amount: 100,
			date: "2026-10-10",
			card: "Cartão Inter",
			installments: 3,
			description: "Fone",
		});
		bank.transactions[CARD] = [1, 2, 3].map((n) =>
			// o Whallet pôs 33,34 na 1ª; o banco pôs na última
			tx(`fone-${n}`, "2026-10-10", n === 3 ? 33.34 : 33.33, {
				status: n === 1 ? "POSTED" : "PENDING",
				creditCardMetadata: { installmentNumber: n, totalInstallments: 3, purchaseDate: "2026-10-10T00:00:00.000Z" },
			}),
		);
		const r = result(await sync(), CARD);
		assert.equal(r.link.length, 3);
		assert.equal(r.create.length, 0);
		const rows = (await listed({ card: "Cartão Inter" })).reverse();
		assert.deepEqual(
			rows.map((x: Json) => [x.installment, x.amount, x.invoice_month]),
			[
				["1/3", 33.33, "2026-11"],
				["2/3", 33.33, "2026-12"],
				["3/3", 33.34, "2027-01"],
			],
		);
	});

	test("pagamento de fatura vira card_payment (nunca despesa); sem cartão do escopo vai para revisão", async () => {
		bank.transactions[CARD] = [tx("compra", "2026-10-10", 85)];
		bank.transactions[PF] = [debit("pag-pf", "2026-11-10", 85, { description: "PAGAMENTO FATURA CARTAO INTER" })];
		bank.transactions[PJ] = [
			debit("pag-pj", "2026-11-10", 300, { operationType: "PAGAMENTO_FATURA", description: "PGTO CARTAO" }),
			// "fatura" de telefone não é cartão
			debit("vivo", "2026-11-09", 120, { description: "FATURA VIVO", category: "Mobile" }),
		];
		const r = await sync();
		assert.deepEqual(result(r, PF).card_payments, [
			{
				date: "2026-11-10",
				description: "PAGAMENTO FATURA CARTAO INTER",
				amount: 85,
				card: "Cartão Inter",
				invoice_month: "2026-11",
			},
		]);
		const [invoice] = await call("get_card_invoices", { card: "Cartão Inter" });
		assert.equal(invoice.remaining, 0);
		assert.equal(invoice.status, "paid");
		const [payment] = await listed({ type: "card_payment" });
		assert.deepEqual(
			[payment.account, payment.card, payment.amount, payment.source],
			["Inter PF", "Cartão Inter", 85, "bank"],
		);

		assert.equal(result(r, PJ).needs_review.length, 1);
		assert.match(result(r, PJ).needs_review[0].reason, /nenhum cartão PJ/);
		const pj = await listed({ account: "Inter PJ" });
		assert.deepEqual(
			pj.map((x: Json) => [x.description, x.type, x.category]),
			[["FATURA VIVO", "expense", "Contas da casa"]],
		);
		assert.equal((await sync()).totals.card_payments, 0);
		assert.equal((await listed({ type: "card_payment" })).length, 1);
	});

	test("transferência PJ → PF vira transferência do ledger, sem categoria e para revisão", async () => {
		bank.transactions[PJ] = [
			debit("pj-out", "2026-11-05", 3000, { description: "PIX ENVIADO LUCAS" }),
			credit("pj-in", "2026-11-07", 500),
		];
		bank.transactions[PF] = [
			credit("pf-in", "2026-11-06", 3000, { description: "PIX RECEBIDO EMPRESA" }),
			debit("pf-out", "2026-11-07", 500),
		];

		const preview = await call("sync_bank");
		assert.equal(preview.totals.transfers, 2);
		assert.equal(preview.totals.create, 0);
		assert.equal(result(preview, PJ).needs_review[0].ids, undefined); // ainda não existe

		const r = await sync();
		assert.deepEqual(result(r, PJ).transfers, [
			{ date: "2026-11-05", description: "PIX ENVIADO LUCAS", amount: 3000, from: "Inter PJ", to: "Inter PF" },
		]);
		assert.equal(result(r, PF).transfers[0].to, "Inter PJ"); // PF → PJ: aporte, sem revisão
		const review = [...result(r, PJ).needs_review, ...result(r, PF).needs_review];
		assert.equal(review.length, 1);
		assert.deepEqual(review[0].suggestions, ["Distribuição de lucros", "Pró-labore"]);
		const legs = (await listed({ from: "2026-11-05", to: "2026-11-06" })).reverse();
		assert.deepEqual(
			legs.map((x: Json) => [x.type, x.date, x.account, x.description, x.category, x.status]),
			[
				["transfer_out", "2026-11-05", "Inter PJ", "PIX ENVIADO LUCAS", null, "paid"],
				["transfer_in", "2026-11-06", "Inter PF", "PIX RECEBIDO EMPRESA", null, "paid"],
			],
		);
		assert.equal(legs[0].group_id, legs[1].group_id);
		assert.deepEqual(review[0].ids, [legs[0].id, legs[1].id]);
		// não entra em receita nem despesa
		const summary = await call("monthly_summary", { month: "2026-11" });
		assert.equal(summary.income + summary.expenses, 0);

		// continua em revisão até o dono dizer o que é
		assert.equal((await sync()).totals.needs_review, 1);
		for (const id of review[0].ids) await call("update_transaction", { id, category: "Distribuição de lucros" });
		const done = await sync();
		assert.equal(done.totals.needs_review, 0);
		assert.equal(done.totals.transfers + done.totals.create, 0);
	});

	test("sincronizando só uma conta, a outra perna da transferência ainda é achada", async () => {
		bank.transactions[PJ] = [debit("pj-out", "2026-11-05", 3000)];
		bank.transactions[PF] = [credit("pf-in", "2026-11-05", 3000)];
		const r = await sync({ pluggy_account: PF });
		assert.equal(r.accounts.length, 1);
		assert.equal(r.totals.transfers, 1);
		assert.equal((await listed()).length, 2);
		assert.equal((await sync()).totals.create, 0);
		assert.equal((await listed()).length, 2);
	});

	test("aplicação e resgate vão para revisão; rendimento entra como receita", async () => {
		await call("create_account", { name: "CDB", scope: "pf", kind: "investment" });
		bank.transactions[PF] = [
			debit("aplic", "2026-11-03", 500, { description: "APLICACAO CDB INTER" }),
			credit("resgate", "2026-11-08", 200, { operationType: "RESGATE_APLIC_FINANCEIRA" }),
			credit("rend", "2026-11-09", 2.35, { operationType: "RENDIMENTO_APLIC_FINANCEIRA", description: "RENDIMENTO" }),
		];
		const r = result(await sync(), PF);
		assert.deepEqual(
			r.needs_review.map((n: Json) => [n.description, n.direction, /não é despesa nem receita/.test(n.reason)]),
			[
				["APLICACAO CDB INTER", "out", true],
				["resgate", "in", true],
			],
		);
		assert.deepEqual(
			(await listed()).map((x: Json) => [x.type, x.amount, x.category]),
			[["income", 2.35, "Rendimentos"]],
		);
		// o dono lança a aplicação como transferência: o próximo sync casa com ela e ela sai da revisão
		await call("create_transfer", { from: "Inter PF", to: "CDB", amount: 500, date: "2026-11-03" });
		const next = result(await sync(), PF);
		assert.equal(next.link.length, 1);
		assert.deepEqual(
			next.needs_review.map((n: Json) => n.description),
			["resgate"],
		);
	});

	test("segunda execução: atualiza o que o banco mudou, lista o que sumiu e não apaga nada", async () => {
		bank.transactions[PF] = [
			debit("a", "2026-11-02", 50, { description: "PADARIA" }),
			debit("b", "2026-11-06", 20),
			debit("c", "2026-11-07", 7),
		];
		await sync();
		const rows = await listed();
		const a = rows.find((x: Json) => x.amount === 50);
		const c = rows.find((x: Json) => x.amount === 7);
		await call("update_transaction", { id: a.id, description: "Pão da semana", category: "Alimentação" });
		bank.transactions[PF] = [
			debit("a", "2026-11-03", 55, { description: "PADARIA DO ZE" }),
			debit("c", "2026-11-07", 7),
		];

		const preview = await call("sync_bank");
		assert.deepEqual(result(preview, PF).update, [
			{
				id: a.id,
				date: "2026-11-03",
				description: "PADARIA DO ZE",
				amount: 55,
				changes: ["valor R$ 50,00 → R$ 55,00", "data 2026-11-02 → 2026-11-03", "descrição"],
			},
		]);
		assert.deepEqual(
			result(preview, PF).vanished.map((v: Json) => [v.description, v.amount]),
			[["b", 20]],
		);
		assert.equal(result(preview, PF).unchanged, 1);
		assert.equal((await listed()).find((x: Json) => x.id === a.id).amount, 50); // dry_run

		await sync();
		const after = await listed();
		assert.equal(after.length, 3); // o sumido continua lá
		const updated = after.find((x: Json) => x.id === a.id);
		// valor e data do banco; descrição e categoria que o dono editou ficam
		assert.deepEqual(
			[updated.amount, updated.date, updated.description, updated.category],
			[55, "2026-11-03", "Pão da semana", "Alimentação"],
		);
		assert.equal(after.find((x: Json) => x.id === c.id).amount, 7);
		const third = result(await sync(), PF);
		assert.equal(third.update.length, 0);
		assert.equal(third.vanished.length, 1);
	});

	test("pendente do cartão que o banco confirma com outro id não duplica", async () => {
		bank.transactions[CARD] = [tx("pendente-1", "2026-11-08", 70, { status: "PENDING", description: "POSTO" })];
		await sync();
		bank.transactions[CARD] = [tx("confirmado-9", "2026-11-08", 70, { description: "POSTO SHELL" })];
		const r = result(await sync(), CARD);
		assert.equal(r.create.length + r.vanished.length, 0);
		assert.deepEqual(r.update[0].changes, ["o banco trocou o id do lançamento", "descrição", "confirmado pelo banco"]);
		const rows = await listed();
		assert.deepEqual(
			rows.map((x: Json) => [x.description, x.amount]),
			[["POSTO SHELL", 70]],
		);
		assert.equal(result(await sync(), CARD).unchanged, 1);
	});
});

describe("migração", () => {
	test("banco no formato antigo ganha external_id, source bank e bank_links sem perder nada", () => {
		const db = new DatabaseSync(":memory:");
		migrate(db, 3);
		db.exec(`
			INSERT INTO accounts (id, name, scope, kind) VALUES (1, 'Conta', 'pf', 'checking');
			INSERT INTO cards (id, name, scope, closing_day, due_day) VALUES (1, 'Cartão', 'pf', 3, 10);
			INSERT INTO recurring (id, type, description, amount, scope, account_id, day_of_month, start_month)
				VALUES (1, 'expense', 'Internet', 10000, 'pf', 1, 10, '2026-01');
			INSERT INTO transactions (id, type, date, description, amount, scope, account_id, recurring_id, status, source, notes, created_at)
				VALUES (7, 'expense', '2026-11-10', 'Internet', 10000, 'pf', 1, 1, 'pending', 'recurring', 'nota', '2026-11-01 00:00:00');
			INSERT INTO transactions (id, type, date, description, amount, scope, card_id, invoice_month, installment_number, installment_total, group_id)
				VALUES (9, 'expense', '2026-10-10', 'Fone', 3334, 'pf', 1, '2026-11', 1, 3, 'grupo');
		`);
		const before = db.prepare("SELECT * FROM transactions ORDER BY id").all();
		assert.throws(() => db.exec("UPDATE transactions SET source = 'bank' WHERE id = 9"), /constraint/i);

		migrate(db);
		assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 4);
		const rows = db.prepare("SELECT * FROM transactions ORDER BY id").all();
		assert.deepEqual(
			rows.map((r) => ({ ...r })),
			before.map((r) => ({ ...r, external_id: null, external_seen: null })),
		);
		db.exec("UPDATE transactions SET source = 'bank', external_id = 'x' WHERE id = 9");
		// os índices voltaram: um id do banco por lançamento e uma recorrência por mês
		assert.throws(() => db.exec("UPDATE transactions SET external_id = 'x' WHERE id = 7"), /UNIQUE/);
		assert.throws(
			() =>
				db.exec(
					"INSERT INTO transactions (type, date, description, amount, scope, account_id, recurring_id) VALUES ('expense', '2026-11-20', 'x', 1, 'pf', 1, 1)",
				),
			/UNIQUE/,
		);
		const indexes = (
			db
				.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'transactions' ORDER BY name")
				.all() as { name: string }[]
		).map((i) => i.name);
		assert.deepEqual(indexes, [
			"transactions_date",
			"transactions_external",
			"transactions_group",
			"transactions_invoice",
			"transactions_recurring_month",
		]);
		// vínculo: conta OU cartão, e o tipo tem de bater
		db.exec(
			"INSERT INTO bank_links (pluggy_account_id, item_id, name, type, account_id, sync_from) VALUES ('a', 'i', 'Conta', 'BANK', 1, '2026-10-01')",
		);
		assert.throws(
			() =>
				db.exec(
					"INSERT INTO bank_links (pluggy_account_id, item_id, name, type, account_id, sync_from) VALUES ('b', 'i', 'Cartão', 'CREDIT', 1, '2026-10-01')",
				),
			/constraint/i,
		);
		assert.throws(
			() =>
				db.exec(
					"INSERT INTO bank_links (pluggy_account_id, item_id, name, type, account_id, card_id, sync_from) VALUES ('c', 'i', 'x', 'BANK', 1, 1, '2026-10-01')",
				),
			/constraint/i,
		);
		// recorrência apagada continua soltando o lançamento (ON DELETE SET NULL)
		db.exec("PRAGMA foreign_keys = ON; DELETE FROM recurring WHERE id = 1");
		assert.equal(
			(db.prepare("SELECT recurring_id FROM transactions WHERE id = 7").get() as { recurring_id: number | null })
				.recurring_id,
			null,
		);
	});
});
