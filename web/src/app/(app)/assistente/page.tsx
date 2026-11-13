"use client";

import { ImagePlus, ScanLine, Send, Sparkles } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Badge, Button, Card, cx, ErrorBox, PageHeader, Segmented, TextAreaField, TextField } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { brl, dateBr } from "@/lib/format";
import { useStore, useSubmit } from "@/lib/store";
import type { Receipt } from "@/lib/types";

type Message = { id: number; role: "user" | "assistant" | "error"; text: string };

const SUGGESTIONS = [
	"Onde posso cortar gastos este mês?",
	"Dá para comprar algo de R$ 3.000 em 10x?",
	"Como está minha reserva de emergência?",
];

function Chat() {
	const [messages, setMessages] = useState<Message[]>([]);
	const [question, setQuestion] = useState("");
	const [busy, setBusy] = useState(false);
	const end = useRef<HTMLDivElement>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: rola para o fim a cada mensagem nova
	useEffect(() => {
		end.current?.scrollIntoView({ block: "nearest" });
	}, [messages, busy]);

	const ask = async (text: string) => {
		const clean = text.trim();
		if (busy || clean.length < 3) return;
		setMessages((m) => [...m, { id: Date.now(), role: "user", text: clean }]);
		setQuestion("");
		setBusy(true);
		try {
			const res = await api<{ answer: string }>("ask_advisor", { question: clean });
			setMessages((m) => [...m, { id: Date.now(), role: "assistant", text: res.answer }]);
		} catch (error) {
			setMessages((m) => [...m, { id: Date.now(), role: "error", text: errorText(error) }]);
		} finally {
			setBusy(false);
		}
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		ask(question);
	};

	return (
		<Card pad={false} className="flex flex-col">
			<div
				className="min-h-64 flex-1 space-y-3 overflow-y-auto px-4 py-4 lg:max-h-[60dvh] lg:min-h-96 lg:px-5"
				aria-live="polite"
			>
				{messages.length === 0 && (
					<div className="flex flex-col items-center px-2 py-6 text-center">
						<div className="glow mb-3 grid size-12 place-items-center rounded-2xl bg-accent text-accent-ink">
							<Sparkles className="size-5" aria-hidden />
						</div>
						<p className="font-medium">Pergunte sobre o seu dinheiro</p>
						<p className="mt-1 max-w-sm text-sm text-mute">
							A resposta usa o panorama atual, os últimos meses, a projeção de caixa e a reserva.
						</p>
						<div className="mt-4 flex flex-wrap justify-center gap-2">
							{SUGGESTIONS.map((s) => (
								<button
									key={s}
									type="button"
									onClick={() => ask(s)}
									className="rounded-full border border-line bg-white/4 px-3 py-1.5 text-xs text-mute transition hover:border-line-strong hover:text-ink"
								>
									{s}
								</button>
							))}
						</div>
					</div>
				)}
				{messages.map((m) => (
					<div key={m.id} className={cx("flex", m.role === "user" ? "justify-end" : "justify-start")}>
						<p
							role={m.role === "error" ? "alert" : undefined}
							className={cx(
								"max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed",
								m.role === "user" && "rounded-br-md bg-accent text-accent-ink",
								m.role === "assistant" && "rounded-bl-md border border-line bg-white/5",
								m.role === "error" && "rounded-bl-md border border-neg/30 bg-neg/10 text-neg",
							)}
						>
							{m.text}
						</p>
					</div>
				))}
				{busy && (
					<div className="flex justify-start">
						<p className="animate-pulse rounded-2xl rounded-bl-md border border-line bg-white/5 px-3.5 py-2.5 text-sm text-mute">
							Pensando…
						</p>
					</div>
				)}
				<div ref={end} />
			</div>
			<form onSubmit={submit} className="flex items-end gap-2 border-t border-line p-3">
				<textarea
					aria-label="Sua pergunta"
					rows={1}
					maxLength={4000}
					placeholder="Escreva sua pergunta…"
					className="field h-auto max-h-32 min-h-11 flex-1 resize-none py-2.5"
					value={question}
					onChange={(e) => setQuestion(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							ask(question);
						}
					}}
				/>
				<Button
					type="submit"
					variant="primary"
					disabled={busy || question.trim().length < 3}
					aria-label="Enviar pergunta"
				>
					<Send className="size-4" aria-hidden />
				</Button>
			</form>
		</Card>
	);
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

const PAYMENT: Record<string, string> = {
	pix: "Pix",
	credit: "Cartão de crédito",
	debit: "Cartão de débito",
	cash: "Dinheiro",
	boleto: "Boleto",
	transfer: "Transferência",
	other: "Outra forma",
};

