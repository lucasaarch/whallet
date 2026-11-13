"use client";

import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, type LucideIcon, RotateCw } from "lucide-react";
import {
	type ButtonHTMLAttributes,
	type InputHTMLAttributes,
	type ReactNode,
	type SelectHTMLAttributes,
	type TextareaHTMLAttributes,
	useEffect,
	useId,
	useState,
} from "react";
import { addMonths, brl, monthLong } from "@/lib/format";
import type { Scope, ScopeFilter } from "@/lib/types";

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

// ---------- Estrutura ----------

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
	return (
		<header className="mb-5 flex flex-wrap items-end justify-between gap-3">
			{/* O React leva o <title> para o <head>; um por tela, sem disputar com o metadata do Next. */}
			<title>{`${title} · Whallet`}</title>
			<div className="min-w-0">
				<h1 className="text-2xl font-semibold tracking-tight lg:text-[28px]">{title}</h1>
				{subtitle && <p className="mt-1 text-sm text-mute">{subtitle}</p>}
			</div>
			{children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
		</header>
	);
}

export function Card({
	title,
	action,
	children,
	className,
	pad = true,
}: {
	title?: ReactNode;
	action?: ReactNode;
	children: ReactNode;
	className?: string;
	pad?: boolean;
}) {
	return (
		<section className={cx("glass min-w-0 rounded-2xl", pad && "p-4 lg:p-5", className)}>
			{(title || action) && (
				<div
					className={cx("mb-3 flex flex-wrap items-center justify-between gap-3", !pad && "px-4 pt-4 lg:px-5 lg:pt-5")}
				>
					<h2 className="text-[11px] font-medium uppercase tracking-[0.14em] text-mute">{title}</h2>
					{action}
				</div>
			)}
			{children}
		</section>
	);
}

export function Stat({
	label,
	value,
	tone,
	hint,
	big,
}: {
	label: string;
	value: number;
	tone?: "pos" | "neg" | "auto" | "plain";
	hint?: ReactNode;
	big?: boolean;
}) {
	const color =
		tone === "pos" || (tone === "auto" && value > 0)
			? "text-accent"
			: tone === "neg" || (tone === "auto" && value < 0)
				? "text-neg"
				: "text-ink";
	return (
		<div className="min-w-0">
			<p className="text-[11px] font-medium uppercase tracking-[0.14em] text-mute">{label}</p>
			<p className={cx("num mt-1 truncate font-semibold", big ? "text-3xl lg:text-4xl" : "text-xl", color)}>
				{brl(value)}
			</p>
			{hint && <p className="mt-1 text-xs text-mute">{hint}</p>}
		</div>
	);
}

/** Valor em reais com sinal e cor: entrada em verde, saída em rosa. */
export function Money({ value, signed, className }: { value: number; signed?: boolean; className?: string }) {
	const tone = !signed ? "" : value > 0 ? "text-accent" : value < 0 ? "text-neg" : "";
	return (
		<span className={cx("num whitespace-nowrap", tone, className)}>
			{signed && value > 0 ? "+" : ""}
			{brl(value)}
		</span>
	);
}

export function Badge({
	children,
	tone = "mute",
}: {
	children: ReactNode;
	tone?: "mute" | "accent" | "neg" | "warn" | "cyan";
}) {
	const tones = {
		mute: "border-line bg-white/5 text-mute",
		accent: "border-accent/30 bg-accent/10 text-accent",
		neg: "border-neg/30 bg-neg/10 text-neg",
		warn: "border-warn/30 bg-warn/10 text-warn",
		cyan: "border-cyan/30 bg-cyan/10 text-cyan",
	};
	return (
		<span
			className={cx(
				"inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider",
				tones[tone],
			)}
		>
			{children}
		</span>
	);
}

export const ScopeBadge = ({ scope }: { scope: Scope }) => (
	<Badge tone={scope === "pj" ? "cyan" : "mute"}>{scope === "pj" ? "PJ" : "PF"}</Badge>
);

export function Progress({ value, tone = "accent" }: { value: number; tone?: "accent" | "neg" | "warn" | "cyan" }) {
	const colors = { accent: "bg-accent", neg: "bg-neg", warn: "bg-warn", cyan: "bg-cyan" };
	const width = Math.max(0, Math.min(100, value));
	return (
		<div
			className="h-1.5 w-full overflow-hidden rounded-full bg-white/8"
			role="progressbar"
			aria-valuenow={Math.round(width)}
			aria-valuemin={0}
			aria-valuemax={100}
		>
			<div
				className={cx("h-full rounded-full transition-[width] duration-500", colors[tone])}
				style={{ width: `${width}%` }}
			/>
		</div>
	);
}

