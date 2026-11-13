import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

process.env.WHALLET_TODAY = "2026-11-13";

const { actions } = await import("../src/actions.ts");
const { openDb } = await import("../src/db.ts");
const { runAction } = await import("../src/server.ts");
const { invoiceMonth } = await import("../src/util.ts");

type Ctx = Parameters<typeof runAction>[0];
let ctx: Ctx;
// biome-ignore lint/suspicious/noExplicitAny: resultado JSON livre nos testes
type Json = any;
const call = async (name: string, input: Record<string, unknown> = {}): Promise<Json> => {
	const action = actions.find((a) => a.name === name);
	assert.ok(action, `ação ${name}`);
	return runAction(ctx, action, input);
};

beforeEach(async () => {
	ctx = { db: openDb(":memory:"), ai: null, pluggy: null };
	await call("create_account", {
		name: "Inter PJ",
		scope: "pj",
		initial_balance: 10000,
	});
	await call("create_account", {
		name: "Nubank PF",
		scope: "pf",
		initial_balance: 1000,
	});
	await call("create_account", {
		name: "Reserva",
		scope: "pf",
		kind: "savings",
		initial_balance: 3000,
		is_reserve: true,
	});
	await call("create_card", {
		name: "Roxinho",
		scope: "pf",
		closing_day: 5,
		due_day: 12,
		payment_account: "Nubank PF",
	});
});

describe("fatura do cartão", () => {
	test("compra no dia do fechamento vai para a fatura seguinte", () => {
		assert.equal(invoiceMonth("2026-11-04", 5, 12), "2026-11");
		assert.equal(invoiceMonth("2026-11-05", 5, 12), "2026-12");
		// vencimento antes do fechamento: vence no mês seguinte ao fechamento
		assert.equal(invoiceMonth("2026-11-20", 25, 5), "2026-12");
		assert.equal(invoiceMonth("2026-11-25", 25, 5), "2027-01");
		// fechamento dia 31 em fevereiro fecha no último dia
		assert.equal(invoiceMonth("2027-02-28", 31, 10), "2027-04");
	});

	test("parcelado divide o valor e cai em faturas seguidas", async () => {
		const rows = await call("create_transaction", {
			type: "expense",
			amount: 100,
			date: "2026-11-10",
			card: "Roxinho",
			installments: 3,
			description: "Fone",
			category: "Equipamentos",
		});
		assert.deepEqual(
			rows.map((r: { amount: number }) => r.amount),
			[33.34, 33.33, 33.33],
		);
		assert.deepEqual(
			rows.map((r: { invoice_month: string }) => r.invoice_month),
			["2026-12", "2027-01", "2027-02"],
		);
		assert.deepEqual(
			rows.map((r: { date: string }) => r.date),
			["2026-11-10", "2026-12-10", "2027-01-10"],
		);
	});

	test("pagar a fatura tira da conta sem contar despesa de novo", async () => {
		await call("create_transaction", {
			type: "expense",
			amount: 250,
			date: "2026-11-01",
			card: "Roxinho",
			description: "Mercado",
			category: "Mercado",
		});
		let [inv] = await call("get_card_invoices", {
			card: "Roxinho",
			month: "2026-11",
		});
		assert.equal(inv.remaining, 250);
		assert.equal(inv.due_date, "2026-11-12");
		const pf = () => call("list_accounts").then((a) => a.find((x: { name: string }) => x.name === "Nubank PF"));
		assert.equal((await pf()).balance, 1000);
		await call("pay_card_invoice", { card: "Roxinho", month: "2026-11" });
		[inv] = await call("get_card_invoices", {
			card: "Roxinho",
			month: "2026-11",
		});
		assert.equal(inv.status, "paid");
		assert.equal((await pf()).balance, 750);
		const s = await call("monthly_summary", { month: "2026-11" });
		assert.equal(s.expenses, 250);
	});

	test("reembolso abate a despesa em vez de virar receita", async () => {
		const tx = (type: string, amount: number, description: string, category: string) =>
			call("create_transaction", { type, amount, date: "2026-11-10", account: "Nubank PF", description, category });
		await tx("income", 5000, "Salário", "Salário");
		await tx("expense", 100, "Pizza com amigos", "Alimentação");
		await tx("income", 60, "Reembolso pizza", "Reembolso");
		const s = await call("monthly_summary", { month: "2026-11" });
		assert.equal(s.income, 5000);
		assert.equal(s.expenses, 40);
		assert.equal(s.result, 4960);
		assert.deepEqual(
			s.expenses_by_category.map((c: { category: string; total: number }) => [c.category, c.total]),
			[
				["Alimentação", 100],
				["Reembolso", -60],
			],
		);
		const d = await call("dre", { from_month: "2026-11", to_month: "2026-11" });
		assert.equal(d.total.net_result, 4960);
	});

	test("empréstimo e a devolução prevista se anulam, sem virar receita", async () => {
		for (const kind of ["income", "expense"]) {
			await call("create_category", { name: "Empréstimos", kind, dre_group: "other" });
		}
		const tx = (type: string, amount: number, date: string, status: string) =>
			call("create_transaction", {
				type,
				amount,
				date,
				status,
				account: "Nubank PF",
				description: "Mãe",
				category: "Empréstimos",
			});
		await tx("expense", 220, "2026-11-12", "paid");
		await tx("income", 220, "2026-11-20", "pending");
		const s = await call("monthly_summary", { month: "2026-11" });
		assert.equal(s.income, 0);
		assert.equal(s.expenses, 0);
		assert.deepEqual(
			s.expenses_by_category.map((c: { category: string; total: number }) => [c.category, c.total]),
			[["Empréstimos", 0]],
		);
	});
});

