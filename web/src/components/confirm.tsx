"use client";

import { TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useId, useState } from "react";
import { useModal } from "./sheet";
import { Button, type ButtonProps } from "./ui";

/** Confirmação antes de uma ação sem volta: o foco começa em "Cancelar"; Esc ou toque fora desistem. */
export function ConfirmDialog({
	open,
	onClose,
	onConfirm,
	title,
	children,
	confirm = "Apagar",
}: {
	open: boolean;
	onClose: () => void;
	onConfirm: () => void;
	title: string;
	children?: ReactNode;
	confirm?: string;
}) {
	const { dialog, panel } = useModal(open, onClose);
	const id = useId();
	return (
		<dialog
			ref={dialog}
			role="alertdialog"
			onClose={(event) => event.target === event.currentTarget && onClose()}
			aria-labelledby={`${id}-title`}
			aria-describedby={children ? `${id}-text` : undefined}
			className="fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden bg-transparent p-0"
		>
			{open && (
				<div className="flex h-full items-center justify-center p-5">
					<div
						ref={panel}
						tabIndex={-1}
						className="w-full max-w-sm animate-pop rounded-3xl border border-line-strong bg-panel p-5 shadow-2xl outline-none"
					>
						<div className="mb-3 grid size-11 place-items-center rounded-2xl border border-neg/30 bg-neg/10 text-neg">
							<TriangleAlert className="size-5" aria-hidden />
						</div>
						<h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight">
							{title}
						</h2>
						{children && (
							<p id={`${id}-text`} className="mt-1.5 text-sm leading-relaxed text-mute">
								{children}
							</p>
						)}
						<div className="mt-5 grid grid-cols-2 gap-2">
							<Button onClick={onClose} data-autofocus>
								Cancelar
							</Button>
							<Button
								onClick={() => {
									onClose();
									onConfirm();
								}}
								variant="destroy"
							>
								{confirm}
							</Button>
						</div>
					</div>
				</div>
			)}
		</dialog>
	);
}

/** Botão vermelho que só executa depois da confirmação num diálogo. */
export function ConfirmButton({
	children,
	title,
	message,
	confirm,
	onConfirm,
	...rest
}: Omit<ButtonProps, "onClick" | "title"> & {
	title: string;
	message?: ReactNode;
	confirm?: string;
	onConfirm: () => void;
}) {
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	return (
		<>
			<Button variant="danger" {...rest} onClick={() => setOpen(true)}>
				{children}
			</Button>
			<ConfirmDialog open={open} onClose={close} onConfirm={onConfirm} title={title} confirm={confirm}>
				{message}
			</ConfirmDialog>
		</>
	);
}