export function Notice({ children, tone = "warn" }: { children: ReactNode; tone?: "warn" | "neg" | "info" }) {
	const tones = {
		warn: "border-warn/25 bg-warn/8 text-warn",
		neg: "border-neg/25 bg-neg/8 text-neg",
		info: "border-line bg-white/4 text-mute",
	};
	return (
		<div className={cx("flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm", tones[tone])}>
			{tone !== "info" && <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />}
			<div className="min-w-0 break-words">{children}</div>
		</div>
	);
}

export function Notes({ items }: { items: (string | null | undefined)[] }) {
	const list = items.filter(Boolean) as string[];
	if (!list.length) return null;
	return (
		<ul className="space-y-1 text-xs leading-relaxed text-dim">
			{list.map((note) => (
				<li key={note}>· {note}</li>
			))}
		</ul>
	);
}

// ---------- Estados ----------

export function Skeleton({ className }: { className?: string }) {
	return <div className={cx("skeleton", className)} aria-hidden />;
}

export function SkeletonList({ rows = 5 }: { rows?: number }) {
	return (
		<output className="block space-y-2" aria-label="Carregando">
			{Array.from({ length: rows }, (_, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: linhas fixas de carregamento
				<Skeleton key={i} className="h-14 w-full" />
			))}
		</output>
	);
}

export function Empty({
	icon: Icon = Inbox,
	title,
	children,
	action,
}: {
	icon?: LucideIcon;
	title: string;
	children?: ReactNode;
	action?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center px-4 py-10 text-center">
			<div className="mb-3 grid size-12 place-items-center rounded-2xl border border-line bg-white/4 text-mute">
				<Icon className="size-5" aria-hidden />
			</div>
			<p className="font-medium">{title}</p>
			{children && <p className="mt-1 max-w-sm text-sm text-mute">{children}</p>}
			{action && <div className="mt-4">{action}</div>}
		</div>
	);
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
	return (
		<div
			role="alert"
			className="flex flex-wrap items-center gap-3 rounded-xl border border-neg/25 bg-neg/8 px-3 py-2.5"
		>
			<AlertTriangle className="size-4 shrink-0 text-neg" aria-hidden />
			<p className="min-w-0 flex-1 break-words text-sm text-neg">{message}</p>
			{onRetry && (
				<Button size="sm" onClick={onRetry}>
					<RotateCw className="size-3.5" aria-hidden /> Tentar de novo
				</Button>
			)}
		</div>
	);
}

/** Carregando → erro → conteúdo. Com dado em mãos, mostra o dado (e o erro por cima, se houver). */
export function Load<T>({
	state,
	children,
	rows,
}: {
	state: { data?: T; error?: string; loading: boolean; reload: () => void };
	children: (data: T) => ReactNode;
	rows?: number;
}) {
	if (state.data === undefined) {
		return state.error ? <ErrorBox message={state.error} onRetry={state.reload} /> : <SkeletonList rows={rows} />;
	}
	return (
		<div className={cx("transition-opacity", state.loading && "opacity-60")} aria-busy={state.loading}>
			{state.error && (
				<div className="mb-3">
					<ErrorBox message={state.error} onRetry={state.reload} />
				</div>
			)}
			{children(state.data)}
		</div>
	);
}

// ---------- Ações ----------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: "primary" | "ghost" | "danger" | "soft";
	size?: "sm" | "md";
};

export function Button({ variant = "soft", size = "md", className, type = "button", ...rest }: ButtonProps) {
	const variants = {
		primary:
			"bg-accent text-accent-ink font-semibold hover:brightness-110 shadow-[0_6px_24px_-8px_rgb(197_255_61/0.6)]",
		soft: "border border-line bg-white/5 text-ink hover:border-line-strong hover:bg-white/8",
		ghost: "text-mute hover:bg-white/6 hover:text-ink",
		danger: "border border-neg/30 bg-neg/10 text-neg hover:bg-neg/18",
	};
	return (
		<button
			type={type}
			className={cx(
				"inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl font-medium transition active:scale-[0.97] disabled:opacity-50 disabled:active:scale-100",
				size === "sm" ? "h-8 px-3 text-xs" : "h-11 px-4 text-sm",
				variants[variant],
				className,
			)}
			{...rest}
		/>
	);
}