describe("PF × PJ e DRE", () => {
	test("pró-labore entra no DRE de cada lado e some no consolidado", async () => {
		await call("create_transaction", {
			type: "income",
			amount: 15000,
			date: "2026-11-05",
			account: "Inter PJ",
			description: "Nota cliente X",
			category: "Faturamento PJ",
		});
		await call("create_transaction", {
			type: "expense",
			amount: 900,
			date: "2026-11-06",
			account: "Inter PJ",
			description: "DAS",
			category: "Impostos",
		});
		await call("create_transfer", {
			from: "Inter PJ",
			to: "Nubank PF",
			amount: 3000,
			date: "2026-11-07",
			description: "Pró-labore",
			category: "Pró-labore",
		});
		const pj = await call("dre", {
			from_month: "2026-11",
			to_month: "2026-11",
			scope: "pj",
		});
		assert.equal(pj.total.gross_revenue, 15000);
		assert.equal(pj.total.deductions, 900);
		assert.equal(pj.total.net_result, 14100);
		assert.equal(pj.total.distributions, 3000);
		assert.equal(pj.total.retained_result, 11100);
		const pf = await call("dre", {
			from_month: "2026-11",
			to_month: "2026-11",
			scope: "pf",
		});
		assert.equal(pf.total.gross_revenue, 3000);
		const all = await call("dre", {
			from_month: "2026-11",
			to_month: "2026-11",
		});
		assert.equal(all.total.gross_revenue, 15000);
		assert.equal(all.total.distributions, 0);
		const accounts = await call("list_accounts");
		assert.equal(accounts.find((a: { name: string }) => a.name === "Inter PJ").balance, 10000 + 15000 - 900 - 3000);
	});

	test("categoria em transferência só vale entre PJ e PF", async () => {
		await assert.rejects(
			call("create_transfer", {
				from: "Nubank PF",
				to: "Reserva",
				amount: 10,
				category: "Pró-labore",
			}),
			/só vale entre PJ e PF/,
		);
	});

	test("lançamento sem conta nem cartão é recusado", async () => {
		await assert.rejects(
			call("create_transaction", {
				type: "expense",
				amount: 10,
				description: "x",
			}),
			/conta/,
		);
	});
});

