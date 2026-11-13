"use client";

import { ArrowDownLeft, ArrowUpRight, CalendarCheck, CreditCard, Repeat } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { AreaChart, ShareBars, SplitBar } from "@/components/charts";
import { EditTxSheet } from "@/components/tx-form";
import { Badge, Card, cx, Empty, Load, Money, Notice, PageHeader, Progress, Row, Rows, Stat } from "@/components/ui";
import { brl, dayLabel, daysText, monthLabel, monthLong, monthShort, num } from "@/lib/format";
import { useApi, useStore } from "@/lib/store";
import type { Goals, Overview, Projection, ReservePlan, Tx, Upcoming } from "@/lib/types";

const more = "text-xs font-medium text-accent hover:underline";

type Bill = {
	key: string;
	title: string;
	detail: string;
	amount: number;
	date: string;
	days: number;
	overdue: boolean;
	kind: "pay" | "receive" | "invoice" | "recurring";
	tx?: Tx;
};

function bills(upcoming: Upcoming): Bill[] {
	const list: Bill[] = [
		...upcoming.card_invoices.map((i) => ({
			key: `i-${i.card}-${i.month}`,
			title: `Fatura ${i.card}`,
			detail: `cartão · ${monthLabel(i.month)}`,
			amount: -i.remaining,
			date: i.due_date,
			days: i.days_left,
			overdue: i.overdue,
			kind: "invoice" as const,
		})),
		...upcoming.to_pay.map((t) => ({
			key: `t-${t.id}`,
			title: t.description,
			detail: t.account ?? "a pagar",
			amount: -t.amount,
			date: t.date,
			days: t.days_left,
			overdue: t.overdue,
			kind: "pay" as const,
			tx: t,
		})),
		...upcoming.to_receive.map((t) => ({
			key: `t-${t.id}`,
			title: t.description,
			detail: t.account ?? "a receber",
			amount: t.amount,
			date: t.date,
			days: t.days_left,
			overdue: t.overdue,
			kind: "receive" as const,
			tx: t,
		})),
		...upcoming.recurring_not_generated.map((r) => ({
			key: `r-${r.recurring_id}-${r.date}`,
			title: r.description,
			detail: "recorrência ainda não gerada",
			amount: r.type === "income" ? r.amount : -r.amount,
			date: r.date,
			days: r.days_left,
			overdue: r.overdue,
			kind: "recurring" as const,
		})),
	];
	return list.sort((a, b) => a.date.localeCompare(b.date));
}

const BILL_ICON = { pay: ArrowUpRight, receive: ArrowDownLeft, invoice: CreditCard, recurring: Repeat };