export function IconButton({
	label,
	className,
	type = "button",
	...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
	return (
		<button
			type={type}
			aria-label={label}
			title={label}
			className={cx(
				"grid size-10 shrink-0 place-items-center rounded-xl text-mute transition hover:bg-white/6 hover:text-ink active:scale-95 disabled:opacity-40",
				className,
			)}
			{...rest}
		/>
	);
}

/** Pede confirmação no próprio botão: o primeiro toque arma, o segundo executa. */
export function ConfirmButton({
	children,
	confirm = "Confirmar?",
	onConfirm,
	...rest
}: Omit<ButtonProps, "onClick"> & { confirm?: string; onConfirm: () => void }) {
	const [armed, setArmed] = useState(false);
	useEffect(() => {
		if (!armed) return;
		const timer = setTimeout(() => setArmed(false), 4000);
		return () => clearTimeout(timer);
	}, [armed]);
	return (
		<Button
			variant="danger"
			{...rest}
			onClick={() => {
				if (armed) onConfirm();
				setArmed(!armed);
			}}
		>
			{armed ? confirm : children}
		</Button>
	);
}

export function Segmented<T extends string>({
	value,
	onChange,
	options,
	label,
	full,
}: {
	value: T;
	onChange: (value: T) => void;
	options: readonly { value: T; label: string }[];
	label: string;
	full?: boolean;
}) {
	return (
		<fieldset className={cx("min-w-0", full && "w-full")}>
			<legend className="sr-only">{label}</legend>
			<div
				className={cx(
					"rounded-xl border border-line bg-white/4 p-1",
					full ? "flex w-full" : "inline-flex max-w-full overflow-x-auto",
				)}
			>
				{options.map((option) => (
					<button
						key={option.value}
						type="button"
						aria-pressed={value === option.value}
						onClick={() => onChange(option.value)}
						className={cx(
							"h-8 rounded-lg px-3 text-xs font-medium transition",
							// Largura cheia: fatias iguais. Senão, cada opção do tamanho do próprio texto.
							full ? "min-w-0 flex-1 truncate" : "shrink-0 whitespace-nowrap",
							value === option.value ? "bg-white/12 text-ink shadow-sm" : "text-mute hover:text-ink",
						)}
					>
						{option.label}
					</button>
				))}
			</div>
		</fieldset>
	);
}

export const SCOPE_OPTIONS = [
	{ value: "all", label: "Tudo" },
	{ value: "pf", label: "PF" },
	{ value: "pj", label: "PJ" },
] as const satisfies readonly { value: ScopeFilter; label: string }[];

export function ScopeSwitch({ value, onChange }: { value: ScopeFilter; onChange: (value: ScopeFilter) => void }) {
	return <Segmented label="Escopo" value={value} onChange={onChange} options={SCOPE_OPTIONS} />;
}

export function MonthNav({ month, onChange, max }: { month: string; onChange: (month: string) => void; max?: string }) {
	return (
		<div className="inline-flex items-center rounded-xl border border-line bg-white/4">
			<IconButton label="Mês anterior" onClick={() => onChange(addMonths(month, -1))}>
				<ChevronLeft className="size-4" aria-hidden />
			</IconButton>
			<span className="min-w-[9.5rem] text-center text-sm font-medium" aria-live="polite">
				{monthLong(month)}
			</span>
			<IconButton
				label="Próximo mês"
				disabled={max !== undefined && month >= max}
				onClick={() => onChange(addMonths(month, 1))}
			>
				<ChevronRight className="size-4" aria-hidden />
			</IconButton>
		</div>
	);
}

// ---------- Campos ----------

function FieldShell({
	id,
	label,
	hint,
	children,
	className,
}: {
	id: string;
	label: string;
	hint?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className={cx("min-w-0", className)}>
			<label htmlFor={id} className="mb-1.5 block text-xs font-medium text-mute">
				{label}
			</label>
			{children}
			{hint && <p className="mt-1 text-xs text-dim">{hint}</p>}
		</div>
	);
}

type FieldBase = { label: string; hint?: ReactNode; wrap?: string };

export function TextField({
	label,
	hint,
	wrap,
	onValue,
	className,
	...rest
}: FieldBase & InputHTMLAttributes<HTMLInputElement> & { onValue?: (value: string) => void }) {
	const id = useId();
	return (
		<FieldShell id={id} label={label} hint={hint} className={wrap}>
			<input id={id} className={cx("field", className)} onChange={(e) => onValue?.(e.target.value)} {...rest} />
		</FieldShell>
	);
}

export function MoneyField({
	label,
	hint,
	wrap,
	value,
	onValue,
	...rest
}: FieldBase &
	Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
		value: string;
		onValue: (value: string) => void;
	}) {
	const id = useId();
	return (
		<FieldShell id={id} label={label} hint={hint} className={wrap}>
			<div className="relative">
				<span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-sm text-dim">
					R$
				</span>
				<input
					id={id}
					className="field num pl-10"
					inputMode="decimal"
					autoComplete="off"
					placeholder="0,00"
					value={value}
					onChange={(e) => onValue(e.target.value.replace(/[^\d.,-]/g, ""))}
					{...rest}
				/>
			</div>
		</FieldShell>
	);
}

