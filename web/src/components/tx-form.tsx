"use client";

import { Check, ScanLine } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { brl, dateBr, moneyText, parseMoney, TX_TYPE, today } from "@/lib/format";
import { type TxPreset, useStore, useSubmit } from "@/lib/store";
import type { Receipt, Tx } from "@/lib/types";
import { ConfirmButton } from "./confirm";
import { DateField, type Option, SelectField } from "./picker";
import { Sheet, SheetForm } from "./sheet";
import { Button, ErrorBox, MoneyField, Notice, Segmented, TextAreaField, TextField } from "./ui";

const TYPES = [
	{ value: "expense", label: "Despesa" },
	{ value: "income", label: "Receita" },
] as const;
export const NATURES: Option[] = [
	{ value: "variable", label: "Variável" },
	{ value: "fixed", label: "Fixo" },
];
export const SCOPES: Option[] = [
	{ value: "pf", label: "PF" },
	{ value: "pj", label: "PJ" },
];
const INSTALLMENTS: Option[] = Array.from({ length: 48 }, (_, i) => ({
	value: String(i + 1),
	label: i ? `${i + 1}×` : "À vista",
}));

/** Conta ou cartão num seletor só: "a:<id>" ou "c:<id>". */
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
	const named = (x: { name: string; scope: string }) => `${x.name} (${x.scope.toUpperCase()})`;
	// Com `empty`, "nenhuma" é uma escolha de verdade (filtros, campos opcionais).
	const options: Option[] = [
		...(empty ? [{ value: "", label: empty }] : []),
		...store.accounts.map((a) => ({ value: `a:${a.id}`, label: named(a), group: "Contas" })),
		...(cards ? store.cards.map((c) => ({ value: `c:${c.id}`, label: named(c), group: "Cartões" })) : []),
	];
	return <SelectField label={label} value={value} onValue={onValue} options={options} />;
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
	const options = [
		{ value: "", label: empty },
		...categories.filter((c) => c.kind === kind).map((c) => ({ value: c.name, label: c.name })),
	];
	return <SelectField label="Categoria" value={value} onValue={onValue} options={options} />;
}

