"use client";

import { ChevronDown, CreditCard, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { Sheet, SheetForm } from "@/components/sheet";
import { EditTxSheet, OriginSelect, originRef } from "@/components/tx-form";
import {
	Badge,
	Button,
	Card,
	cx,
	Empty,
	IconButton,
	Load,
	Money,
	MoneyField,
	Notice,
	PageHeader,
	Progress,
	Row,
	Rows,
	SelectField,
	TextField,
	Toggle,
} from "@/components/ui";
import { api, changes } from "@/lib/api";
import { brl, dateBr, dayLabel, INVOICE_STATUS, moneyText, monthLabel, parseMoney, today } from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type { Card as CardT, Invoice, Tx } from "@/lib/types";

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

function CardForm({ card, onDone }: { card: CardT | null; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const accountKey = (name: string | null | undefined) => {
		const account = name ? store.accounts.find((a) => a.name === name) : undefined;
		return account ? `a:${account.id}` : "";
	};
	const original = {
		name: card?.name ?? "",
		scope: card?.scope ?? "pf",
		holder: card && card.holder !== "eu" ? card.holder : "",
		closing_day: String(card?.closing_day ?? 1),
		due_day: String(card?.due_day ?? 10),
		credit_limit: moneyText(card?.limit_check?.own_limit ?? card?.credit_limit),
		payment: accountKey(card?.payment_account),
		collateral: accountKey(card?.limit_check?.collateral_account),
		archived: card?.archived ?? false,
	};
	const [form, setForm] = useState(original);
	const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
		setForm((f) => ({ ...f, [key]: value }));

	const save = () =>
		submit.run(async () => {
			if (!form.name.trim()) throw new Error("Informe o nome do cartão.");
			const limit = parseMoney(form.credit_limit);
			if (form.credit_limit && (limit === null || limit <= 0)) throw new Error("Limite inválido.");
			const body = (f: typeof form, clear: boolean) => ({
				name: f.name.trim(),
				scope: f.scope,
				holder: f.holder.trim() || (clear ? null : undefined),
				closing_day: Number(f.closing_day),
				due_day: Number(f.due_day),
				credit_limit: parseMoney(f.credit_limit) ?? (clear ? null : undefined),
				payment_account: originRef(f.payment).account ?? (clear ? null : undefined),
				collateral_account: originRef(f.collateral).account ?? (clear ? null : undefined),
				archived: clear ? f.archived : undefined,
			});
			if (card) {
				const diff = changes(body(original, true), body(form, true));
				if (Object.keys(diff).length) {
					await api("update_card", { card: card.id, ...diff });
					store.changed("Cartão atualizado");
				}
			} else {
				await api("create_card", body(form, false));
				store.changed("Cartão criado");
			}
			onDone();
		});

	return (
		<SheetForm onSubmit={save} busy={submit.busy} error={submit.error}>
			<TextField
				label="Nome"
				value={form.name}
				onValue={(v) => set("name", v)}
				placeholder="Ex.: Nubank PF"
				maxLength={100}
				data-autofocus={card ? undefined : true}
			/>
			<div className="grid grid-cols-2 gap-3">
				<SelectField label="PF ou PJ" value={form.scope} onValue={(v) => set("scope", v as "pf" | "pj")}>
					<option value="pf">PF</option>
					<option value="pj">PJ</option>
				</SelectField>
				<TextField
					label="Titular"
					value={form.holder}
					onValue={(v) => set("holder", v)}
					placeholder="Eu"
					hint="Só se o cartão for de outra pessoa"
					maxLength={100}
				/>
				<SelectField label="Dia do fechamento" value={form.closing_day} onValue={(v) => set("closing_day", v)}>
					{DAYS.map((d) => (
						<option key={d}>{d}</option>
					))}
				</SelectField>
				<SelectField label="Dia do vencimento" value={form.due_day} onValue={(v) => set("due_day", v)}>
					{DAYS.map((d) => (
						<option key={d}>{d}</option>
					))}
				</SelectField>
			</div>
			<MoneyField
				label="Limite próprio"
				value={form.credit_limit}
				onValue={(v) => set("credit_limit", v)}
				hint="Deixe vazio se não quiser acompanhar o limite"
			/>
			<OriginSelect
				label="Conta que paga a fatura"
				cards={false}
				value={form.payment}
				onValue={(v) => set("payment", v)}
				empty="Escolher na hora"
			/>
			<OriginSelect
				label="Investimento que garante o limite"
				cards={false}
				value={form.collateral}
				onValue={(v) => set("collateral", v)}
				empty="Nenhum"
			/>
			{card && (
				<Toggle
					label="Arquivado"
					hint="Some das listas e dos formulários; o histórico fica"
					checked={form.archived}
					onChange={(v) => set("archived", v)}
				/>
			)}
		</SheetForm>
	);
}

function PayForm({ card, invoice, onDone }: { card: CardT; invoice: Invoice; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const preferred = store.accounts.find((a) => a.name === card.payment_account);
	const [account, setAccount] = useState(preferred ? `a:${preferred.id}` : "");
	const [amount, setAmount] = useState(moneyText(invoice.remaining));
	const [date, setDate] = useState(today);

	const pay = () =>
		submit.run(async () => {
			const value = parseMoney(amount);
			if (!value || value <= 0) throw new Error("Informe um valor maior que zero.");
			if (!account) throw new Error("Escolha a conta que paga a fatura.");
			await api("pay_card_invoice", {
				card: card.id,
				month: invoice.month,
				amount: value,
				date: date || undefined,
				...originRef(account),
			});
			store.changed(value >= invoice.remaining ? "Fatura paga" : "Pagamento parcial registrado");
			onDone();
		});

	return (
		<SheetForm onSubmit={pay} busy={submit.busy} error={submit.error} submit="Pagar fatura">
			<p className="text-sm text-mute">
				{card.name} · fatura de {monthLabel(invoice.month)} · vence {dateBr(invoice.due_date)} · falta{" "}
				<span className="num text-ink">{brl(invoice.remaining)}</span>
			</p>
			<OriginSelect label="Conta que paga" cards={false} value={account} onValue={setAccount} />
			<div className="grid grid-cols-2 gap-3">
				<MoneyField label="Valor" value={amount} onValue={setAmount} hint="Menos que o total = pagamento parcial" />
				<TextField label="Data do pagamento" type="date" value={date} onValue={setDate} />
			</div>
		</SheetForm>
	);
}

function InvoiceItems({ card, month, onEdit }: { card: number; month: string; onEdit: (tx: Tx) => void }) {
	const state = useApi<Invoice[]>("get_card_invoices", { card, month, include_items: true });
	return (
		<div className="border-t border-line bg-black/20">
			<Load state={state} rows={3}>
				{(list) => {
					const items = list[0]?.items ?? [];
					if (!items.length) return <p className="px-4 py-4 text-sm text-mute lg:px-5">Nenhuma compra nesta fatura.</p>;
					return (
						<Rows>
							{items.map((tx) => (
								<Row
									key={tx.id}
									title={tx.description}
									detail={
										<span className="truncate">
											{dayLabel(tx.date)}
											{tx.category ? ` · ${tx.category}` : ""}
											{tx.installment ? ` · ${tx.installment}` : ""}
										</span>
									}
									right={<Money value={tx.type === "income" ? -tx.amount : tx.amount} className="font-medium" />}
									onClick={() => onEdit(tx)}
								/>
							))}
						</Rows>
					);
				}}
			</Load>
		</div>
	);
}

const STATUS_TONE = { open: "cyan", closed: "warn", paid: "accent" } as const;

function Invoices({ card }: { card: CardT }) {
	const state = useApi<Invoice[]>("get_card_invoices", { card: card.id });
	const [open, setOpen] = useState<string | null>(null);
	const [paying, setPaying] = useState<Invoice | null>(null);
	const [editing, setEditing] = useState<Tx | null>(null);

	return (
		<Card pad={false} title={`Faturas · ${card.name}`}>
			<Load state={state} rows={4}>
				{(list) =>
					list.length === 0 ? (
						<Empty icon={CreditCard} title="Nenhuma fatura">
							As faturas aparecem quando houver compras lançadas neste cartão.
						</Empty>
					) : (
						<ul className="divide-y divide-line">
							{[...list].reverse().map((invoice) => {
								const expanded = open === invoice.month;
								return (
									<li key={invoice.month}>
										<div className="flex items-center gap-1 pr-2 lg:pr-3">
											<button
												type="button"
												aria-expanded={expanded}
												onClick={() => setOpen(expanded ? null : invoice.month)}
												className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left transition hover:bg-white/4 lg:px-5"
											>
												<ChevronDown
													className={cx("size-4 shrink-0 text-mute transition", expanded && "rotate-180")}
													aria-hidden
												/>
												<span className="min-w-0 flex-1">
													<span className="flex items-center gap-2 text-sm font-medium">
														<span className="capitalize">{monthLabel(invoice.month)}</span>
														<Badge tone={STATUS_TONE[invoice.status]}>{INVOICE_STATUS[invoice.status]}</Badge>
													</span>
													<span className="mt-0.5 block truncate text-xs text-mute">
														fecha {dayLabel(invoice.closing_date)} · vence {dayLabel(invoice.due_date)}
														{invoice.paid > 0 && invoice.remaining > 0 ? ` · pago ${brl(invoice.paid)}` : ""}
													</span>
												</span>
												<Money value={invoice.total} className="shrink-0 text-sm font-medium" />
											</button>
											{invoice.remaining > 0 && (
												<Button size="sm" variant="primary" onClick={() => setPaying(invoice)}>
													Pagar
												</Button>
											)}
										</div>
										{expanded && <InvoiceItems card={card.id} month={invoice.month} onEdit={setEditing} />}
									</li>
								);
							})}
						</ul>
					)
				}
			</Load>
			<Sheet open={paying !== null} onClose={() => setPaying(null)} title="Pagar fatura">
				{paying && <PayForm card={card} invoice={paying} onDone={() => setPaying(null)} />}
			</Sheet>
			<EditTxSheet tx={editing} onClose={() => setEditing(null)} />
		</Card>
	);
}

export default function CardsPage() {
	const state = useApi<CardT[]>("list_cards", { include_archived: true });
	const [selected, setSelected] = useState<number | null>(null);
	const [form, setForm] = useState<{ card: CardT | null } | null>(null);
	const current = state.data?.find((c) => c.id === selected) ?? state.data?.find((c) => !c.archived) ?? state.data?.[0];

	return (
		<>
			<PageHeader title="Cartões" subtitle="Limite, faturas e pagamentos">
				<Button variant="primary" onClick={() => setForm({ card: null })}>
					<Plus className="size-4" aria-hidden /> Novo cartão
				</Button>
			</PageHeader>
			<Load state={state} rows={4}>
				{(cards) =>
					cards.length === 0 ? (
						<Card>
							<Empty icon={CreditCard} title="Nenhum cartão cadastrado">
								Cadastre o primeiro para lançar compras, parcelar e acompanhar as faturas.
							</Empty>
						</Card>
					) : (
						<div className="space-y-4">
							<ul className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 lg:mx-0 lg:grid lg:grid-cols-3 lg:overflow-visible lg:px-0 lg:pb-0">
								{cards.map((card) => {
									const limit = card.limit_check?.limit ?? card.credit_limit;
									const use = limit ? (card.used_limit / limit) * 100 : 0;
									const active = current?.id === card.id;
									return (
										<li
											key={card.id}
											className="relative w-[85%] max-w-sm shrink-0 snap-center lg:w-auto lg:max-w-none"
										>
											<button
												type="button"
												aria-pressed={active}
												onClick={() => setSelected(card.id)}
												className={cx(
													"glass block w-full rounded-2xl p-4 text-left transition",
													active
														? "border-accent/50 shadow-[0_0_0_1px_rgb(197_255_61/0.25)]"
														: "hover:border-line-strong",
													card.archived && "opacity-55",
												)}
											>
												<span className="flex items-center gap-2 pr-10">
													<span className="truncate font-medium">{card.name}</span>
													<Badge tone={card.scope === "pj" ? "cyan" : "mute"}>{card.scope.toUpperCase()}</Badge>
													{card.archived && <Badge>Arquivado</Badge>}
												</span>
												<span className="mt-0.5 block truncate text-xs text-mute">
													{card.holder !== "eu" ? `${card.holder} · ` : ""}fecha dia {card.closing_day} · vence dia{" "}
													{card.due_day}
												</span>
												<span className="num mt-5 block text-2xl font-semibold">{brl(card.used_limit)}</span>
												<span className="mb-2 mt-0.5 block text-xs text-mute">
													{limit
														? `usado de ${brl(limit)} · livre ${brl(limit - card.used_limit)}`
														: "em aberto · sem limite informado"}
												</span>
												{limit ? (
													<Progress value={use} tone={use >= 90 ? "neg" : use >= 70 ? "warn" : "accent"} />
												) : null}
											</button>
											<IconButton
												label={`Editar ${card.name}`}
												className="absolute right-2 top-2"
												onClick={() => setForm({ card })}
											>
												<Pencil className="size-4" aria-hidden />
											</IconButton>
										</li>
									);
								})}
							</ul>
							{current?.limit_check?.warning && <Notice>{current.limit_check.warning}</Notice>}
							{current?.limit_check?.collateral_account && (
								<p className="text-xs text-mute">
									Limite garantido por {current.limit_check.collateral_account} (
									{brl(current.limit_check.collateral_balance ?? 0)}) + limite próprio de{" "}
									{brl(current.limit_check.own_limit ?? 0)}.
								</p>
							)}
							{current && <Invoices key={current.id} card={current} />}
						</div>
					)
				}
			</Load>
			<Sheet open={form !== null} onClose={() => setForm(null)} title={form?.card ? "Editar cartão" : "Novo cartão"}>
				{form && <CardForm card={form.card} onDone={() => setForm(null)} />}
			</Sheet>
		</>
	);
}
