"use client";

import { CalendarClock, ChevronDown, CreditCard, TrendingDown, TrendingUp } from "lucide-react";
import { useState } from "react";
import { MonthField } from "@/components/picker";
import {
	Badge,
	Card,
	cx,
	Empty,
	Load,
	Money,
	MonthNav,
	Notice,
	PageHeader,
	ScopeBadge,
	ScopeSwitch,
	Stat,
} from "@/components/ui";
import { addMonths, currentMonth, dateBr, dayLabel, monthShort, today } from "@/lib/format";
import { useApi } from "@/lib/store";
import type { ForecastInvoice, ForecastItem, MonthForecast, ScopeFilter } from "@/lib/types";

/** O serviço prevê até 36 meses à frente (o atual conta como o primeiro). */
const LAST_MONTH = () => addMonths(currentMonth(), 35);

/** O mês vem de /previsao/?month=AAAA-MM (link de Lançamentos); só lido no navegador, depois do login. */
function initialMonth() {
	const asked = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("month");
	return asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= LAST_MONTH() ? asked : currentMonth();
}

function StatusBadge({ item, onCard }: { item: ForecastItem; onCard?: boolean }) {
	if (item.status === "forecast") return <Badge tone="cyan">Previsto</Badge>;
	if (item.status === "pending") return <Badge tone="warn">Pendente</Badge>;
	if (onCard) return <Badge>Lançado</Badge>;
	return <Badge tone="accent">{item.type === "income" ? "Recebido" : "Pago"}</Badge>;
}

function ItemRow({ item, onCard, showScope }: { item: ForecastItem; onCard?: boolean; showScope: boolean }) {
	const origin = item.card ?? item.account;
	return (
		<li className="flex items-center gap-3 px-4 py-3 lg:px-5">
			<span className="w-12 shrink-0 text-xs text-mute">{dayLabel(item.date)}</span>
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">{item.description}</span>
				<span className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-mute">
					{showScope && <ScopeBadge scope={item.scope} />}
					<StatusBadge item={item} onCard={onCard} />
					{item.installment && <Badge>Parcela {item.installment}</Badge>}
					<span className="min-w-0 truncate">{[origin, item.category].filter(Boolean).join(" · ")}</span>
				</span>
			</span>
			<Money
				value={item.type === "income" ? item.amount : -item.amount}
				signed
				className="shrink-0 text-sm font-medium"
			/>
		</li>
	);
}

function Section({ title, total, children }: { title: string; total?: number; children: React.ReactNode }) {
	return (
		<Card
			pad={false}
			title={title}
			action={total === undefined ? undefined : <Money value={total} className="text-sm font-medium" />}
		>
			{children}
		</Card>
	);
}

