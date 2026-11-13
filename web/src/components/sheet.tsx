"use client";

import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef } from "react";
import { Button, cx, ErrorBox, IconButton } from "./ui";

/**
 * Folha: sobe de baixo no celular e vira diálogo central no desktop.
 * Usa <dialog> nativo (foco preso, Esc fecha). O conteúdo só existe enquanto está aberta.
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
	const ref = useRef<HTMLDialogElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		if (open && !dialog.open) {
			dialog.showModal();
			// Foco no campo principal, se houver; senão no painel (não no botão de fechar).
			(dialog.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current)?.focus();
		}
		if (!open && dialog.open) dialog.close();
	}, [open]);
	// Toque fora do painel fecha.
	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		const outside = (event: MouseEvent) => {
			if (panel.current && !panel.current.contains(event.target as Node)) onClose();
		};
		dialog.addEventListener("click", outside);
		return () => dialog.removeEventListener("click", outside);
	}, [onClose]);

	return (
		<dialog
			ref={ref}
			onClose={onClose}
			aria-label={title}
			className="fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden bg-transparent p-0"
		>
			{open && (
				<div className="flex h-full items-end justify-center lg:items-center lg:p-6">
					<div
						ref={panel}
						tabIndex={-1}
						className={cx(
							"relative flex max-h-[92dvh] outline-none w-full animate-rise flex-col rounded-t-3xl border border-b-0 border-line-strong bg-panel shadow-2xl lg:max-h-[88dvh] lg:animate-pop lg:rounded-3xl lg:border-b",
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
			<div className="safe-bottom shrink-0 space-y-3 border-t border-line px-5 pt-3 lg:pb-4">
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
	<div className="safe-bottom min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pt-3 lg:pb-5">
		{children}
	</div>
);
