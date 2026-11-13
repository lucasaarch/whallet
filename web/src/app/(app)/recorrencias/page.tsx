"use client";

import { ArrowDownLeft, ArrowUpRight, Plus, Repeat, Zap } from "lucide-react";
import { useState } from "react";
import { ConfirmButton } from "@/components/confirm";
import { dayOptions, MonthField, SelectField } from "@/components/picker";
import { Sheet, SheetForm } from "@/components/sheet";
import { CategorySelect, NATURES, OriginSelect, originRef } from "@/components/tx-form";
import {
	Badge,
	Button,
	Card,
	Empty,
	Load,
	Money,
	MoneyField,
	PageHeader,
	Row,
	Rows,
	Segmented,
	Stat,
	TextAreaField,
	TextField,
	Toggle,
} from "@/components/ui";
import { api, changes } from "@/lib/api";
import { currentMonth, moneyText, monthLabel, monthName, parseMoney } from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type { Recurring, Tx } from "@/lib/types";

const DAYS = dayOptions();
const MONTHS = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: monthName(i + 1) }));
const FREQUENCIES = [
	{ value: "monthly", label: "Mensal" },
	{ value: "yearly", label: "Anual" },
];
const TYPES = [
	{ value: "expense", label: "Despesa" },
	{ value: "income", label: "Receita" },
] as const;