function ReceiptReader() {
	const store = useStore();
	const submit = useSubmit();
	const [file, setFile] = useState<File | null>(null);
	const [preview, setPreview] = useState<string | null>(null);
	const [text, setText] = useState("");
	const [hint, setHint] = useState("");
	const [receipt, setReceipt] = useState<Receipt | null>(null);

	useEffect(() => {
		if (!file) return setPreview(null);
		const url = URL.createObjectURL(file);
		setPreview(url);
		return () => URL.revokeObjectURL(url);
	}, [file]);

	const read = () =>
		submit.run(async () => {
			if (!file && !text.trim()) throw new Error("Envie a foto do comprovante ou cole o texto dele.");
			setReceipt(null);
			const res = await api<{ extracted: Receipt }>("read_receipt", {
				...(file ? { image_base64: await toJpegBase64(file), mime_type: "image/jpeg" } : { text: text.trim() }),
				hint: hint.trim() || undefined,
			});
			setReceipt(res.extracted);
		});
	const launch = (r: Receipt) =>
		store.newTx({
			type: r.type,
			amount: r.amount,
			date: r.date ?? undefined,
			description: r.description,
			// Só categorias que existem para o tipo: a IA pode sugerir outra.
			category: store.categories.some((c) => c.name === r.category && c.kind === r.type) ? r.category : null,
			counterparty: r.counterparty,
			notes: r.notes,
			installments: r.installments > 1 ? r.installments : undefined,
		});

	return (
		<Card title="Ler comprovante">
			<div className="space-y-4">
				<label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed border-line-strong bg-white/3 px-4 py-6 text-center transition hover:border-accent/50 hover:bg-accent/4">
					{preview ? (
						// biome-ignore lint/performance/noImgElement: prévia local (blob:), sem otimização do Next no export
						<img src={preview} alt="Prévia do comprovante" className="max-h-48 rounded-xl object-contain" />
					) : (
						<ImagePlus className="size-7 text-mute" aria-hidden />
					)}
					<span className="text-sm font-medium">{file ? file.name : "Enviar foto, print ou nota"}</span>
					<span className="text-xs text-mute">JPG ou PNG · Pix, cupom, boleto, fatura</span>
					<input
						type="file"
						accept="image/jpeg,image/png"
						className="sr-only"
						onChange={(e) => {
							setFile(e.target.files?.[0] ?? null);
							setReceipt(null);
						}}
					/>
				</label>
				{!file && (
					<TextAreaField
						label="Ou cole o texto do comprovante"
						value={text}
						onValue={setText}
						maxLength={20000}
						placeholder="Ex.: Pix enviado para Padaria Aurora, R$ 32,50, 12/11/2026"
					/>
				)}
				<TextField
					label="Contexto (opcional)"
					value={hint}
					onValue={setHint}
					maxLength={1000}
					placeholder="Ex.: isso é da PJ, almoço com cliente"
				/>
				{submit.error && <ErrorBox message={submit.error} />}
				<Button className="w-full" onClick={read} disabled={submit.busy}>
					<ScanLine className="size-4 text-accent" aria-hidden />
					{submit.busy ? "Lendo…" : "Ler comprovante"}
				</Button>
				{receipt && (
					<div className="space-y-3 rounded-xl border border-accent/25 bg-accent/5 p-4">
						<div className="flex items-start justify-between gap-3">
							<div className="min-w-0">
								<p className="truncate font-medium">{receipt.description}</p>
								<p className="mt-0.5 text-xs text-mute">
									{receipt.type === "income" ? "Receita" : "Despesa"}
									{receipt.date ? ` · ${dateBr(receipt.date)}` : ""}
									{receipt.counterparty ? ` · ${receipt.counterparty}` : ""}
								</p>
							</div>
							<p className="num shrink-0 text-lg font-semibold">{brl(receipt.amount)}</p>
						</div>
						<div className="flex flex-wrap gap-1.5">
							{receipt.category && <Badge tone="accent">{receipt.category}</Badge>}
							<Badge>{PAYMENT[receipt.payment_method] ?? receipt.payment_method}</Badge>
							{receipt.installments > 1 && <Badge>{receipt.installments}×</Badge>}
							{receipt.card_last_digits && <Badge>final {receipt.card_last_digits}</Badge>}
							<Badge tone={receipt.confidence >= 0.7 ? "cyan" : "warn"}>
								confiança {Math.round(receipt.confidence * 100)}%
							</Badge>
						</div>
						{receipt.items.length > 0 && (
							<ul className="space-y-1 border-t border-line pt-3 text-sm">
								{receipt.items.map((item, i) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: itens do cupom podem se repetir
									<li key={i} className="flex justify-between gap-3">
										<span className="min-w-0 truncate text-mute">{item.description}</span>
										<span className="num shrink-0">{brl(item.amount)}</span>
									</li>
								))}
							</ul>
						)}
						{receipt.notes && <p className="text-xs text-mute">{receipt.notes}</p>}
						<Button variant="primary" className="w-full" onClick={() => launch(receipt)}>
							Lançar com esses dados
						</Button>
						<p className="text-center text-[11px] text-dim">Você confere conta, categoria e valor antes de salvar.</p>
					</div>
				)}
			</div>
		</Card>
	);
}

const VIEWS = [
	{ value: "chat", label: "Conversa" },
	{ value: "receipt", label: "Comprovante" },
] as const;

export default function AssistantPage() {
	const [view, setView] = useState<(typeof VIEWS)[number]["value"]>("chat");
	return (
		<>
			<PageHeader title="Assistente" subtitle="Pergunte ao Grok ou mande um comprovante para lançar" />
			<div className="mb-4 lg:hidden">
				<Segmented full label="Modo" value={view} onChange={setView} options={VIEWS} />
			</div>
			<div className="grid gap-4 lg:grid-cols-12">
				<div className={cx("lg:col-span-7 lg:block", view !== "chat" && "hidden")}>
					<Chat />
				</div>
				<div className={cx("lg:col-span-5 lg:block", view !== "receipt" && "hidden")}>
					<ReceiptReader />
				</div>
			</div>
		</>
	);
}