function InvoiceBlock({ invoice, showScope }: { invoice: ForecastInvoice; showScope: boolean }) {
	const [open, setOpen] = useState(false);
	const late = invoice.remaining > 0 && invoice.due_date < today();
	return (
		<li>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-white/4 lg:px-5"
			>
				<CreditCard className="size-4 shrink-0 text-mute" aria-hidden />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm font-medium">{invoice.card}</span>
					<span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-mute">
						Vence em {dateBr(invoice.due_date)}
						{invoice.remaining === 0 && invoice.total > 0 ? (
							<Badge tone="accent">Paga</Badge>
						) : late ? (
							<Badge tone="neg">Atrasada</Badge>
						) : null}
						<span>
							{invoice.items.length} {invoice.items.length === 1 ? "item" : "itens"}
						</span>
					</span>
				</span>
				<span className="shrink-0 text-right">
					<Money value={-invoice.remaining} signed className="block text-sm font-medium" />
					{invoice.paid > 0 && (
						<span className="block text-xs text-mute">
							<Money value={invoice.paid} /> já pagos
						</span>
					)}
				</span>
				<ChevronDown className={cx("size-4 shrink-0 text-mute transition", open && "rotate-180")} aria-hidden />
			</button>
			{open && (
				<ul className="divide-y divide-line border-t border-line bg-white/2">
					{invoice.items.map((item) => (
						<ItemRow
							key={`${item.id ?? `r${item.recurring_id}`}-${item.date}`}
							item={item}
							onCard
							showScope={showScope}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

export default function ForecastPage() {
	const [month, setMonth] = useState(initialMonth);
	const [scope, setScope] = useState<ScopeFilter>("all");
	const state = useApi<MonthForecast>("month_forecast", { month, scope });

	return (
		<>
			<PageHeader title="Previsão" subtitle="Tudo o que entra e sai no mês, item a item" />
			<div className="mb-4 flex flex-wrap items-end justify-between gap-3">
				<div className="flex flex-wrap items-end gap-3">
					<MonthNav month={month} onChange={setMonth} max={LAST_MONTH()} />
					<div className="w-44">
						<MonthField label="Ir para o mês" value={month} onValue={(v) => v && v <= LAST_MONTH() && setMonth(v)} />
					</div>
				</div>
				<ScopeSwitch value={scope} onChange={setScope} />
			</div>

			<Load state={state} rows={6}>
				{(f) => {
					const { inflow, outflow, net, projected_balance: balance } = f.totals;
					const invoicesTotal = f.card_invoices.reduce((s, i) => s + i.remaining, 0);
					return (
						<div className="space-y-4">
							{f.is_past && <Notice tone="info">Mês passado: só o que de fato aconteceu, sem previsão.</Notice>}
							<div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
								<Card>
									<Stat label="Entradas" value={inflow.total} tone="pos" hint={<Hint {...inflow} />} />
								</Card>
								<Card>
									<Stat label="Saídas" value={-outflow.total} tone="neg" hint={<Hint {...outflow} />} />
								</Card>
								<Card>
									<Stat label="Resultado do mês" value={net} tone="auto" hint="Entradas menos saídas" />
								</Card>
								<Card>
									{balance === null ? (
										<>
											<p className="text-[11px] font-medium uppercase tracking-[0.14em] text-mute">
												Saldo no fim do mês
											</p>
											<p className="mt-1 text-sm text-mute">Só para o mês atual e os próximos.</p>
										</>
									) : (
										<Stat
											label="Saldo previsto no fim do mês"
											value={balance}
											tone="auto"
											hint="Contas hoje + o que falta entrar e sair até lá"
										/>
									)}
								</Card>
							</div>

							<Section title="Receitas" total={inflow.realized + inflow.upcoming}>
								{f.income.length === 0 ? (
									<Empty icon={TrendingUp} title="Nenhuma receita neste mês">
										Cadastre uma recorrência de receita para ela aparecer aqui nos meses em que começa.
									</Empty>
								) : (
									<ul className="divide-y divide-line">
										{f.income.map((item) => (
											<ItemRow
												key={`${item.id ?? `r${item.recurring_id}`}-${item.date}`}
												item={item}
												showScope={scope === "all"}
											/>
										))}
									</ul>
								)}
							</Section>

							<Section title="Despesas em conta" total={-(outflow.realized + outflow.upcoming - invoicesTotal)}>
								{f.expenses.length === 0 ? (
									<Empty icon={TrendingDown} title="Nenhuma despesa em conta">
										Compras no cartão aparecem na fatura que vence no mês.
									</Empty>
								) : (
									<ul className="divide-y divide-line">
										{f.expenses.map((item) => (
											<ItemRow
												key={`${item.id ?? `r${item.recurring_id}`}-${item.date}`}
												item={item}
												showScope={scope === "all"}
											/>
										))}
									</ul>
								)}
							</Section>

							<Section title="Faturas de cartão" total={-invoicesTotal}>
								{f.card_invoices.length === 0 ? (
									<Empty icon={CreditCard} title="Nenhuma fatura vence neste mês">
										Quando houver compras ou recorrências no cartão, a fatura aparece aqui com seus itens.
									</Empty>
								) : (
									<ul className="divide-y divide-line">
										{f.card_invoices.map((inv) => (
											<InvoiceBlock key={`${inv.card_id}-${inv.month}`} invoice={inv} showScope={scope === "all"} />
										))}
									</ul>
								)}
							</Section>

							{f.variable_estimate && (
								<Section title="Estimativa de gastos variáveis">
									<div className="space-y-3 px-4 pb-4 lg:px-5 lg:pb-5">
										<div className="grid grid-cols-2 gap-3">
											<Stat label="Entradas avulsas" value={f.variable_estimate.income} tone="pos" />
											<Stat label="Saídas avulsas" value={-f.variable_estimate.expenses} tone="neg" />
										</div>
										<p className="text-xs text-mute">
											Média mensal do que não é recorrente nem parcela
											{f.variable_estimate.months.length > 0
												? ` (${f.variable_estimate.months.map(monthShort).join(", ")})`
												: ""}
											.{month === currentMonth() && " No mês atual, só o que ainda falta da média."}
										</p>
										{f.variable_estimate.warning && <Notice>{f.variable_estimate.warning}</Notice>}
									</div>
								</Section>
							)}
							{f.income.length + f.expenses.length + f.card_invoices.length === 0 && !f.variable_estimate && (
								<Card>
									<Empty icon={CalendarClock} title="Nada neste mês" />
								</Card>
							)}
						</div>
					);
				}}
			</Load>
		</>
	);
}

function Hint({ realized, upcoming, estimate }: { realized: number; upcoming: number; estimate: number }) {
	return (
		<>
			<Money value={realized} /> realizado · <Money value={upcoming + estimate} /> a realizar
		</>
	);
}