function RecurringForm({ item, onDone }: { item: Recurring | null; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const original = {
		type: (item?.type ?? "expense") as "income" | "expense",
		amount: moneyText(item?.amount),
		description: item?.description ?? "",
		day_of_month: String(item?.day_of_month ?? 5),
		origin: "",
		frequency: item?.frequency ?? "monthly",
		month_of_year: String(item?.month_of_year ?? 1),
		start_month: item?.start_month ?? currentMonth(),
		end_month: item?.end_month ?? "",
		category: item?.category ?? "",
		nature: (item?.nature ?? "fixed") as string,
		counterparty: item?.counterparty ?? "",
		active: item?.active ?? true,
		notes: "",
	};
	const [form, setForm] = useState(original);
	const [deletePending, setDeletePending] = useState(false);
	const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
		setForm((f) => ({ ...f, [key]: value }));

	const save = () =>
		submit.run(async () => {
			const amount = parseMoney(form.amount);
			if (!amount || amount <= 0) throw new Error("Informe um valor maior que zero.");
			if (!form.description.trim()) throw new Error("Informe a descrição.");
			if (item) {
				const body = (f: typeof form) => ({
					amount: parseMoney(f.amount),
					day_of_month: Number(f.day_of_month),
					description: f.description.trim(),
					category: f.category || null,
					nature: f.nature,
					end_month: f.end_month || null,
					counterparty: f.counterparty.trim() || null,
					active: f.active,
				});
				const diff = changes(body(original), body(form));
				if (Object.keys(diff).length) {
					await api("update_recurring", { id: item.id, ...diff });
					store.changed("Recorrência atualizada");
				}
			} else {
				if (!form.origin) throw new Error("Escolha a conta ou o cartão.");
				await api("create_recurring", {
					type: form.type,
					amount,
					description: form.description.trim(),
					day_of_month: Number(form.day_of_month),
					...originRef(form.origin),
					frequency: form.frequency,
					month_of_year: form.frequency === "yearly" ? Number(form.month_of_year) : undefined,
					start_month: form.start_month || undefined,
					end_month: form.end_month || undefined,
					category: form.category || undefined,
					nature: form.nature,
					counterparty: form.counterparty.trim() || undefined,
					notes: form.notes.trim() || undefined,
				});
				store.changed("Recorrência criada");
			}
			onDone();
		});
	const remove = () =>
		submit.run(async () => {
			if (!item) return;
			const res = await api<{ pending_deleted: number }>("delete_recurring", {
				id: item.id,
				delete_pending: deletePending,
			});
			store.changed(
				res.pending_deleted ? `Recorrência apagada com ${res.pending_deleted} pendente(s)` : "Recorrência apagada",
			);
			onDone();
		});

	return (
		<SheetForm
			onSubmit={save}
			busy={submit.busy}
			error={submit.error}
			extra={
				item && (
					<ConfirmButton
						onConfirm={remove}
						disabled={submit.busy}
						title="Apagar recorrência?"
						message={
							deletePending
								? `"${item.description}" para de gerar lançamentos e os pendentes criados por ela também são apagados.`
								: `"${item.description}" para de gerar lançamentos. Os que já existem ficam.`
						}
					>
						Apagar
					</ConfirmButton>
				)
			}
		>
			{item ? (
				<p className="text-sm text-mute">
					{item.type === "income" ? "Receita" : "Despesa"} {item.frequency === "yearly" ? "anual" : "mensal"} ·{" "}
					{item.card ?? item.account} · desde {monthLabel(item.start_month)}
				</p>
			) : (
				<Segmented
					full
					label="Tipo"
					value={form.type}
					options={TYPES}
					onChange={(type) => setForm((f) => ({ ...f, type, category: "" }))}
				/>
			)}
			<div className="grid grid-cols-2 gap-3">
				<MoneyField
					label="Valor"
					value={form.amount}
					onValue={(v) => set("amount", v)}
					data-autofocus={item ? undefined : true}
				/>
				<SelectField
					label="Dia do mês"
					value={form.day_of_month}
					onValue={(v) => set("day_of_month", v)}
					options={DAYS}
				/>
			</div>
			<TextField
				label="Descrição"
				value={form.description}
				onValue={(v) => set("description", v)}
				placeholder="Ex.: aluguel, internet, pró-labore"
				maxLength={300}
			/>
			{!item && (
				<>
					<OriginSelect value={form.origin} onValue={(v) => set("origin", v)} />
					<div className="grid grid-cols-2 gap-3">
						<SelectField
							label="Frequência"
							value={form.frequency}
							onValue={(v) => set("frequency", v as "monthly" | "yearly")}
							options={FREQUENCIES}
						/>
						{form.frequency === "yearly" ? (
							<SelectField
								label="Mês"
								value={form.month_of_year}
								onValue={(v) => set("month_of_year", v)}
								options={MONTHS}
							/>
						) : (
							<MonthField label="Começa em" value={form.start_month} onValue={(v) => set("start_month", v)} />
						)}
					</div>
				</>
			)}
			<div className="grid grid-cols-2 gap-3">
				<CategorySelect kind={form.type} value={form.category} onValue={(v) => set("category", v)} />
				<SelectField label="Natureza" value={form.nature} onValue={(v) => set("nature", v)} options={NATURES} />
			</div>
			<div className="grid grid-cols-2 gap-3">
				<MonthField
					label="Termina em"
					value={form.end_month}
					onValue={(v) => set("end_month", v)}
					placeholder="Sem fim"
					clearable
				/>
				<TextField
					label={form.type === "income" ? "Cliente ou pagador" : "Estabelecimento"}
					value={form.counterparty}
					onValue={(v) => set("counterparty", v)}
					maxLength={200}
				/>
			</div>
			{!item && <TextAreaField label="Notas" value={form.notes} onValue={(v) => set("notes", v)} maxLength={2000} />}
			{item && (
				<>
					<Toggle
						label="Ativa"
						hint="Desligada, para de gerar lançamentos"
						checked={form.active}
						onChange={(v) => set("active", v)}
					/>
					<Toggle
						label="Ao apagar, levar os pendentes"
						hint="Apaga também os lançamentos pendentes criados por ela"
						checked={deletePending}
						onChange={setDeletePending}
					/>
				</>
			)}
		</SheetForm>
	);
}

function GenerateForm({ onDone }: { onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const [month, setMonth] = useState(currentMonth);
	const generate = () =>
		submit.run(async () => {
			if (!month) throw new Error("Escolha o mês.");
			const created = await api<Tx[]>("generate_recurring", { month });
			store.changed(
				created.length
					? `${created.length} lançamento(s) criado(s) em ${monthLabel(month)}`
					: `Nada novo para gerar em ${monthLabel(month)}`,
			);
			onDone();
		});
	return (
		<SheetForm onSubmit={generate} busy={submit.busy} error={submit.error} submit="Gerar">
			<p className="text-sm text-mute">
				Cria os lançamentos pendentes das recorrências ativas no mês escolhido. O mês atual já é gerado sozinho e nada é
				duplicado.
			</p>
			<MonthField label="Mês" value={month} onValue={setMonth} />
		</SheetForm>
	);
}

export default function RecurringPage() {
	const state = useApi<Recurring[]>("list_recurring", { include_inactive: true });
	const [form, setForm] = useState<{ item: Recurring | null } | null>(null);
	const [generating, setGenerating] = useState(false);

	return (
		<>
			<PageHeader title="Recorrências" subtitle="Contas fixas e receitas que se repetem">
				<Button onClick={() => setGenerating(true)}>
					<Zap className="size-4" aria-hidden /> Gerar do mês
				</Button>
				<Button variant="primary" onClick={() => setForm({ item: null })}>
					<Plus className="size-4" aria-hidden /> Nova
				</Button>
			</PageHeader>
			<Load state={state} rows={6}>
				{(items) => {
					if (!items.length) {
						return (
							<Card>
								<Empty icon={Repeat} title="Nenhuma recorrência">
									Cadastre aluguel, assinaturas, salário ou pró-labore para o Whallet lançar todo mês.
								</Empty>
							</Card>
						);
					}
					const monthly = (type: string) =>
						items
							.filter((r) => r.active && r.type === type)
							.reduce((s, r) => s + (r.frequency === "yearly" ? r.amount / 12 : r.amount), 0);
					return (
						<div className="space-y-4">
							<Card>
								<div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
									<Stat label="Entra por mês" value={monthly("income")} tone="pos" />
									<Stat label="Sai por mês" value={monthly("expense")} tone="neg" />
									<div className="col-span-2 lg:col-span-1">
										<Stat
											label="Saldo recorrente"
											value={monthly("income") - monthly("expense")}
											tone="auto"
											hint="anuais divididas por 12"
										/>
									</div>
								</div>
							</Card>
							<Card pad={false}>
								<Rows>
									{items.map((item) => (
										<Row
											key={item.id}
											dim={!item.active}
											icon={
												item.type === "income" ? (
													<ArrowDownLeft className="size-4 text-accent" aria-hidden />
												) : (
													<ArrowUpRight className="size-4" aria-hidden />
												)
											}
											title={item.description}
											detail={
												<>
													<Badge tone={item.scope === "pj" ? "cyan" : "mute"}>{item.scope.toUpperCase()}</Badge>
													{!item.active && <Badge>Pausada</Badge>}
													<span className="truncate">
														{item.frequency === "yearly"
															? `todo ${item.day_of_month}/${String(item.month_of_year ?? 1).padStart(2, "0")}`
															: `todo dia ${item.day_of_month}`}{" "}
														· {item.card ?? item.account}
														{item.category ? ` · ${item.category}` : ""}
														{item.end_month ? ` · até ${monthLabel(item.end_month)}` : ""}
													</span>
												</>
											}
											right={
												<Money
													value={item.type === "income" ? item.amount : -item.amount}
													signed
													className="font-medium"
												/>
											}
											onClick={() => setForm({ item })}
										/>
									))}
								</Rows>
							</Card>
						</div>
					);
				}}
			</Load>
			<Sheet
				open={form !== null}
				onClose={() => setForm(null)}
				title={form?.item ? "Editar recorrência" : "Nova recorrência"}
			>
				{form && <RecurringForm item={form.item} onDone={() => setForm(null)} />}
			</Sheet>
			<Sheet open={generating} onClose={() => setGenerating(false)} title="Gerar lançamentos do mês">
				<GenerateForm onDone={() => setGenerating(false)} />
			</Sheet>
		</>
	);
}
