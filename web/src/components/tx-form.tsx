"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { brl, dateBr, moneyText, parseMoney, TX_TYPE, today } from "@/lib/format";
import { type TxPreset, useStore, useSubmit } from "@/lib/store";
import type { Tx } from "@/lib/types";
import { Sheet, SheetForm } from "./sheet";
import { Button, ConfirmButton, MoneyField, Segmented, SelectField, TextAreaField, TextField } from "./ui";

const TYPES = [
	{ value: "expense", label: "Despesa" },
	{ value: "income", label: "Receita" },
] as const;
const NATURES = [
	{ value: "variable", label: "Variável" },
	{ value: "fixed", label: "Fixo" },
] as const;

/** Conta ou cartão num select só: "a:<id>" ou "c:<id>". */
export function OriginSelect({
	value,
	onValue,
	label = "Conta ou cartão",
	cards = true,
	empty,
}: {
	value: string;
	onValue: (value: string) => void;
	label?: string;
	cards?: boolean;
	empty?: string;
}) {
	const store = useStore();
	return (
		<SelectField label={label} value={value} onValue={onValue}>
			<option value="">{empty ?? "Escolha…"}</option>
			<optgroup label="Contas">
				{store.accounts.map((a) => (
					<option key={a.id} value={`a:${a.id}`}>
						{a.name} ({a.scope.toUpperCase()})
					</option>
				))}
			</optgroup>
			{cards && (
				<optgroup label="Cartões">
					{store.cards.map((c) => (
						<option key={c.id} value={`c:${c.id}`}>
							{c.name} ({c.scope.toUpperCase()})
						</option>
					))}
				</optgroup>
			)}
		</SelectField>
	);
}

/** "a:3" → { account: 3 }, "c:1" → { card: 1 } */
export function originRef(value: string): { account?: number; card?: number } {
	const id = Number(value.slice(2));
	if (!value || !id) return {};
	return value.startsWith("c:") ? { card: id } : { account: id };
}

export function CategorySelect({
	kind,
	value,
	onValue,
	empty = "Sem categoria",
}: {
	kind: "income" | "expense";
	value: string;
	onValue: (value: string) => void;
	empty?: string;
}) {
	const { categories } = useStore();
	return (
		<SelectField label="Categoria" value={value} onValue={onValue}>
			<option value="">{empty}</option>
			{categories
				.filter((c) => c.kind === kind)
				.map((c) => (
					<option key={c.id} value={c.name}>
						{c.name}
					</option>
				))}
		</SelectField>
	);
}

const LAST_ORIGIN = "whallet:origem";