describe("recorrências, projeção e reserva", () => {
	test("recorrência gera o pendente do mês uma vez só e entra na projeção", async () => {
		const res = await call("create_recurring", {
			type: "expense",
			amount: 2000,
			day_of_month: 10,
			account: "Nubank PF",
			description: "Aluguel",
			category: "Moradia",
		});
		assert.equal(res.generated_this_month.length, 1);
		assert.equal(res.generated_this_month[0].status, "pending");
		assert.equal(res.generated_this_month[0].nature, "fixed");
		assert.equal((await call("generate_recurring")).length, 0);
		const p = await call("cashflow_projection", { months: 3 });
		assert.equal(p.months[0].outflow.known, 2000);
		assert.equal(p.months[1].outflow.known, 2000);
		assert.equal(p.months[1].month, "2026-12");
		// pendente não mexe no saldo até ser pago
		const acc = () => call("list_accounts").then((a) => a.find((x: { name: string }) => x.name === "Nubank PF"));
		assert.equal((await acc()).balance, 1000);
		await call("update_transaction", {
			id: res.generated_this_month[0].id,
			status: "paid",
		});
		assert.equal((await acc()).balance, -1000);
	});

	test("recorrência criada depois do lançamento manual do mês adota o lançamento em vez de duplicar", async () => {
		const spend = (amount: number, description: string, category: string, date = "2026-11-06") =>
			call("create_transaction", { type: "expense", amount, date, card: "Roxinho", description, category });
		const [claude] = await spend(550, "Anthropic Claude Sub", "Assinaturas");
		const [other] = await spend(100, "Uber", "Transporte", "2026-11-12");
		const recurring = (amount: number, description: string, category: string, day: number) =>
			call("create_recurring", {
				type: "expense",
				amount,
				day_of_month: day,
				card: "Roxinho",
				description,
				category,
			});
		const res = await recurring(550, "Claude", "Assinaturas", 6);
		assert.equal(res.generated_this_month.length, 0);
		// mesmo valor, mas outra categoria e outra descrição: não é a mesma conta
		assert.equal((await recurring(100, "Internet", "Moradia", 12)).generated_this_month.length, 1);
		const txs = (await call("list_transactions", { month: "2026-11" })).transactions;
		assert.equal(txs.filter((t: Json) => t.amount === 550).length, 1);
		assert.equal(txs.find((t: Json) => t.id === claude.id).recurring_id, res.recurring.id);
		assert.equal(txs.find((t: Json) => t.id === other.id).recurring_id, null);
		assert.equal((await call("generate_recurring")).length, 0);
	});

	test("assinatura no cartão aparece na fatura certa da projeção", async () => {
		await call("create_recurring", {
			type: "expense",
			amount: 50,
			day_of_month: 20,
			card: "Roxinho",
			description: "Spotify",
			category: "Assinaturas",
		});
		const p = await call("cashflow_projection", { months: 3 });
		// compra de 20/11 vence em 12/12 (já lançada); a de 20/12 vence em 12/01
		assert.equal(p.months[1].outflow.card_invoices, 50);
		assert.equal(p.months[2].outflow.card_invoices, 50);
	});

	test("reserva: meta pela média de gastos e aporte limitado à folga do caixa", async () => {
		for (const m of ["2026-08", "2026-09", "2026-10"]) {
			await call("create_transaction", {
				type: "expense",
				amount: 4000,
				date: `${m}-15`,
				account: "Nubank PF",
				description: "Gastos",
				category: "Outras despesas",
			});
		}
		await call("create_transaction", {
			type: "income",
			amount: 10000,
			date: "2026-11-05",
			account: "Inter PJ",
			description: "Nota",
			category: "Faturamento PJ",
		});
		await call("create_transaction", {
			type: "expense",
			amount: 6000,
			date: "2026-11-06",
			account: "Nubank PF",
			description: "Gastos",
		});
		let plan = await call("reserve_plan", { use_ai: false });
		assert.equal(plan.avg_monthly_expenses, 4000);
		assert.equal(plan.target, 24000);
		assert.equal(plan.current, 3000);
		assert.equal(plan.gap, 21000);
		assert.equal(plan.month_surplus, 4000);
		// O mês sobrou 4.000, mas sem renda prevista o dia a dia (4.000/mês) zera o caixa em dezembro: nada a guardar.
		assert.equal(plan.suggested_contribution, 0);
		assert.equal(plan.months_to_target, null);
		assert.match(plan.cash_plan.warning, /negativo/);

		await call("create_recurring", {
			type: "income",
			amount: 6000,
			day_of_month: 5,
			account: "Inter PJ",
			description: "Salário",
			start_month: "2026-12",
		});
		plan = await call("reserve_plan", { use_ai: false });
		// Folga de ~2.013/mês (sobra 2.000/mês + caixa, menos o colchão); aporte = max(21.000 ÷ 12, 20% da folga) = 1.750
		assert.ok(plan.cash_plan.monthly_capacity > 1750 && plan.cash_plan.monthly_capacity < 2100);
		assert.equal(plan.available_to_save, plan.cash_plan.monthly_capacity);
		assert.equal(plan.suggested_contribution, 1750);
		assert.equal(plan.months_to_target, 12);
		assert.equal(plan.cash_plan.cushion_margin, 800); // 20% do dia a dia de 4.000
	});

	test("patrimônio soma contas e bens e tira dívidas e faturas", async () => {
		await call("upsert_asset", {
			name: "Tesouro Selic",
			kind: "investment",
			scope: "pf",
			value: 5000,
		});
		await call("upsert_asset", {
			name: "Financiamento carro",
			kind: "debt",
			scope: "pf",
			value: 2000,
		});
		await call("create_transaction", {
			type: "expense",
			amount: 100,
			date: "2026-11-10",
			card: "Roxinho",
			description: "Uber",
			category: "Transporte",
		});
		const nw = await call("net_worth");
		assert.equal(nw.net_worth, 10000 + 1000 + 3000 + 5000 - 2000 - 100);
		await call("upsert_asset", { name: "tesouro selic", value: 5100 });
		const hist = await call("get_asset_history", { name: "Tesouro Selic" });
		assert.equal(hist.length, 2);
	});
});