export function SelectField({
	label,
	hint,
	wrap,
	onValue,
	children,
	...rest
}: FieldBase & SelectHTMLAttributes<HTMLSelectElement> & { onValue?: (value: string) => void }) {
	const id = useId();
	return (
		<FieldShell id={id} label={label} hint={hint} className={wrap}>
			<select id={id} className="field pr-8" onChange={(e) => onValue?.(e.target.value)} {...rest}>
				{children}
			</select>
		</FieldShell>
	);
}

export function TextAreaField({
	label,
	hint,
	wrap,
	onValue,
	...rest
}: FieldBase & TextareaHTMLAttributes<HTMLTextAreaElement> & { onValue?: (value: string) => void }) {
	const id = useId();
	return (
		<FieldShell id={id} label={label} hint={hint} className={wrap}>
			<textarea
				id={id}
				rows={3}
				className="field h-auto py-2.5 leading-relaxed"
				onChange={(e) => onValue?.(e.target.value)}
				{...rest}
			/>
		</FieldShell>
	);
}

export function Toggle({
	label,
	hint,
	checked,
	onChange,
}: {
	label: string;
	hint?: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
}) {
	const id = useId();
	return (
		<label
			htmlFor={id}
			className="flex items-center justify-between gap-3 rounded-xl border border-line bg-white/3 px-3 py-2.5"
		>
			<span className="min-w-0">
				<span className="block text-sm">{label}</span>
				{hint && <span className="mt-0.5 block text-xs text-dim">{hint}</span>}
			</span>
			<input
				id={id}
				type="checkbox"
				role="switch"
				aria-checked={checked}
				checked={checked}
				onChange={(e) => onChange(e.target.checked)}
				className="peer sr-only"
			/>
			<span
				aria-hidden
				className="relative h-6 w-10 shrink-0 rounded-full bg-white/12 transition peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent after:absolute after:left-0.5 after:top-0.5 after:size-5 after:rounded-full after:bg-white after:transition peer-checked:after:translate-x-4 peer-checked:after:bg-accent-ink"
			/>
		</label>
	);
}

/** Linha de lista clicável (título, detalhe, valor à direita). */
export function Row({
	title,
	detail,
	right,
	icon,
	onClick,
	dim,
}: {
	title: ReactNode;
	detail?: ReactNode;
	right?: ReactNode;
	icon?: ReactNode;
	onClick?: () => void;
	dim?: boolean;
}) {
	const body = (
		<>
			{icon && (
				<span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/4 text-mute">
					{icon}
				</span>
			)}
			<span className="min-w-0 flex-1 text-left">
				<span className="block truncate text-sm font-medium">{title}</span>
				{detail && <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-mute">{detail}</span>}
			</span>
			{right && <span className="shrink-0 text-right text-sm">{right}</span>}
		</>
	);
	const className = cx("flex w-full min-w-0 items-center gap-3 px-4 py-3 lg:px-5", dim && "opacity-55");
	return onClick ? (
		<button type="button" onClick={onClick} className={cx(className, "transition hover:bg-white/4")}>
			{body}
		</button>
	) : (
		<div className={className}>{body}</div>
	);
}

export const Rows = ({ children }: { children: ReactNode }) => (
	<div className="divide-y divide-line overflow-hidden">{children}</div>
);