function NewTxForm({ preset, onDone }: { preset: TxPreset; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const findOrigin = () => {
		const card = preset.card && store.cards.find((c) => c.name === preset.card);
		if (card) return `c:${card.id}`;
		const account = preset.account && store.accounts.find((a) => a.name === preset.account);
		if (account) return `a:${account.id}`;
		const last = typeof window === "undefined" ? null : window.localStorage.getItem(LAST_ORIGIN);
		const exists =
			last &&
			(last.startsWith("c:") ? store.cards : store.accounts).some(
				(x: { id: number }) => x.id === Number(last.slice(2)),
			);
		return exists ? (last as string) : "";
	};
	const [form, setForm] = useState({
		type: preset.type ?? ("expense" as "income" | "expense"),
		amount: moneyText(preset.amount),
		description: preset.description ?? "",
		date: preset.date ?? today(),
		origin: findOrigin(),
		installments: String(preset.installments ?? 1),
		status: "auto",
		category: preset.category ?? "",
		scope: "",
		nature: "variable" as "variable" | "fixed",
		counterparty: preset.counterparty ?? "",
		notes: preset.notes ?? "",
	});
	const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
		setForm((f) => ({ ...f, [key]: value }));
	const onCard = form.origin.startsWith("c:");
	const amount = parseMoney(form.amount);
	const parcels = Number(form.installments) || 1;

	const save = () =>
		submit.run(async () => {
			if (!amount || amount <= 0) throw new Error("Informe um valor maior que zero.");
			if (!form.description.trim()) throw new Error("Informe a descrição.");
			if (!form.origin) throw new Error("Escolha a conta ou o cartão.");
			const created = await api<Tx[]>("create_transaction", {
				type: form.type,
				amount,
				date: form.date || undefined,
				description: form.description.trim(),
				...originRef(form.origin),
				installments: onCard && form.type === "expense" && parcels > 1 ? parcels : undefined,
				status: !onCard && form.status !== "auto" ? form.status : undefined,
				category: form.category || undefined,
				scope: form.scope || undefined,
				nature: form.nature,
				counterparty: form.counterparty.trim() || undefined,
				notes: form.notes.trim() || undefined,
			});
			window.localStorage.setItem(LAST_ORIGIN, form.origin);
			store.changed(created.length > 1 ? `Lançado em ${created.length} parcelas` : "Lançamento criado");
			onDone();
		});

	return (
		<SheetForm onSubmit={save} busy={submit.busy} error={submit.error} submit="Lançar">
			<Segmented
				full
				label="Tipo"
				value={form.type}
				options={TYPES}
				onChange={(type) => setForm((f) => ({ ...f, type, category: "" }))}
			/>
			<div className="grid grid-cols-2 gap-3">
				<MoneyField label="Valor" value={form.amount} onValue={(v) => set("amount", v)} data-autofocus required />
				<TextField label="Data" type="date" value={form.date} onValue={(v) => set("date", v)} required />
			</div>
			<TextField
				label="Descrição"
				value={form.description}
				onValue={(v) => set("description", v)}
				placeholder={form.type === "expense" ? "Ex.: mercado da semana" : "Ex.: NF de outubro"}
				maxLength={300}
				required
			/>
			<OriginSelect value={form.origin} onValue={(v) => set("origin", v)} />
			<div className="grid grid-cols-2 gap-3">
				<CategorySelect kind={form.type} value={form.category} onValue={(v) => set("category", v)} />
				{onCard && form.type === "expense" ? (
					<SelectField
						label="Parcelas"
						value={form.installments}
						onValue={(v) => set("installments", v)}
						hint={amount && parcels > 1 ? `${parcels}× de ${brl(amount / parcels)}` : undefined}
					>
						{Array.from({ length: 48 }, (_, i) => i + 1).map((n) => (
							<option key={n} value={n}>
								{n === 1 ? "À vista" : `${n}×`}
							</option>
						))}
					</SelectField>
				) : (
					<SelectField label="Situação" value={form.status} onValue={(v) => set("status", v)} disabled={onCard}>
						<option value="auto">Pela data</option>
						<option value="paid">{form.type === "income" ? "Recebido" : "Pago"}</option>
						<option value="pending">Pendente</option>
					</SelectField>
				)}
			</div>
			<details className="group rounded-xl border border-line">
				<summary className="list-none px-3 py-2.5 text-sm text-mute transition hover:text-ink">
					Mais detalhes <span className="text-dim group-open:hidden">· PF/PJ, fixo, estabelecimento, notas</span>
				</summary>
				<div className="space-y-4 border-t border-line p-3">
					<div className="grid grid-cols-2 gap-3">
						<SelectField label="PF ou PJ" value={form.scope} onValue={(v) => set("scope", v)}>
							<option value="">O da conta/cartão</option>
							<option value="pf">PF</option>
							<option value="pj">PJ</option>
						</SelectField>
						<SelectField label="Natureza" value={form.nature} onValue={(v) => set("nature", v as "fixed" | "variable")}>
							{NATURES.map((n) => (
								<option key={n.value} value={n.value}>
									{n.label}
								</option>
							))}
						</SelectField>
					</div>
					<TextField
						label={form.type === "income" ? "Cliente ou pagador" : "Estabelecimento"}
						value={form.counterparty}
						onValue={(v) => set("counterparty", v)}
						maxLength={200}
					/>
					<TextAreaField label="Notas" value={form.notes} onValue={(v) => set("notes", v)} maxLength={2000} />
				</div>
			</details>
		</SheetForm>
	);
}

/** Folha global de novo lançamento (aberta pelo "+" e por outras telas via store.newTx). */
export function NewTxSheet() {
	const store = useStore();
	return (
		<Sheet open={store.txPreset !== null} onClose={store.closeTx} title="Novo lançamento">
			{store.txPreset && <NewTxForm preset={store.txPreset} onDone={store.closeTx} />}
		</Sheet>
	);
}

function EditTxForm({ tx, onDone }: { tx: Tx; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const kind = tx.type === "income" || tx.type === "transfer_in" ? "income" : "expense";
	const original = {
		amount: moneyText(tx.amount),
		date: tx.date,
		description: tx.description,
		category: tx.category ?? "",
		scope: tx.scope as string,
		nature: tx.nature as string,
		status: tx.status as string,
		counterparty: tx.counterparty ?? "",
		notes: tx.notes ?? "",
	};
	const [form, setForm] = useState(original);
	const set = <K extends keyof typeof form>(key: K, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const onCard = tx.card !== null && tx.type !== "card_payment";
	const grouped = tx.group_id !== null;

	const save = () =>
		submit.run(async () => {
			// Só o que mudou: reenviar a data de uma compra no cartão recalcularia a fatura.
			const body: Record<string, unknown> = {};
			if (form.amount !== original.amount) {
				const amount = parseMoney(form.amount);
				if (!amount || amount <= 0) throw new Error("Informe um valor maior que zero.");
				body.amount = amount;
			}
			if (form.date !== original.date) body.date = form.date;
			if (form.description.trim() !== original.description) body.description = form.description.trim();
			if (form.category !== original.category) body.category = form.category || null;
			if (form.scope !== original.scope) body.scope = form.scope;
			if (form.nature !== original.nature) body.nature = form.nature;
			if (form.status !== original.status) body.status = form.status;
			if (form.counterparty.trim() !== original.counterparty) body.counterparty = form.counterparty.trim() || null;
			if (form.notes.trim() !== original.notes) body.notes = form.notes.trim() || null;
			if (Object.keys(body).length) {
				await api("update_transaction", { id: tx.id, ...body });
				store.changed("Lançamento atualizado");
			}
			onDone();
		});
	const remove = () =>
		submit.run(async () => {
			const res = await api<{ deleted: number }>("delete_transaction", { id: tx.id });
			store.changed(res.deleted > 1 ? `${res.deleted} lançamentos apagados` : "Lançamento apagado");
			onDone();
		});
	const markPaid = () =>
		submit.run(async () => {
			await api("update_transaction", { id: tx.id, status: "paid" });
			store.changed(tx.type === "income" ? "Marcado como recebido" : "Marcado como pago");
			onDone();
		});

	return (
		<SheetForm
			onSubmit={save}
			busy={submit.busy}
			error={submit.error}
			extra={
				<ConfirmButton onConfirm={remove} disabled={submit.busy} confirm={grouped ? "Apagar todas?" : "Apagar mesmo?"}>
					Apagar
				</ConfirmButton>
			}
		>
			<p className="text-sm text-mute">
				{TX_TYPE[tx.type]} · {tx.card ?? tx.account}
				{tx.installment && ` · parcela ${tx.installment}`}
				{tx.invoice_month && ` · fatura ${tx.invoice_month.slice(5)}/${tx.invoice_month.slice(0, 4)}`}
			</p>
			{tx.status === "pending" && !onCard && (
				<Button variant="primary" className="w-full" onClick={markPaid} disabled={submit.busy}>
					<Check className="size-4" aria-hidden />
					{tx.type === "income" ? "Marcar como recebido" : "Marcar como pago"}
				</Button>
			)}
			<div className="grid grid-cols-2 gap-3">
				<MoneyField label="Valor" value={form.amount} onValue={(v) => set("amount", v)} />
				<TextField label="Data" type="date" value={form.date} onValue={(v) => set("date", v)} />
			</div>
			<TextField label="Descrição" value={form.description} onValue={(v) => set("description", v)} maxLength={300} />
			<div className="grid grid-cols-2 gap-3">
				{tx.type !== "card_payment" && (
					<CategorySelect kind={kind} value={form.category} onValue={(v) => set("category", v)} />
				)}
				{!onCard && (
					<SelectField label="Situação" value={form.status} onValue={(v) => set("status", v)}>
						<option value="paid">{kind === "income" ? "Recebido" : "Pago"}</option>
						<option value="pending">Pendente</option>
					</SelectField>
				)}
				<SelectField label="PF ou PJ" value={form.scope} onValue={(v) => set("scope", v)}>
					<option value="pf">PF</option>
					<option value="pj">PJ</option>
				</SelectField>
				<SelectField label="Natureza" value={form.nature} onValue={(v) => set("nature", v)}>
					{NATURES.map((n) => (
						<option key={n.value} value={n.value}>
							{n.label}
						</option>
					))}
				</SelectField>
			</div>
			<TextField
				label={kind === "income" ? "Cliente ou pagador" : "Estabelecimento"}
				value={form.counterparty}
				onValue={(v) => set("counterparty", v)}
				maxLength={200}
			/>
			<TextAreaField label="Notas" value={form.notes} onValue={(v) => set("notes", v)} maxLength={2000} />
			{grouped && (
				<p className="text-xs text-dim">
					{tx.installment
						? "Compra parcelada: a edição vale só para esta parcela; apagar remove todas as parcelas."
						: "Transferência: a edição vale só para este lado; apagar remove os dois lados."}
				</p>
			)}
			{tx.recurring_id !== null && <p className="text-xs text-dim">Criado por uma recorrência em {dateBr(tx.date)}.</p>}
		</SheetForm>
	);
}

export function EditTxSheet({ tx, onClose }: { tx: Tx | null; onClose: () => void }) {
	return (
		<Sheet open={tx !== null} onClose={onClose} title="Editar lançamento">
			{tx && <EditTxForm key={tx.id} tx={tx} onDone={onClose} />}
		</Sheet>
	);
}

function TransferForm({ onDone }: { onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const [form, setForm] = useState({
		from: "",
		to: "",
		amount: "",
		date: today(),
		description: "Transferência",
		category: "",
		notes: "",
	});
	const set = <K extends keyof typeof form>(key: K, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const account = (value: string) => store.accounts.find((a) => a.id === Number(value.slice(2)));
	const from = account(form.from);
	const to = account(form.to);
	const crossScope = from !== undefined && to !== undefined && from.scope !== to.scope;
	// Categoria de transferência precisa existir como receita e como despesa (pró-labore, lucros).
	const both = store.categories
		.filter((c) => c.kind === "expense" && store.categories.some((o) => o.kind === "income" && o.name === c.name))
		.map((c) => c.name);

	const save = () =>
		submit.run(async () => {
			const amount = parseMoney(form.amount);
			if (!amount || amount <= 0) throw new Error("Informe um valor maior que zero.");
			if (!from || !to) throw new Error("Escolha a conta de origem e a de destino.");
			await api("create_transfer", {
				from: from.id,
				to: to.id,
				amount,
				date: form.date || undefined,
				description: form.description.trim() || undefined,
				category: crossScope && form.category ? form.category : undefined,
				notes: form.notes.trim() || undefined,
			});
			store.changed("Transferência registrada");
			onDone();
		});

	return (
		<SheetForm onSubmit={save} busy={submit.busy} error={submit.error} submit="Transferir">
			<OriginSelect label="De" cards={false} value={form.from} onValue={(v) => set("from", v)} />
			<OriginSelect label="Para" cards={false} value={form.to} onValue={(v) => set("to", v)} />
			<div className="grid grid-cols-2 gap-3">
				<MoneyField label="Valor" value={form.amount} onValue={(v) => set("amount", v)} />
				<TextField label="Data" type="date" value={form.date} onValue={(v) => set("date", v)} />
			</div>
			<TextField label="Descrição" value={form.description} onValue={(v) => set("description", v)} maxLength={300} />
			{crossScope && (
				<SelectField
					label="Categoria (entra no DRE)"
					value={form.category}
					onValue={(v) => set("category", v)}
					hint="Pró-labore e distribuição de lucros aparecem como distribuição na PJ e receita na PF."
				>
					<option value="">Sem categoria (só movimentação)</option>
					{both.map((name) => (
						<option key={name} value={name}>
							{name}
						</option>
					))}
				</SelectField>
			)}
			<TextAreaField label="Notas" value={form.notes} onValue={(v) => set("notes", v)} maxLength={2000} />
		</SheetForm>
	);
}

export function TransferSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
	return (
		<Sheet open={open} onClose={onClose} title="Transferência entre contas">
			<TransferForm onDone={onClose} />
		</Sheet>
	);
}