export default function HomePage() {
	const store = useStore();
	const overview = useApi<Overview>("get_overview");
	const projection = useApi<Projection>("cashflow_projection", { months: 6 });
	const goals = useApi<Goals>("list_goals");
	const reserve = useApi<ReservePlan>("reserve_plan", { use_ai: false });
	const [editing, setEditing] = useState<Tx | null>(null);

	return (
		<>
			<PageHeader title="Início" subtitle={overview.data ? monthLong(overview.data.month.month) : "Seu panorama"} />
			<div className="grid gap-4 lg:grid-cols-12">
				<Card className="relative overflow-hidden lg:col-span-7">
					<div
						aria-hidden
						className="pointer-events-none absolute -right-16 -top-24 size-64 rounded-full bg-accent/10 blur-3xl"
					/>
					<Load state={overview} rows={3}>
						{(o) => {
							const active = o.accounts.filter((a) => !a.archived);
							const sum = (scope: "pf" | "pj") =>
								active.filter((a) => a.scope === scope).reduce((s, a) => s + a.balance, 0);
							const total = sum("pf") + sum("pj");
							return (
								<div className="relative space-y-5">
									<Stat big label="Patrimônio líquido" value={o.net_worth} hint="contas + bens − faturas e dívidas" />
									<div>
										<div className="mb-2 flex items-baseline justify-between gap-3">
											<p className="text-[11px] font-medium uppercase tracking-[0.14em] text-mute">Saldo em contas</p>
											<Money value={total} className="text-lg font-semibold" />
										</div>
										<SplitBar
											parts={[
												{ name: "Pessoa física", value: sum("pf"), tone: "accent" },
												{ name: "Empresa (PJ)", value: sum("pj"), tone: "cyan" },
											]}
										/>
									</div>
								</div>
							);
						}}
					</Load>
				</Card>

				<Card
					title="Resultado do mês"
					className="lg:col-span-5"
					action={
						<Link href="/relatorios/" className={more}>
							Relatórios
						</Link>
					}
				>
					<Load state={overview} rows={3}>
						{(o) => (
							<div className="space-y-4">
								<Stat label={monthLabel(o.month.month)} value={o.month.result} tone="auto" />
								<div className="grid grid-cols-2 gap-3">
									<div className="rounded-xl border border-line bg-white/3 p-3">
										<p className="text-xs text-mute">Receitas</p>
										<Money value={o.month.income} className="mt-0.5 block text-sm font-medium text-accent" />
									</div>
									<div className="rounded-xl border border-line bg-white/3 p-3">
										<p className="text-xs text-mute">Despesas</p>
										<Money value={o.month.expenses} className="mt-0.5 block text-sm font-medium text-neg" />
									</div>
								</div>
								{o.month.top_expenses.length > 0 && (
									<ShareBars
										tone="neg"
										max={3}
										items={o.month.top_expenses.map((c) => ({ name: c.category, value: c.total }))}
									/>
								)}
							</div>
						)}
					</Load>
				</Card>

				<Card
					title="Projeção de caixa · 6 meses"
					className="lg:col-span-7"
					action={
						<Link href="/relatorios/" className={more}>
							Detalhar
						</Link>
					}
				>
					<Load state={projection} rows={3}>
						{(p) => {
							const low = p.months.reduce((a, b) => (b.projected_balance < a.projected_balance ? b : a), p.months[0]);
							return (
								<>
									<AreaChart
										label="Saldo projetado"
										tone={low && low.projected_balance < 0 ? "neg" : "accent"}
										points={p.months.map((m) => ({ label: monthShort(m.month), value: m.projected_balance }))}
									/>
									{low && (
										<p className="mt-2 text-xs text-mute">
											Menor saldo projetado: <Money value={low.projected_balance} className="text-ink" /> em{" "}
											{monthLabel(low.month)}
										</p>
									)}
								</>
							);
						}}
					</Load>
				</Card>

				<Card
					title="Folga do caixa e reserva"
					className="lg:col-span-5"
					action={
						<Link href="/planejamento/" className={more}>
							Planejar
						</Link>
					}
				>
					<div className="space-y-4">
						<Load state={goals} rows={1}>
							{(g) => (
								<div className="space-y-2">
									<Stat
										label="Dá para guardar por mês"
										value={g.saving_capacity.monthly_capacity}
										tone={g.saving_capacity.monthly_capacity > 0 ? "pos" : "plain"}
										hint={
											g.saving_capacity.starts_month
												? `a partir de ${monthLabel(g.saving_capacity.starts_month)}, sem deixar o caixa negativo`
												: `olhando ${g.saving_capacity.horizon_months} meses à frente`
										}
									/>
									{g.saving_capacity.warning && <Notice>{g.saving_capacity.warning}</Notice>}
								</div>
							)}
						</Load>
						<Load state={reserve} rows={1}>
							{(r) => (
								<div className="border-t border-line pt-4">
									<div className="mb-2 flex items-baseline justify-between gap-3">
										<p className="text-[11px] font-medium uppercase tracking-[0.14em] text-mute">
											Reserva de emergência
										</p>
										<span className="num text-xs text-mute">
											{r.target > 0 ? `${num(Math.min(100, (r.current / r.target) * 100))}%` : "—"}
										</span>
									</div>
									<Progress value={r.target > 0 ? (r.current / r.target) * 100 : 0} tone="cyan" />
									<p className="mt-2 text-sm">
										<Money value={r.current} className="font-medium" />{" "}
										<span className="text-mute">de {brl(r.target)}</span>
									</p>
									<p className="mt-1 text-xs text-mute">
										{r.coverage_months !== null && `Cobre ${num(r.coverage_months)} meses · `}
										aporte sugerido no mês: <span className="num text-ink">{brl(r.suggested_contribution)}</span>
									</p>
								</div>
							)}
						</Load>
					</div>
				</Card>

				<Card
					pad={false}
					title="Próximas contas"
					className="lg:col-span-6"
					action={
						<Link href="/lancamentos/" className={cx(more, "pr-4 lg:pr-5")}>
							Lançamentos
						</Link>
					}
				>
					<Load state={overview} rows={4}>
						{(o) => {
							const list = bills(o.upcoming);
							if (!list.length) {
								return (
									<Empty icon={CalendarCheck} title="Nada vencendo">
										Nenhuma conta, fatura ou recebimento até {dayLabel(o.upcoming.until)}.
									</Empty>
								);
							}
							return (
								<>
									<div className="flex gap-6 px-4 pb-2 text-xs text-mute lg:px-5">
										<span>
											A pagar <Money value={o.upcoming.totals.to_pay} className="ml-1 font-medium text-neg" />
										</span>
										<span>
											A receber <Money value={o.upcoming.totals.to_receive} className="ml-1 font-medium text-accent" />
										</span>
									</div>
									<Rows>
										{list.slice(0, 8).map((b) => {
											const Icon = BILL_ICON[b.kind];
											const tx = b.tx;
											return (
												<Row
													key={b.key}
													icon={<Icon className="size-4" aria-hidden />}
													title={b.title}
													detail={
														<>
															<span className={cx("shrink-0", b.overdue && "text-neg")}>
																{dayLabel(b.date)} · {b.overdue ? `venceu ${daysText(b.days)}` : daysText(b.days)}
															</span>
															<span className="truncate">· {b.detail}</span>
														</>
													}
													right={<Money value={b.amount} signed className="font-medium" />}
													onClick={tx ? () => setEditing(tx) : undefined}
												/>
											);
										})}
									</Rows>
									{list.length > 8 && (
										<p className="px-4 py-3 text-xs text-mute lg:px-5">
											e mais {list.length - 8} até o fim do período.
										</p>
									)}
								</>
							);
						}}
					</Load>
				</Card>

				<Card
					title="Cartões"
					className="lg:col-span-6"
					action={
						<Link href="/cartoes/" className={more}>
							Faturas
						</Link>
					}
				>
					{overview.data?.upcoming.card_limit_alerts.length ? (
						<div className="mb-4 space-y-2">
							{overview.data.upcoming.card_limit_alerts.map((alert) => (
								<Notice key={alert} tone="neg">
									{alert}
								</Notice>
							))}
						</div>
					) : null}
					{store.cards.length === 0 ? (
						<Empty icon={CreditCard} title="Nenhum cartão">
							Cadastre um cartão para acompanhar faturas e limite.
						</Empty>
					) : (
						<ul className="space-y-4">
							{store.cards.map((card) => {
								const limit = card.limit_check?.limit ?? card.credit_limit;
								const use = limit ? (card.used_limit / limit) * 100 : 0;
								return (
									<li key={card.id} className="min-w-0">
										<div className="mb-1.5 flex items-center justify-between gap-3">
											<span className="flex min-w-0 items-center gap-2">
												<span className="truncate text-sm font-medium">{card.name}</span>
												<Badge tone={card.scope === "pj" ? "cyan" : "mute"}>{card.scope.toUpperCase()}</Badge>
											</span>
											<span className="num shrink-0 text-xs text-mute">
												{limit ? `${brl(card.used_limit)} de ${brl(limit)}` : brl(card.used_limit)}
											</span>
										</div>
										{limit ? <Progress value={use} tone={use >= 90 ? "neg" : use >= 70 ? "warn" : "accent"} /> : null}
										{card.next_invoice && (
											<p className="mt-1.5 text-xs text-mute">
												Fatura de {monthLabel(card.next_invoice.month)} vence {dayLabel(card.next_invoice.due_date)} ·{" "}
												<span className="num text-ink">{brl(card.next_invoice.remaining)}</span>
											</p>
										)}
										{card.limit_check?.warning &&
											!overview.data?.upcoming.card_limit_alerts.includes(card.limit_check.warning) && (
												<div className="mt-2">
													<Notice>{card.limit_check.warning}</Notice>
												</div>
											)}
									</li>
								);
							})}
						</ul>
					)}
				</Card>
			</div>
			<EditTxSheet tx={editing} onClose={() => setEditing(null)} />
		</>
	);
}
