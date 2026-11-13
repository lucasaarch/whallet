"use client";

import { ArrowLeftRight, Check, Plus, ReceiptText, Search, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { SelectField } from "@/components/picker";
import { EditTxSheet, OriginSelect, originRef, TransferSheet } from "@/components/tx-form";
import {
	Badge,
	Button,
	Card,
	cx,
	Empty,
	IconButton,
	Load,
	Money,
	MonthNav,
	Notice,
	PageHeader,
	ScopeSwitch,
} from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { currentMonth, dayLong } from "@/lib/format";
import { useApi, useStore } from "@/lib/store";
import type { MonthForecast, ScopeFilter, Tx } from "@/lib/types";

const STATUSES = [
	{ value: "", label: "Todas" },
	{ value: "paid", label: "Pago / recebido" },
	{ value: "pending", label: "Pendente" },
];
const signed = (tx: Tx) => (tx.type === "income" || tx.type === "transfer_in" ? tx.amount : -tx.amount);

export default function TransactionsPage() {
	const store = useStore();
	const [month, setMonth] = useState(currentMonth);
	const [scope, setScope] = useState<ScopeFilter>("all");
	const [origin, setOrigin] = useState("");
	const [category, setCategory] = useState("");
	const [status, setStatus] = useState("");
	const [typed, setTyped] = useState("");
	const [search, setSearch] = useState("");
	const [filters, setFilters] = useState(false);
	const [editing, setEditing] = useState<Tx | null>(null);
	const [transfer, setTransfer] = useState(false);

	useEffect(() => {
		const timer = setTimeout(() => setSearch(typed.trim()), 300);
		return () => clearTimeout(timer);
	}, [typed]);

	const list = useApi<{ count: number; transactions: Tx[] }>("list_transactions", {
		month,
		limit: 500,
		scope: scope === "all" ? undefined : scope,
		...originRef(origin),
		category: category || undefined,
		status: status || undefined,
		search: search || undefined,
	});
	// Recorrência só vira lançamento no mês corrente: nos meses à frente, avisa o que ainda vai aparecer.
	const forecast = useApi<MonthForecast>(month > currentMonth() ? "month_forecast" : null, { month, scope });
	const notPosted = forecast.data
		? [
				...forecast.data.income,
				...forecast.data.expenses,
				...forecast.data.card_invoices.flatMap((i) => i.items),
			].filter((x) => x.status === "forecast").length
		: 0;
	const activeFilters = [origin, category, status].filter(Boolean).length;
	const names = [...new Set(store.categories.map((c) => c.name))].sort((a, b) => a.localeCompare(b, "pt-BR"));

	const markPaid = async (tx: Tx) => {
		try {
			await api("update_transaction", { id: tx.id, status: "paid" });
			store.changed(tx.type === "income" ? "Marcado como recebido" : "Marcado como pago");
		} catch (error) {
			store.notify(errorText(error), "error");
		}
	};

	return (
		<>
			<PageHeader title="Lançamentos" subtitle="Receitas, despesas e transferências do mês">
				<Button onClick={() => setTransfer(true)}>
					<ArrowLeftRight className="size-4" aria-hidden /> Transferência
				</Button>
				<Button variant="primary" className="max-lg:hidden" onClick={() => store.newTx()}>
					<Plus className="size-4" aria-hidden /> Novo
				</Button>
			</PageHeader>

			<div className="mb-4 space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<MonthNav month={month} onChange={setMonth} />
					<ScopeSwitch value={scope} onChange={setScope} />
				</div>
				<div className="flex items-center gap-2">
					<div className="relative min-w-0 flex-1">
						<Search
							className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-dim"
							aria-hidden
						/>
						<input
							type="search"
							aria-label="Buscar lançamentos"
							placeholder="Buscar por descrição, estabelecimento ou nota"
							className="field pl-9"
							value={typed}
							onChange={(e) => setTyped(e.target.value)}
						/>
					</div>
					<Button
						className="lg:hidden"
						aria-expanded={filters}
						onClick={() => setFilters(!filters)}
						variant={activeFilters ? "primary" : "soft"}
					>
						<SlidersHorizontal className="size-4" aria-hidden />
						Filtros{activeFilters ? ` (${activeFilters})` : ""}
					</Button>
				</div>
				<div className={cx("gap-3 sm:grid-cols-3", filters ? "grid" : "hidden lg:grid")}>
					<OriginSelect value={origin} onValue={setOrigin} empty="Todas as contas e cartões" />
					<SelectField
						label="Categoria"
						value={category}
						onValue={setCategory}
						options={[
							{ value: "", label: "Todas as categorias" },
							{ value: "none", label: "Sem categoria" },
							...names.map((name) => ({ value: name, label: name })),
						]}
					/>
					<SelectField label="Situação" value={status} onValue={setStatus} options={STATUSES} />
				</div>
			</div>

			{notPosted > 0 && (
				<div className="mb-4">
					<Notice tone="info">
						{notPosted} {notPosted === 1 ? "recorrência ainda não lançada" : "recorrências ainda não lançadas"} neste
						mês —{" "}
						<Link
							href={`/previsao/?month=${month}`}
							className="font-medium text-ink underline decoration-line-strong underline-offset-2 transition-colors hover:decoration-ink"
						>
							veja em Previsão
						</Link>
					</Notice>
				</div>
			)}

			<Load state={list} rows={8}>
				{({ transactions: items }) => {
					const income = items.filter((t) => t.type === "income").reduce((s, t) => s + t.amount, 0);
					const expenses = items.filter((t) => t.type === "expense").reduce((s, t) => s + t.amount, 0);
					const days = [...new Set(items.map((t) => t.date))].sort().reverse();
					return (
						<>
							<div className="mb-4 grid grid-cols-3 gap-2 lg:gap-4">
								{[
									{ label: "Receitas", value: income, tone: "text-pos" },
									{ label: "Despesas", value: -expenses, tone: "text-neg" },
									{
										label: "Resultado",
										value: income - expenses,
										tone: income - expenses < 0 ? "text-neg" : "text-ink",
									},
								].map((total) => (
									<div key={total.label} className="surface min-w-0 rounded-xl px-3 py-2.5 lg:px-5 lg:py-4">
										<p className="text-[10px] font-medium uppercase tracking-[0.14em] text-mute lg:text-[11px]">
											{total.label}
										</p>
										<Money
											value={total.value}
											className={cx("mt-0.5 block truncate text-sm font-semibold lg:text-xl", total.tone)}
										/>
									</div>
								))}
							</div>
							{items.length === 0 ? (
								<Card>
									<Empty
										icon={ReceiptText}
										title="Nenhum lançamento"
										action={
											<Button variant="primary" onClick={() => store.newTx()}>
												<Plus className="size-4" aria-hidden /> Novo lançamento
											</Button>
										}
									>
										Nada encontrado neste mês com esses filtros.
									</Empty>
								</Card>
							) : (
								<div className="space-y-4">
									{days.map((day) => (
										<Card key={day} pad={false}>
											<h2 className="border-b border-line px-4 py-2.5 text-[11px] font-medium uppercase tracking-[0.14em] text-mute lg:px-5">
												{dayLong(day)}
											</h2>
											<ul className="divide-y divide-line">
												{items
													.filter((t) => t.date === day)
													.map((tx) => (
														<li key={tx.id} className="flex items-center">
															<button
																type="button"
																onClick={() => setEditing(tx)}
																className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left transition hover:bg-white/4 lg:px-5"
															>
																<span className="min-w-0 flex-1">
																	<span className="block truncate text-sm font-medium">{tx.description}</span>
																	<span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-mute">
																		<Badge tone={tx.scope === "pj" ? "cyan" : "mute"}>{tx.scope.toUpperCase()}</Badge>
																		{tx.status === "pending" && <Badge tone="warn">Pendente</Badge>}
																		<span className="truncate">
																			{tx.card ?? tx.account}
																			{tx.category ? ` · ${tx.category}` : ""}
																			{tx.installment ? ` · ${tx.installment}` : ""}
																		</span>
																	</span>
																</span>
																<Money value={signed(tx)} signed className="shrink-0 text-sm font-medium" />
															</button>
															{tx.status === "pending" && tx.card === null && (
																<IconButton
																	label={tx.type === "income" ? "Marcar como recebido" : "Marcar como pago"}
																	className="mr-2 text-ink"
																	onClick={() => markPaid(tx)}
																>
																	<Check className="size-4" aria-hidden />
																</IconButton>
															)}
														</li>
													))}
											</ul>
										</Card>
									))}
									{items.length >= 500 && (
										<p className="text-center text-xs text-mute">
											Mostrando os 500 primeiros. Use os filtros para refinar.
										</p>
									)}
								</div>
							)}
						</>
					);
				}}
			</Load>

			<EditTxSheet tx={editing} onClose={() => setEditing(null)} />
			<TransferSheet open={transfer} onClose={() => setTransfer(false)} />
		</>
	);
}
