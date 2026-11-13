"use client";

import { Gem, Plus } from "lucide-react";
import { useState } from "react";
import { AreaChart, BarChart, ShareBars, Spark } from "@/components/charts";
import { ConfirmButton } from "@/components/confirm";
import { SelectField, toOptions } from "@/components/picker";
import { Sheet, SheetForm } from "@/components/sheet";
import { SCOPES } from "@/components/tx-form";
import {
	Badge,
	Button,
	Card,
	cx,
	Empty,
	Load,
	Money,
	MoneyField,
	MonthNav,
	Notes,
	Notice,
	PageHeader,
	Row,
	Rows,
	ScopeSwitch,
	Segmented,
	Stat,
	TextAreaField,
	TextField,
	Toggle,
} from "@/components/ui";
import { api } from "@/lib/api";
import {
	ACCOUNT_KIND,
	ASSET_KIND,
	addMonths,
	brl,
	currentMonth,
	dateBr,
	moneyText,
	monthLabel,
	monthShort,
	parseMoney,
	pct,
} from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type { Asset, Dre, DreLines, MonthlySummary, NetWorth, Projection, ScopeFilter, Trends } from "@/lib/types";

const TABS = [
	{ value: "summary", label: "Resumo" },
	{ value: "dre", label: "DRE" },
	{ value: "trends", label: "Tendências" },
	{ value: "projection", label: "Projeção" },
	{ value: "worth", label: "Patrimônio" },
] as const;
type Tab = (typeof TABS)[number]["value"];

const PERIODS = [
	{ value: "3", label: "3 meses" },
	{ value: "6", label: "6 meses" },
	{ value: "12", label: "12 meses" },
] as const;

function Summary({ scope }: { scope: ScopeFilter }) {
	const [month, setMonth] = useState(currentMonth);
	const state = useApi<MonthlySummary>("monthly_summary", { month, scope });
	return (
		<div className="space-y-4">
			<MonthNav month={month} onChange={setMonth} />
			<Load state={state} rows={6}>
				{(s) => (
					<div className="grid gap-4 lg:grid-cols-12">
						<Card className="lg:col-span-12">
							<div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
								<Stat label="Receitas" value={s.income} tone="pos" />
								<Stat label="Despesas" value={s.expenses} tone="neg" />
								<Stat label="Resultado" value={s.result} tone="auto" />
								<div>
									<p className="text-[11px] font-medium uppercase tracking-[0.14em] text-mute">Taxa de poupança</p>
									<p className="num mt-1 text-xl font-semibold">
										{s.savings_rate_pct === null ? "—" : pct(s.savings_rate_pct)}
									</p>
								</div>
							</div>
							{(s.uncategorized_count > 0 || s.pending.length > 0) && (
								<div className="mt-4 flex flex-wrap gap-2">
									{s.pending.length > 0 && <Badge tone="warn">{s.pending.length} pendente(s)</Badge>}
									{s.uncategorized_count > 0 && <Badge>{s.uncategorized_count} sem categoria</Badge>}
								</div>
							)}
						</Card>
						<Card title="Despesas por categoria" className="lg:col-span-7">
							{s.expenses_by_category.length ? (
								<ShareBars
									tone="neg"
									max={12}
									items={s.expenses_by_category.map((c) => ({
										name: c.category,
										value: c.total,
										extra:
											c.avg_previous_months > 0 ? (
												<span className={cx("num text-[11px]", c.change_vs_avg > 0 ? "text-neg" : "text-pos")}>
													{c.change_vs_avg > 0 ? "+" : ""}
													{brl(c.change_vs_avg)} vs. média
												</span>
											) : (
												<span className="num text-[11px] text-dim">{pct(c.share_pct)}</span>
											),
									}))}
								/>
							) : (
								<p className="text-sm text-mute">Sem despesas no mês.</p>
							)}
						</Card>
						<div className="space-y-4 lg:col-span-5">
							<Card title="Receitas por categoria">
								{s.income_by_category.length ? (
									<ShareBars items={s.income_by_category.map((c) => ({ name: c.category, value: c.total }))} />
								) : (
									<p className="text-sm text-mute">Sem receitas no mês.</p>
								)}
							</Card>
							<Card title="Como foi pago">
								{s.expenses_by_payment.length ? (
									<ShareBars
										tone="cyan"
										items={s.expenses_by_payment.map((p) => ({ name: p.payment, value: p.total }))}
									/>
								) : (
									<p className="text-sm text-mute">Nada pago ainda.</p>
								)}
								<dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm">
									<div>
										<dt className="text-xs text-mute">Fixas</dt>
										<dd className="num font-medium">{brl(s.expenses_by_nature.fixed ?? 0)}</dd>
									</div>
									<div>
										<dt className="text-xs text-mute">Variáveis</dt>
										<dd className="num font-medium">{brl(s.expenses_by_nature.variable ?? 0)}</dd>
									</div>
								</dl>
							</Card>
							{s.top_counterparties.length > 0 && (
								<Card title="Onde mais gastou">
									<ShareBars
										tone="neg"
										max={5}
										items={s.top_counterparties.map((c) => ({ name: c.name, value: c.total }))}
									/>
								</Card>
							)}
						</div>
					</div>
				)}
			</Load>
		</div>
	);
}