describe("metas, limites e lembretes", () => {
	const expense = (amount: number, date: string, extra: Record<string, unknown> = {}) =>
		call("create_transaction", {
			type: "expense",
			amount,
			date,
			account: "Nubank PF",
			description: "Gastos",
			...extra,
		});

	test("meta da reserva por renda ou valor fixo, aviso de média curta e parte fora da reserva", async () => {
		await expense(2000, "2026-10-15");
		await call("create_transaction", {
			type: "income",
			amount: 5000,
			date: "2026-10-05",
			account: "Inter PJ",
			description: "Nota",
		});
		let plan = await call("reserve_plan", { use_ai: false });
		assert.equal(plan.target, 12000);
		assert.match(plan.history_warning, /1 mês/);
		assert.match((await call("cashflow_projection", { months: 1 })).assumptions.join(" "), /1 mês/);

		await call("update_settings", { reserve_target_mode: "income" });
		plan = await call("reserve_plan", { use_ai: false });
		assert.equal(plan.target, 30000);

		await call("update_settings", { reserve_target_mode: "fixed", reserve_target_amount: 60000 });
		await call("update_account", { account: "Reserva", reserve_excluded: 500 });
		plan = await call("reserve_plan", { use_ai: false });
		assert.equal(plan.target, 60000);
		assert.equal(plan.current, 2500);
		assert.deepEqual(plan.reserve_sources[0], {
			name: "Reserva",
			type: "conta",
			value: 2500,
			balance: 3000,
			excluded: 500,
		});
	});

	test("com a reserva completa, a sobra se divide entre investimentos e livre", async () => {
		await call("update_settings", {
			reserve_target_mode: "fixed",
			reserve_target_amount: 2000,
			invest_share: 0.6,
		});
		await call("create_transaction", {
			type: "income",
			amount: 5000,
			date: "2026-11-05",
			account: "Nubank PF",
			description: "Freela",
		});
		await expense(1000, "2026-11-06");
		const plan = await call("reserve_plan", { use_ai: false });
		assert.equal(plan.gap, 0);
		// folga do caixa: 18.000 parados por 12 meses = 1.500/mês; 60% para investimentos
		assert.deepEqual(plan.distribution, { reserve: 0, investments: 900, free: 600 });
		assert.equal(plan.after_target, null);
	});

	test("limite do cartão soma o investimento de garantia e avisa quanto falta investir", async () => {
		await call("create_account", {
			name: "CDB Mais Limite",
			scope: "pf",
			kind: "investment",
			initial_balance: 1000,
		});
		await call("create_card", {
			name: "Prudential",
			scope: "pf",
			closing_day: 5,
			due_day: 12,
			credit_limit: 500,
			collateral_account: "CDB Mais Limite",
		});
		await call("create_transaction", {
			type: "expense",
			amount: 1700,
			date: "2026-11-10",
			card: "Prudential",
			description: "Seguro",
		});
		const card = (await call("list_cards")).find((c: { name: string }) => c.name === "Prudential");
		assert.equal(card.limit_check.limit, 1500);
		assert.equal(card.limit_check.over_limit_by, 200);
		assert.equal(card.limit_check.invest_needed, 200);
		const bills = await call("upcoming_bills", { days: 30 });
		assert.match(bills.card_limit_alerts[0], /invista mais R\$ 200,00 em CDB Mais Limite/);
	});

	test("garantia do cartão conta só o aplicado: rendimento não vira limite", async () => {
		await call("create_account", { name: "CDB PJ", scope: "pj", kind: "investment" });
		await call("create_card", {
			name: "Cartão PJ",
			scope: "pj",
			closing_day: 3,
			due_day: 10,
			collateral_account: "CDB PJ",
		});
		const move = (from: string, to: string, amount: number) =>
			call("create_transfer", { from, to, amount, date: "2026-11-06" });
		await move("Nubank PF", "CDB PJ", 1456);
		await move("CDB PJ", "Nubank PF", 456);
		await call("create_transaction", {
			type: "income",
			amount: 0.57,
			date: "2026-11-13",
			account: "CDB PJ",
			description: "Rendimento",
		});
		const card = async () => (await call("list_cards")).find((c: { name: string }) => c.name === "Cartão PJ");
		assert.equal((await card()).limit_check.limit, 1000);
		assert.equal((await card()).limit_check.collateral_balance, 1000);
		// Resgate sai do aplicado (conta conservadora): 1000 − 100 = 900, o rendimento segue fora.
		await move("CDB PJ", "Nubank PF", 100);
		assert.equal((await card()).limit_check.limit, 900);
	});

	test("lembretes: pendentes atrasados e a vencer, faturas e recorrências", async () => {
		await expense(80, "2026-11-10", { status: "pending", description: "Luz" });
		await expense(120, "2026-12-05", { status: "pending", description: "Internet" });
		await expense(300, "2027-01-05", { status: "pending", description: "IPVA" });
		await call("create_transaction", {
			type: "expense",
			amount: 250,
			date: "2026-11-01",
			card: "Roxinho",
			description: "Mercado",
		});
		const bills = await call("upcoming_bills", { days: 30 });
		assert.deepEqual(
			bills.to_pay.map((t: { description: string; overdue: boolean }) => [t.description, t.overdue]),
			[
				["Luz", true],
				["Internet", false],
			],
		);
		assert.equal(bills.to_pay[1].days_left, 22);
		assert.equal(bills.card_invoices[0].due_date, "2026-11-12");
		assert.equal(bills.card_invoices[0].overdue, true);
		assert.equal(bills.totals.to_pay, 80 + 120 + 250);
		assert.equal((await call("get_overview")).upcoming.to_pay.length, 1);
	});

	test("meta com prazo calcula quanto guardar por mês", async () => {
		const goal = await call("upsert_goal", { name: "Reserva 25 mil", target: 25000, months: 10, source: "reserve" });
		assert.equal(goal.deadline, "2027-08");
		assert.equal(goal.current, 3000);
		assert.equal(goal.monthly_needed, 2200);
		const manual = await call("upsert_goal", { name: "Viagem", target: 6000, deadline: "2027-03", saved: 1000 });
		assert.equal(manual.monthly_needed, 1000);
		await assert.rejects(call("upsert_goal", { name: "X", target: 1, source: "account" }), /informe account/);
		assert.equal((await call("list_goals")).goals.length, 2);
		await call("delete_goal", { name: "viagem" });
		assert.equal((await call("list_goals")).goals.length, 1);
	});

	test("prazo da meta: fixo, automático pela folga do caixa e sem prazo", async () => {
		const rec = { account: "Nubank PF" };
		await call("create_recurring", { ...rec, type: "income", amount: 5000, day_of_month: 20, description: "Renda" });
		await call("create_recurring", { ...rec, type: "expense", amount: 2000, day_of_month: 10, description: "Contas" });
		// caixa 14.000 + 3.000/mês. Só o fim do mês daria (14.000 + 12 × 3.000) ÷ 12 = 4.166,66, mas no dia 10 do 12º mês
		// as contas (2.000) saem antes da renda do dia 20: (14.000 + 11 × 3.000 − 2.000) ÷ 11 = 4.090,90.
		const { saving_capacity } = await call("list_goals");
		assert.equal(saving_capacity.monthly_capacity, 4090.9);
		assert.equal(saving_capacity.cushion, 2000);
		assert.equal(saving_capacity.avg_monthly_leftover, 3000);

		await call("upsert_goal", { name: "Viagem", target: 6000, months: 3 });
		await call("upsert_goal", { name: "Reserva", target: 25000, source: "reserve", deadline_mode: "auto" });
		await call("upsert_goal", { name: "Carro", target: 10000, deadline_mode: "auto", priority: 2 });
		await call("upsert_goal", { name: "Casa", target: 100000 });
		const goals = Object.fromEntries((await call("list_goals")).goals.map((g: { name: string }) => [g.name, g]));
		assert.equal(goals.Viagem.deadline_mode, "fixed");
		assert.equal(goals.Viagem.monthly_needed, 2000);
		assert.equal(goals.Viagem.on_track, true);
		// folga 4.090,90 − 2.000 da viagem = 2.090,90/mês; reserva falta 22.000 → 11 meses
		assert.equal(goals.Reserva.monthly_needed, 2090.9);
		assert.equal(goals.Reserva.months_left, 11);
		assert.equal(goals.Reserva.deadline, "2027-09");
		// o carro começa depois da reserva
		assert.equal(goals.Carro.starts_month, "2027-10");
		assert.equal(goals.Carro.deadline, "2028-02");
		assert.equal(goals.Casa.deadline_mode, "none");
		assert.equal(goals.Casa.monthly_needed, null);
		assert.equal(goals.Casa.gap, 100000);

		assert.equal(saving_capacity.starts_month, "2026-11");
		await assert.rejects(call("upsert_goal", { name: "Casa", deadline_mode: "fixed" }), /informe deadline/);
		const none = await call("upsert_goal", { name: "Viagem", deadline: null });
		assert.equal(none.deadline_mode, "none");
		assert.equal(none.deadline, null);
	});

	test("orçamento do dia a dia substitui a média; o resto do mês gasta no ritmo dele mesmo acima da média", async () => {
		await expense(4000, "2026-10-15");
		await expense(5000, "2026-11-06"); // novembro já passou da média de 4.000
		const estimate = async (scope = "all") =>
			(await call("cashflow_projection", { months: 2, scope })).months.map(
				(m: { outflow: { variable_estimate: number } }) => m.outflow.variable_estimate,
			);
		assert.deepEqual(await estimate(), [2400, 4000]); // 4.000 × 18 dos 30 dias que faltam
		await call("update_settings", { living_budget: 3000 });
		assert.equal((await call("get_settings")).living_budget, 3000);
		const p = await call("cashflow_projection", { months: 1 });
		assert.deepEqual(p.living_budget, { monthly: 3000, source: "configurado", months: [] });
		assert.deepEqual(await estimate(), [1800, 3000]);
		assert.deepEqual(await estimate("pf"), [2400, 4000]); // PF sozinha segue a média
		assert.equal((await call("list_goals")).saving_capacity.cushion_margin, 600);
		await call("update_settings", { living_budget: null });
		assert.deepEqual(await estimate(), [2400, 4000]);
	});

	test("mês com caixa negativo: guardar só começa depois dele", async () => {
		// caixa 14.000; dez/26 −20.000 (fica −6.000); jan/27 +10.000 (fica 4.000 até o fim)
		await expense(20000, "2026-12-10", { status: "pending" });
		await call("create_transaction", {
			type: "income",
			amount: 10000,
			date: "2027-01-05",
			account: "Nubank PF",
			description: "Nota",
			status: "pending",
		});
		const { saving_capacity: c } = await call("list_goals");
		assert.equal(c.starts_month, "2027-01");
		assert.equal(c.monthly_capacity, 400); // 4.000 ÷ 10 meses (jan a out)
		assert.equal(c.lowest_month, "2026-12");
		assert.match(c.warning, /negativo.*R\$ -6000,00.*a partir de 2027-01/);
		const goal = await call("upsert_goal", { name: "Fundo", target: 800, deadline_mode: "auto" });
		assert.equal(goal.starts_month, "2027-01");
		assert.equal(goal.deadline, "2027-02");
	});

	test("sobra do mês: lucro distribuível da PJ e o que fica na PF", async () => {
		await call("create_transaction", {
			type: "income",
			amount: 15000,
			date: "2026-11-05",
			account: "Inter PJ",
			description: "Nota",
			category: "Faturamento PJ",
		});
		await call("create_transaction", {
			type: "expense",
			amount: 900,
			date: "2026-11-06",
			account: "Inter PJ",
			description: "DAS",
			category: "Impostos",
		});
		await call("create_transfer", {
			from: "Inter PJ",
			to: "Nubank PF",
			amount: 3000,
			date: "2026-11-07",
			category: "Pró-labore",
		});
		await expense(1000, "2026-11-08");
		const left = await call("month_leftover");
		assert.equal(left.pj.result_before_distributions, 14100);
		assert.equal(left.pj.already_distributed, 3000);
		assert.equal(left.pj.distributable_profit, 11100);
		assert.equal(left.pf.leftover, 2000);
		assert.equal(left.pf.leftover_if_distributed, 13100);
	});

	test("pagamento de fatura sem detalhe tem categoria própria", async () => {
		const cats = await call("list_categories");
		assert.ok(cats.some((c: { name: string }) => c.name === "Fatura de cartão (sem detalhe)"));
	});
});

