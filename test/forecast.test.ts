import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

process.env.WHALLET_TODAY = "2026-11-13";

const { actions } = await import("../src/actions.ts");
const { openDb } = await import("../src/db.ts");
const { runAction } = await import("../src/server.ts");

type Ctx = Parameters<typeof runAction>[0];
let ctx: Ctx;
// biome-ignore lint/suspicious/noExplicitAny: resultado JSON livre nos testes
type Json = any;
const call = async (name: string, input: Record<string, unknown> = {}): Promise<Json> => {
	const action = actions.find((a) => a.name === name);
	assert.ok(action, `ação ${name}`);
	return runAction(ctx, action, input);
};
const forecast = (month: string, scope = "all") => call("month_forecast", { month, scope });
const names = (xs: Json[]) => xs.map((x) => x.description);
const recurring = (input: Json) => call("create_recurring", { type: "expense", ...input });

beforeEach(async () => {
	ctx = { db: openDb(":memory:"), ai: null, pluggy: null };
	await call("create_account", { name: "PJ", scope: "pj", initial_balance: 10000 });
	await call("create_account", { name: "PF", scope: "pf", initial_balance: 1000 });
	await call("create_account", { name: "Inv", scope: "pf", kind: "investment", initial_balance: 500 });
	await call("create_card", { name: "Roxo", scope: "pf", closing_day: 5, due_day: 12, payment_account: "PF" });
	await call("create_card", { name: "CartPJ", scope: "pj", closing_day: 25, due_day: 5, payment_account: "PJ" });
});

/** Cenário rico: histórico de avulsos, pendentes, parcelas, transferências e recorrências em conta e cartão. */
async function seed() {
	const spend = (date: string, amount: number, extra: Json) =>
		call("create_transaction", { type: "expense", amount, date, description: "x", ...extra });
	for (const [d, a, c] of [
		["2026-08-10", 300, "Alimentação"],
		["2026-09-12", 500, "Alimentação"],
		["2026-10-03", 200, "Transporte"],
	] as const) {
		await spend(d, a, { account: "PF", category: c, description: "avulso" });
	}
	await call("create_transaction", {
		type: "income",
		amount: 800,
		date: "2026-10-05",
		account: "PJ",
		description: "freela",
	});
	await spend("2026-11-02", 90, { account: "PF", description: "mercado" });
	await spend("2026-11-20", 1200, { account: "PF", description: "futuro pend" });
	await spend("2026-11-01", 400, { account: "PF", status: "pending", description: "atrasada" });
	await spend("2026-12-15", 900, { account: "PJ", description: "dez pend" });
	await spend("2026-10-20", 600, { card: "Roxo", installments: 3, description: "tv" });
	await spend("2026-11-08", 80, { card: "CartPJ", description: "cartpj" });
	await call("create_transfer", { from: "PJ", to: "PF", amount: 500, date: "2026-11-25" });
	await call("create_transfer", { from: "PJ", to: "PF", amount: 700, date: "2026-12-10", category: "Pró-labore" });
	await recurring({
		type: "income",
		amount: 4000,
		day_of_month: 20,
		account: "PJ",
		description: "Mindtech",
		start_month: "2026-12",
	});
	await recurring({
		amount: 1500,
		day_of_month: 8,
		account: "PF",
		description: "Faculdade",
		start_month: "2027-02",
		category: "Educação",
	});
	await recurring({ amount: 50, day_of_month: 20, card: "Roxo", description: "Spotify" });
	await recurring({ amount: 30, day_of_month: 28, card: "Roxo", description: "Nuvem", start_month: "2026-12" });
	await recurring({ amount: 99, day_of_month: 3, card: "CartPJ", description: "SaaS", start_month: "2026-12" });
	await recurring({
		amount: 300,
		day_of_month: 15,
		account: "PF",
		frequency: "yearly",
		month_of_year: 3,
		description: "IPVA",
	});
}