const DRE_LINES: { key: keyof DreLines; label: string; strong?: boolean; sub?: boolean }[] = [
	{ key: "gross_revenue", label: "Receita bruta" },
	{ key: "deductions", label: "Deduções e impostos" },
	{ key: "net_revenue", label: "Receita líquida", strong: true },
	{ key: "costs", label: "Custos" },
	{ key: "gross_profit", label: "Lucro bruto", strong: true },
	{ key: "operating_expenses", label: "Despesas operacionais" },
	{ key: "operating_expenses_fixed", label: "fixas", sub: true },
	{ key: "operating_expenses_variable", label: "variáveis", sub: true },
	{ key: "operating_result", label: "Resultado operacional", strong: true },
	{ key: "financial_result", label: "Resultado financeiro" },
	{ key: "other_result", label: "Outros" },
	{ key: "net_result", label: "Resultado líquido", strong: true },
	{ key: "distributions", label: "Distribuições" },
	{ key: "retained_result", label: "Resultado retido", strong: true },
];

function DreReport({ scope }: { scope: ScopeFilter }) {
	const [period, setPeriod] = useState<(typeof PERIODS)[number]["value"]>("6");
	const to = currentMonth();
	const state = useApi<Dre>("dre", { from_month: addMonths(to, 1 - Number(period)), to_month: to, scope });
	return (
		<div className="space-y-4">
			<Segmented label="Período" value={period} onChange={setPeriod} options={PERIODS} />
			<Load state={state} rows={8}>
				{(d) => (
					<div className="space-y-4">
						{d.notes && <Notice tone="info">{d.notes}</Notice>}
						<Card pad={false} title={`${monthLabel(d.from)} a ${monthLabel(d.to)}`}>
							{/* A tabela rola dentro do cartão; a página nunca rola de lado. */}
							<div className="overflow-x-auto">
								<table className="w-full min-w-max border-collapse text-sm">
									<thead>
										<tr className="text-[11px] uppercase tracking-wider text-mute">
											<th scope="col" className="sticky left-0 z-10 bg-panel px-4 py-2 text-left font-medium lg:px-5">
												Linha
											</th>
											<th scope="col" className="px-3 py-2 text-right font-medium text-ink">
												Total
											</th>
											{d.months.map((m) => (
												<th key={m.month} scope="col" className="px-3 py-2 text-right font-medium">
													{monthLabel(m.month)}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{DRE_LINES.map((line) => (
											<tr
												key={line.key}
												className={cx("border-t border-line", line.strong && "bg-white/3 font-medium")}
											>
												<th
													scope="row"
													className={cx(
														"sticky left-0 z-10 max-w-[10.5rem] whitespace-normal bg-panel px-4 py-2.5 text-left font-normal lg:max-w-none lg:whitespace-nowrap lg:px-5",
														line.strong && "font-medium",
														line.sub && "pl-8 text-xs text-mute lg:pl-9",
													)}
												>
													{line.label}
												</th>
												<td className={cx("num px-3 py-2.5 text-right", d.total[line.key] < 0 && "text-neg")}>
													{brl(d.total[line.key])}
												</td>
												{d.months.map((m) => (
													<td
														key={m.month}
														className={cx("num px-3 py-2.5 text-right text-mute", m[line.key] < 0 && "text-neg")}
													>
														{brl(m[line.key])}
													</td>
												))}
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</Card>
						<div className="grid gap-4 lg:grid-cols-2">
							{(["in", "out"] as const).map((direction) => {
								const items = d.detail_by_category.filter((c) => c.direction === direction);
								return (
									<Card key={direction} title={direction === "in" ? "Entradas por categoria" : "Saídas por categoria"}>
										{items.length ? (
											<ShareBars
												tone={direction === "in" ? "accent" : "neg"}
												max={15}
												items={items.map((c) => ({ name: c.category, value: Math.abs(c.total) }))}
											/>
										) : (
											<p className="text-sm text-mute">Nada no período.</p>
										)}
									</Card>
								);
							})}
						</div>
					</div>
				)}
			</Load>
		</div>
	);
}

function TrendsReport({ scope }: { scope: ScopeFilter }) {
	const [period, setPeriod] = useState<(typeof PERIODS)[number]["value"]>("6");
	const state = useApi<Trends>("spending_trends", { months: Number(period), scope });
	return (
		<div className="space-y-4">
			<Segmented label="Período" value={period} onChange={setPeriod} options={PERIODS} />
			<Load state={state} rows={6}>
				{(t) => (
					<div className="grid gap-4 lg:grid-cols-12">
						<Card title="Receitas × despesas" className="lg:col-span-7">
							<BarChart
								label="Receitas e despesas por mês"
								names={["Receitas", "Despesas"]}
								groups={t.months.map((m) => ({ label: monthShort(m.month), a: m.income, b: m.expenses }))}
							/>
						</Card>
						<Card title="Resultado por mês" className="lg:col-span-5">
							<ul className="space-y-2 text-sm">
								{[...t.months].reverse().map((m) => (
									<li key={m.month} className="flex items-baseline justify-between gap-3">
										<span className="capitalize text-mute">{monthLabel(m.month)}</span>
										<Money value={m.result} signed className="font-medium" />
									</li>
								))}
							</ul>
						</Card>
						<Card title="Gasto por categoria" className="lg:col-span-12" pad={false}>
							{t.by_category.length ? (
								<Rows>
									{t.by_category.map((c) => (
										<Row
											key={c.category}
											title={c.category}
											detail={`média ${brl(c.average)} por mês`}
											right={
												<span className="flex items-center gap-3">
													<Spark values={c.values} label={`Evolução de ${c.category}`} />
													<Money value={c.values[c.values.length - 1] ?? 0} className="w-24 font-medium" />
												</span>
											}
										/>
									))}
								</Rows>
							) : (
								<p className="px-4 pb-4 text-sm text-mute lg:px-5">Sem despesas no período.</p>
							)}
						</Card>
					</div>
				)}
			</Load>
		</div>
	);
}

function ProjectionReport({ scope }: { scope: ScopeFilter }) {
	const [period, setPeriod] = useState<(typeof PERIODS)[number]["value"]>("6");
	const state = useApi<Projection>("cashflow_projection", { months: Number(period), scope });
	return (
		<div className="space-y-4">
			<Segmented label="Período" value={period} onChange={setPeriod} options={PERIODS} />
			<Load state={state} rows={6}>
				{(p) => (
					<div className="space-y-4">
						<Card title="Saldo projetado">
							<div className="mb-3 grid grid-cols-2 gap-4">
								<Stat label="Saldo de partida" value={p.starting_balance} />
								<Stat label="Aplicado em contas" value={p.invested_in_accounts} hint="fora do caixa do dia a dia" />
							</div>
							<AreaChart
								label="Saldo projetado"
								tone={p.months.some((m) => m.projected_balance < 0) ? "neg" : "accent"}
								points={p.months.map((m) => ({ label: monthShort(m.month), value: m.projected_balance }))}
							/>
						</Card>
						<Card pad={false} title="Mês a mês">
							<Rows>
								{p.months.map((m) => (
									<Row
										key={m.month}
										title={<span className="capitalize">{monthLabel(m.month)}</span>}
										detail={
											<span className="num truncate">
												entra {brl(m.inflow.total)} · sai {brl(m.outflow.total)}
												{m.outflow.card_invoices > 0 ? ` (faturas ${brl(m.outflow.card_invoices)})` : ""}
											</span>
										}
										right={
											<>
												<Money
													value={m.projected_balance}
													className={cx("font-medium", m.projected_balance < 0 && "text-neg")}
												/>
												<Money value={m.net} signed className="block text-xs" />
											</>
										}
									/>
								))}
							</Rows>
						</Card>
						<Notes items={p.assumptions} />
					</div>
				)}
			</Load>
		</div>
	);
}

function AssetForm({ asset, onDone }: { asset: Asset | null; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const [form, setForm] = useState({
		name: asset?.name ?? "",
		value: moneyText(asset?.value),
		kind: asset?.kind ?? "investment",
		scope: asset?.scope ?? "pf",
		is_reserve: asset?.is_reserve ?? false,
		liquid: asset?.liquid ?? false,
		notes: asset?.notes ?? "",
	});
	const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
		setForm((f) => ({ ...f, [key]: value }));

	const save = () =>
		submit.run(async () => {
			const value = parseMoney(form.value);
			if (!form.name.trim()) throw new Error("Dê um nome ao bem ou à dívida.");
			if (value === null || value < 0) throw new Error("Informe o valor atual.");
			await api("upsert_asset", {
				name: asset?.name ?? form.name.trim(),
				value,
				kind: form.kind,
				scope: form.scope,
				is_reserve: form.is_reserve,
				liquid: form.liquid,
				notes: form.notes.trim() || null,
			});
			store.changed(asset ? "Valor atualizado" : "Item adicionado ao patrimônio");
			onDone();
		});
	const remove = () =>
		submit.run(async () => {
			if (!asset) return;
			await api("delete_asset", { name: asset.name });
			store.changed("Item removido do patrimônio");
			onDone();
		});

	return (
		<SheetForm
			onSubmit={save}
			busy={submit.busy}
			error={submit.error}
			extra={
				asset && (
					<ConfirmButton
						onConfirm={remove}
						disabled={submit.busy}
						title="Apagar do patrimônio?"
						message={`"${asset.name}" e o histórico de valores saem do patrimônio. Não dá para desfazer.`}
					>
						Apagar
					</ConfirmButton>
				)
			}
		>
			<TextField
				label="Nome"
				value={form.name}
				onValue={(v) => set("name", v)}
				placeholder="Ex.: Tesouro Selic, apartamento, financiamento"
				maxLength={100}
				disabled={asset !== null}
				hint={asset ? `Última avaliação em ${dateBr(asset.updated_at.slice(0, 10))}` : undefined}
				data-autofocus={asset ? undefined : true}
			/>
			<MoneyField
				label={form.kind === "debt" ? "Saldo devedor" : "Valor atual"}
				value={form.value}
				onValue={(v) => set("value", v)}
			/>
			<div className="grid grid-cols-2 gap-3">
				<SelectField label="Tipo" value={form.kind} onValue={(v) => set("kind", v)} options={toOptions(ASSET_KIND)} />
				<SelectField
					label="PF ou PJ"
					value={form.scope}
					onValue={(v) => set("scope", v as "pf" | "pj")}
					options={SCOPES}
				/>
			</div>
			{form.kind !== "debt" && (
				<>
					<Toggle
						label="Tem liquidez"
						hint="Dá para sacar rápido"
						checked={form.liquid}
						onChange={(v) => set("liquid", v)}
					/>
					<Toggle
						label="Conta como reserva de emergência"
						checked={form.is_reserve}
						onChange={(v) => set("is_reserve", v)}
					/>
				</>
			)}
			<TextAreaField label="Notas" value={form.notes} onValue={(v) => set("notes", v)} maxLength={2000} />
		</SheetForm>
	);
}

function WorthReport({ scope }: { scope: ScopeFilter }) {
	const worth = useApi<NetWorth>("net_worth", { scope });
	const assets = useApi<Asset[]>("list_assets");
	const [form, setForm] = useState<{ asset: Asset | null } | null>(null);
	return (
		<div className="grid gap-4 lg:grid-cols-12">
			<Card className="lg:col-span-12">
				<Load state={worth} rows={2}>
					{(w) => (
						<div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
							<div className="col-span-2 lg:col-span-1">
								<Stat label="Patrimônio líquido" value={w.net_worth} tone="auto" />
							</div>
							<Stat label="Com liquidez" value={w.liquid_assets} />
							<Stat label="Contas" value={w.totals.accounts} />
							<Stat label="Bens e investimentos" value={w.totals.assets} />
							<Stat
								label="Dívidas e faturas"
								value={-w.totals.liabilities}
								tone={w.totals.liabilities > 0 ? "neg" : "plain"}
							/>
						</div>
					)}
				</Load>
			</Card>
			<Card
				pad={false}
				title="Bens, investimentos e dívidas"
				className="lg:col-span-7"
				action={
					<Button size="sm" variant="primary" className="mr-4 lg:mr-5" onClick={() => setForm({ asset: null })}>
						<Plus className="size-3.5" aria-hidden /> Adicionar
					</Button>
				}
			>
				<Load state={assets} rows={4}>
					{(list) => {
						const shown = list.filter((a) => scope === "all" || a.scope === scope);
						if (!shown.length) {
							return (
								<Empty icon={Gem} title="Nada cadastrado">
									Adicione investimentos fora das contas, imóveis, veículos, valores a receber ou dívidas.
								</Empty>
							);
						}
						return (
							<Rows>
								{shown.map((asset) => (
									<Row
										key={asset.id}
										title={asset.name}
										detail={
											<>
												<Badge tone={asset.scope === "pj" ? "cyan" : "mute"}>{asset.scope.toUpperCase()}</Badge>
												<span className="truncate">
													{ASSET_KIND[asset.kind] ?? asset.kind}
													{asset.liquid ? " · líquido" : ""}
													{asset.is_reserve ? " · reserva" : ""} · {dateBr(asset.updated_at.slice(0, 10))}
												</span>
											</>
										}
										right={
											<Money
												value={asset.kind === "debt" ? -asset.value : asset.value}
												className={cx("font-medium", asset.kind === "debt" && "text-neg")}
											/>
										}
										onClick={() => setForm({ asset })}
									/>
								))}
							</Rows>
						);
					}}
				</Load>
			</Card>
			<Card pad={false} title="Contas" className="lg:col-span-5">
				<Load state={worth} rows={4}>
					{(w) => (
						<>
							<Rows>
								{w.accounts.map((a) => (
									<Row
										key={a.name}
										title={a.name}
										detail={
											<>
												<Badge tone={a.scope === "pj" ? "cyan" : "mute"}>{a.scope.toUpperCase()}</Badge>
												<span className="truncate">{ACCOUNT_KIND[a.kind] ?? a.kind}</span>
											</>
										}
										right={<Money value={a.balance} className="font-medium" />}
									/>
								))}
							</Rows>
							<p className="border-t border-line px-4 py-3 text-xs text-mute lg:px-5">
								Faturas em aberto: <span className="num text-ink">{brl(w.liabilities.card_invoices_open)}</span> ·
								dívidas: <span className="num text-ink">{brl(w.liabilities.debts)}</span>
							</p>
						</>
					)}
				</Load>
			</Card>
			<Sheet open={form !== null} onClose={() => setForm(null)} title={form?.asset ? "Atualizar valor" : "Novo item"}>
				{form && <AssetForm asset={form.asset} onDone={() => setForm(null)} />}
			</Sheet>
		</div>
	);
}

export default function ReportsPage() {
	const [tab, setTab] = useState<Tab>("summary");
	const [scope, setScope] = useState<ScopeFilter>("all");
	return (
		<>
			<PageHeader title="Relatórios" subtitle="Resumo, DRE, tendências, projeção e patrimônio">
				<ScopeSwitch value={scope} onChange={setScope} />
			</PageHeader>
			{/* As abas rolam dentro da própria faixa no celular; a página não rola de lado. */}
			<nav aria-label="Relatório" className="-mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 pb-1 lg:mx-0 lg:px-0">
				{TABS.map((t) => (
					<button
						key={t.value}
						type="button"
						aria-pressed={tab === t.value}
						onClick={() => setTab(t.value)}
						className={cx(
							"h-9 shrink-0 rounded-lg border px-3.5 text-sm font-medium transition",
							tab === t.value
								? "border-accent bg-accent text-accent-ink"
								: "border-line bg-panel text-mute hover:border-line-strong hover:text-ink",
						)}
					>
						{t.label}
					</button>
				))}
			</nav>
			{tab === "summary" && <Summary scope={scope} />}
			{tab === "dre" && <DreReport scope={scope} />}
			{tab === "trends" && <TrendsReport scope={scope} />}
			{tab === "projection" && <ProjectionReport scope={scope} />}
			{tab === "worth" && <WorthReport scope={scope} />}
		</>
	);
}
