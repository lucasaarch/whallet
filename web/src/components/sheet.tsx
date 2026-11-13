"use client";

import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { Button, cx, ErrorBox, IconButton } from "./ui";

/**
 * <dialog> modal controlado por `open`: foco preso e Esc são do navegador; toque fora do painel fecha.
 * Ao abrir, o foco vai para `[data-autofocus]` ou para o painel; ao fechar, volta para quem abriu.
 * Serve para folhas, seletores e confirmações, inclusive um dentro do outro.
 */
export function useModal(open: boolean, onClose: () => void) {
	const dialog = useRef<HTMLDialogElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const el = dialog.current;
		if (!el) return;
		if (open && !el.open) {
			el.showModal();
			(el.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current)?.focus();
		}
		if (!open && el.open) el.close();
	}, [open]);
	useEffect(() => {
		const el = dialog.current;
		if (!el) return;
		// composedPath e não contains: o alvo pode já ter saído da página (um seletor aninhado que fechou no mesmo clique).
		const outside = (event: MouseEvent) => {
			if (panel.current && !event.composedPath().includes(panel.current)) onClose();
		};
		el.addEventListener("click", outside);
		return () => el.removeEventListener("click", outside);
	}, [onClose]);
	return { dialog, panel };
}

/**
 * Folha: sobe de baixo no celular e vira diálogo central no desktop.
 * O conteúdo só existe enquanto está aberta.
 */
export function Sheet({
	open,
	onClose,
	title,
	children,
	wide,
}: {
	open: boolean;
	onClose: () => void;
	title: string;
	children: ReactNode;
	wide?: boolean;
}) {
	const { dialog, panel } = useModal(open, onClose);

	return (
		<dialog
			ref={dialog}
			// O `close` de um seletor ou confirmação aberto aqui dentro também chega; só o da própria folha vale.
			onClose={(event) => event.target === event.currentTarget && onClose()}
			aria-label={title}
			className="fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden bg-transparent p-0"
		>
			{open && (
				<div className="flex h-full items-end justify-center lg:items-center lg:p-6">
					<div
						ref={panel}
						tabIndex={-1}
						className={cx(
							"relative flex max-h-[92dvh] outline-none w-full animate-rise flex-col rounded-t-2xl border border-b-0 border-line-strong bg-panel shadow-2xl lg:max-h-[88dvh] lg:animate-pop lg:rounded-2xl lg:border-b",
							wide ? "lg:max-w-2xl" : "lg:max-w-lg",
						)}
					>
						<div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-white/15 lg:hidden" aria-hidden />
						<div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-3 lg:pt-4">
							<h2 className="truncate text-lg font-semibold tracking-tight">{title}</h2>
							<IconButton label="Fechar" onClick={onClose} className="-mr-2">
								<X className="size-5" aria-hidden />
							</IconButton>
						</div>
						{children}
					</div>
				</div>
			)}
		</dialog>
	);
}

/** Corpo de formulário dentro da folha: campos roláveis e rodapé fixo com as ações. */
export function SheetForm({
	onSubmit,
	children,
	error,
	busy,
	submit = "Salvar",
	extra,
}: {
	onSubmit: () => void;
	children: ReactNode;
	error?: string | null;
	busy?: boolean;
	submit?: string;
	extra?: ReactNode;
}) {
	const handle = (event: FormEvent) => {
		event.preventDefault();
		if (!busy) onSubmit();
	};
	return (
		<form onSubmit={handle} className="flex min-h-0 flex-1 flex-col" noValidate>
			<div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-3">{children}</div>
			<div className="sheet-bottom shrink-0 space-y-3 border-t border-line px-5 pt-3">
				{error && <ErrorBox message={error} />}
				<div className="flex items-center gap-2">
					{extra}
					<Button type="submit" variant="primary" disabled={busy} className="ml-auto min-w-28">
						{busy ? "Salvando…" : submit}
					</Button>
				</div>
			</div>
		</form>
	);
}

export const SheetBody = ({ children }: { children: ReactNode }) => (
	<div className="sheet-bottom min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pt-3">{children}</div>
);