describe("IA", () => {
	test("read_receipt extrai e lança com a categoria sugerida", async () => {
		let sent: unknown;
		ctx.ai = {
			model: "fake",
			async json<T>(opts: { user: unknown }) {
				sent = opts.user;
				return {
					type: "expense",
					date: "2026-11-12",
					amount: 42.5,
					description: "Almoço",
					counterparty: "Restaurante Bom Prato",
					category: "Alimentação",
					payment_method: "pix",
					card_last_digits: null,
					installments: 1,
					items: [],
					confidence: 0.9,
					notes: null,
				} as T;
			},
		};
		const res = await call("read_receipt", {
			image_base64: "AAAA",
			save: true,
			account: "Nubank PF",
		});
		assert.equal(res.saved[0].amount, 42.5);
		assert.equal(res.saved[0].category, "Alimentação");
		assert.equal(res.saved[0].source, "receipt");
		assert.match(JSON.stringify(sent), /data:image\/jpeg;base64,AAAA/);
	});

	test("sem XAI_API_KEY a IA responde com erro claro", async () => {
		await assert.rejects(call("read_receipt", { text: "Pix R$ 10,00" }), /XAI_API_KEY/);
		const plan = await call("reserve_plan", {});
		assert.match(plan.ai, /não configurada/);
	});
});