describe("previsão do mês", () => {
	test("a projeção de caixa dá os mesmos números de antes da previsão item a item", async () => {
		await seed();
		// Saldos gerados pela cashflow_projection anterior ao refactor, no mesmo cenário (14 meses). PF e consolidado:
		// −200 desde que o resto do mês corrente gasta no ritmo da média (333,33 × 18/30) mesmo com o mês acima dela.
		const expected: Record<string, number[]> = {
			all: [
				8870, 11573.33, 15127.67, 17382, 19336.33, 21590.67, 23845, 26099.33, 28353.67, 30608, 32862.33, 35116.67,
				37371, 39625.33,
			],
			pf: [
				-1590, -1473.33, -2086.67, -4000, -6213.33, -8126.67, -10040, -11953.33, -13866.67, -15780, -17693.33,
				-19606.67, -21520, -23433.33,
			],
			pj: [
				10460, 13046.67, 17214.33, 21382, 25549.67, 29717.33, 33885, 38052.67, 42220.33, 46388, 50555.67, 54723.33,
				58891, 63058.67,
			],
		};
		for (const [scope, balances] of Object.entries(expected)) {
			const p = await call("cashflow_projection", { months: 14, scope });
			assert.deepEqual(
				p.months.map((m: Json) => m.projected_balance),
				balances,
				scope,
			);
		}
	});

	test("totais e saldo previsto batem com a cashflow_projection em todos os meses e escopos", async () => {
		await seed();
		const open = (xs: Json[]) => xs.filter((x) => x.status !== "paid").reduce((s, x) => s + x.amount, 0);
		const close = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.011, `${what}: ${a} ≠ ${b}`);
		for (const scope of ["all", "pf", "pj"]) {
			const p = await call("cashflow_projection", { months: 14, scope });
			for (const m of p.months) {
				const f = await forecast(m.month, scope);
				const { inflow, outflow } = f.totals;
				const tag = `${scope} ${m.month}`;
				const cards = f.card_invoices.reduce((s: number, i: Json) => s + i.remaining, 0);
				close(open(f.income) + f.variable_estimate.income, m.inflow.total, `${tag} entradas`);
				close(open(f.expenses) + cards + f.variable_estimate.expenses, m.outflow.total, `${tag} saídas`);
				close(inflow.upcoming + inflow.estimate, m.inflow.total, `${tag} entradas a realizar`);
				close(outflow.upcoming + outflow.estimate, m.outflow.total, `${tag} saídas a realizar`);
				assert.equal(f.totals.projected_balance, m.projected_balance, `${tag} saldo`);
			}
		}
	});

	test("recorrência de receita que começa em mês futuro aparece só a partir dele", async () => {
		await recurring({
			type: "income",
			amount: 6000,
			day_of_month: 5,
			account: "PJ",
			description: "Mindtech",
			start_month: "2027-01",
		});
		assert.deepEqual((await forecast("2026-12")).income, []);
		const jan = await forecast("2027-01");
		assert.deepEqual(names(jan.income), ["Mindtech"]);
		assert.equal(jan.income[0].status, "forecast");
		assert.equal(jan.income[0].date, "2027-01-05");
		assert.equal(jan.income[0].amount, 6000);
		assert.ok(jan.income[0].recurring_id);
		assert.equal(jan.totals.inflow.upcoming, 6000);
		assert.equal((await forecast("2027-02")).income.length, 1);
	});

	test("despesa recorrente no cartão aparece na fatura do mês certo", async () => {
		await recurring({
			amount: 50,
			day_of_month: 20,
			card: "Roxo",
			description: "Spotify",
			category: "Assinaturas",
			start_month: "2027-01",
		});
		assert.deepEqual((await forecast("2026-12")).card_invoices, []);
		// a compra de 20/01 fecha em 05/02 e vence em 12/02
		assert.deepEqual((await forecast("2027-01")).card_invoices, []);
		const feb = await forecast("2027-02");
		assert.equal(feb.card_invoices.length, 1);
		const [inv] = feb.card_invoices;
		assert.equal(inv.card, "Roxo");
		assert.equal(inv.due_date, "2027-02-12");
		assert.equal(inv.total, 50);
		assert.equal(inv.remaining, 50);
		assert.equal(inv.items[0].status, "forecast");
		assert.equal(inv.items[0].date, "2027-01-20");
		assert.equal(feb.totals.outflow.upcoming, 50);
	});

	test("parcelas e compras já lançadas ficam na fatura, com n/total", async () => {
		await call("create_transaction", {
			type: "expense",
			amount: 600,
			date: "2026-11-20",
			card: "Roxo",
			installments: 3,
			description: "TV",
		});
		const dec = (await forecast("2026-12")).card_invoices[0];
		assert.equal(dec.items[0].installment, "1/3");
		assert.equal(dec.total, 200);
		assert.equal((await forecast("2027-02")).card_invoices[0].items[0].installment, "3/3");
	});

	test("lançamento pendente futuro aparece, e pagamento de fatura não vira despesa duplicada", async () => {
		await call("create_transaction", {
			type: "expense",
			amount: 900,
			date: "2026-12-15",
			account: "PJ",
			description: "Dez pend",
		});
		const dec = await forecast("2026-12");
		assert.equal(dec.expenses[0].status, "pending");
		assert.ok(dec.expenses[0].id);
		await call("create_transaction", {
			type: "expense",
			amount: 300,
			date: "2026-11-02",
			card: "Roxo",
			description: "Compra",
		});
		await call("pay_card_invoice", { card: "Roxo", month: "2026-11", amount: 100, date: "2026-11-10" });
		const nov = await forecast("2026-11");
		assert.equal(nov.expenses.length, 0);
		assert.equal(nov.card_invoices[0].paid, 100);
		assert.equal(nov.card_invoices[0].remaining, 200);
		assert.equal(nov.totals.outflow.realized, 100);
		assert.equal(nov.totals.outflow.upcoming, 200);
	});

	test("recorrência já lançada aparece uma vez só (lançada), não também como prevista", async () => {
		await recurring({ amount: 2000, day_of_month: 10, account: "PF", description: "Aluguel", category: "Moradia" });
		const nov = await forecast("2026-11");
		assert.deepEqual(names(nov.expenses), ["Aluguel"]);
		assert.equal(nov.expenses[0].status, "pending");
		assert.ok(nov.expenses[0].id);
		const dec = await forecast("2026-12");
		assert.deepEqual(names(dec.expenses), ["Aluguel"]);
		assert.equal(dec.expenses[0].status, "forecast");
	});

	test("escopo PF/PJ filtra itens e faturas", async () => {
		await seed();
		const all = await forecast("2026-12");
		const pf = await forecast("2026-12", "pf");
		const pj = await forecast("2026-12", "pj");
		assert.ok(names(all.income).includes("Mindtech"));
		assert.ok(names(pj.income).includes("Mindtech"));
		assert.ok(!names(pf.income).includes("Mindtech"));
		assert.ok(pf.expenses.every((x: Json) => x.scope === "pf"));
		// a distribuição PJ → PF com categoria conta de cada lado no escopo, mas não no consolidado
		assert.deepEqual(names(pj.expenses), ["Transferência", "dez pend"]);
		assert.ok(!names(all.expenses).includes("Transferência"));
		assert.deepEqual(
			pf.card_invoices.map((i: Json) => i.card),
			["Roxo"],
		);
		assert.deepEqual(
			pj.card_invoices.map((i: Json) => i.card),
			["CartPJ"],
		);
	});

	test("mês passado só traz o realizado; além de 36 meses dá erro", async () => {
		await seed();
		const oct = await forecast("2026-10");
		assert.equal(oct.is_past, true);
		assert.equal(oct.variable_estimate, null);
		assert.equal(oct.totals.projected_balance, null);
		assert.equal(oct.totals.inflow.upcoming, 0);
		assert.ok(oct.expenses.every((x: Json) => x.status === "paid"));
		await forecast("2029-10");
		await assert.rejects(forecast("2029-11"), /36 meses/);
	});

	test("estimativa variável traz o aviso de histórico curto", async () => {
		await call("create_transaction", {
			type: "expense",
			amount: 100,
			date: "2026-10-03",
			account: "PF",
			description: "x",
		});
		const f = await forecast("2026-12");
		assert.match(f.variable_estimate.warning, /1 mês/);
		assert.equal(f.variable_estimate.expenses, 100);
	});
});