/** Reduz a foto e devolve JPEG em base64 (sem o prefixo data:). */
async function toJpegBase64(file: File): Promise<string> {
	try {
		const bitmap = await createImageBitmap(file);
		const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(bitmap.width * scale);
		canvas.height = Math.round(bitmap.height * scale);
		canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
	} catch {
		throw new Error("Não consegui abrir a imagem. Envie uma foto em JPG ou PNG.");
	}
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

	// Comprovante: a IA só preenche o formulário; nada é lançado antes do "Lançar".
	const receipt = useSubmit();
	const fileInput = useRef<HTMLInputElement>(null);
	const [confidence, setConfidence] = useState<number | null>(null);
	const readReceipt = (file: File) =>
		receipt.run(async () => {
			const { extracted: r } = await api<{ extracted: Receipt }>("read_receipt", {
				image_base64: await toJpegBase64(file),
				mime_type: "image/jpeg",
			});
			setConfidence(r.confidence);
			setForm((f) => ({
				...f,
				type: r.type,
				amount: moneyText(r.amount),
				date: r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : f.date,
				description: r.description,
				// Só categorias que existem para o tipo: a IA pode sugerir outra.
				category: store.categories.some((c) => c.name === r.category && c.kind === r.type) ? (r.category ?? "") : "",
				installments: String(Math.min(48, Math.max(1, Math.round(r.installments) || 1))),
				counterparty: r.counterparty ?? "",
				notes: r.notes ?? "",
			}));
		});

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
			<div className="space-y-2">
				<input
					ref={fileInput}
					type="file"
					accept="image/jpeg,image/png"
					hidden
					onChange={(event) => {
						const file = event.target.files?.[0];
						event.target.value = "";
						if (file) readReceipt(file);
					}}
				/>
				<Button className="w-full" onClick={() => fileInput.current?.click()} disabled={receipt.busy}>
					<ScanLine className="size-4 text-accent" aria-hidden />
					{receipt.busy ? "Lendo o comprovante…" : "Ler comprovante"}
				</Button>
				{receipt.error && <ErrorBox message={receipt.error} />}
				{confidence !== null && !receipt.busy && !receipt.error && (
					<Notice tone={confidence >= 0.7 ? "info" : "warn"}>
						Campos preenchidos pelo comprovante (confiança {Math.round(confidence * 100)}%). Confira valor, conta e
						categoria antes de lançar.
					</Notice>
				)}
			</div>
			<Segmented
				full
				label="Tipo"
				value={form.type}
				options={TYPES}
				onChange={(type) => setForm((f) => ({ ...f, type, category: "" }))}
			/>
			<div className="grid grid-cols-2 gap-3">
				<MoneyField label="Valor" value={form.amount} onValue={(v) => set("amount", v)} data-autofocus required />
				<DateField label="Data" value={form.date} onValue={(v) => set("date", v)} />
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
						options={INSTALLMENTS}
					/>
				) : (
					<SelectField
						label="Situação"
						value={form.status}
						onValue={(v) => set("status", v)}
						disabled={onCard}
						options={[
							{ value: "auto", label: "Pela data" },
							{ value: "paid", label: form.type === "income" ? "Recebido" : "Pago" },
							{ value: "pending", label: "Pendente" },
						]}
					/>
				)}
			</div>
			<details className="group rounded-xl border border-line">
				<summary className="list-none px-3 py-2.5 text-sm text-mute transition hover:text-ink">
					Mais detalhes <span className="text-dim group-open:hidden">· PF/PJ, fixo, estabelecimento, notas</span>
				</summary>
				<div className="space-y-4 border-t border-line p-3">
					<div className="grid grid-cols-2 gap-3">
						<SelectField
							label="PF ou PJ"
							value={form.scope}
							onValue={(v) => set("scope", v)}
							options={[{ value: "", label: "O da conta/cartão" }, ...SCOPES]}
						/>
						<SelectField
							label="Natureza"
							value={form.nature}
							onValue={(v) => set("nature", v as "fixed" | "variable")}
							options={NATURES}
						/>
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
				<ConfirmButton
					onConfirm={remove}
					disabled={submit.busy}
					title={
						!grouped ? "Apagar lançamento?" : tx.installment ? "Apagar todas as parcelas?" : "Apagar a transferência?"
					}
					message={
						!grouped
							? `"${tx.description}" sai do extrato. Não dá para desfazer.`
							: tx.installment
								? "Todas as parcelas desta compra saem das faturas. Não dá para desfazer."
								: "Os dois lados da transferência são apagados. Não dá para desfazer."
					}
				>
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
				<DateField label="Data" value={form.date} onValue={(v) => set("date", v)} />
			</div>
			<TextField label="Descrição" value={form.description} onValue={(v) => set("description", v)} maxLength={300} />
			<div className="grid grid-cols-2 gap-3">
				{tx.type !== "card_payment" && (
					<CategorySelect kind={kind} value={form.category} onValue={(v) => set("category", v)} />
				)}
				{!onCard && (
					<SelectField
						label="Situação"
						value={form.status}
						onValue={(v) => set("status", v)}
						options={[
							{ value: "paid", label: kind === "income" ? "Recebido" : "Pago" },
							{ value: "pending", label: "Pendente" },
						]}
					/>
				)}
				<SelectField label="PF ou PJ" value={form.scope} onValue={(v) => set("scope", v)} options={SCOPES} />
				<SelectField label="Natureza" value={form.nature} onValue={(v) => set("nature", v)} options={NATURES} />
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
				<DateField label="Data" value={form.date} onValue={(v) => set("date", v)} />
			</div>
			<TextField label="Descrição" value={form.description} onValue={(v) => set("description", v)} maxLength={300} />
			{crossScope && (
				<SelectField
					label="Categoria (entra no DRE)"
					value={form.category}
					onValue={(v) => set("category", v)}
					hint="Pró-labore e distribuição de lucros aparecem como distribuição na PJ e receita na PF."
					options={[
						{ value: "", label: "Sem categoria (só movimentação)" },
						...both.map((name) => ({ value: name, label: name })),
					]}
				/>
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
