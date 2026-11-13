"use client";

import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import {
	Fragment,
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	addDays,
	addMonths,
	addMonthsToDate,
	calendarWeeks,
	currentMonth,
	dateBr,
	dateLong,
	monthLabel,
	monthLong,
	monthShort,
	today,
} from "@/lib/format";
import { useModal } from "./sheet";
import { Button, cx, type FieldBase, FieldShell, IconButton } from "./ui";

/** Painel dos seletores: folha que sobe de baixo no celular, popover preso ao campo no desktop. */
function Popup({
	open,
	onClose,
	anchor,
	title,
	width,
	children,
}: {
	open: boolean;
	onClose: () => void;
	anchor: RefObject<HTMLElement | null>;
	title: string;
	width?: number;
	children: ReactNode;
}) {
	const { dialog, panel } = useModal(open, onClose);
	// Desktop: abaixo do campo; sem espaço, acima. As medidas vão por variáveis CSS (só valem em lg).
	useLayoutEffect(() => {
		const el = panel.current;
		const at = anchor.current;
		if (!open || !el || !at) return;
		const rect = at.getBoundingClientRect();
		const w = width ?? Math.max(rect.width, 208);
		const below = window.innerHeight - rect.bottom - 14;
		const above = rect.top - 14;
		el.style.setProperty("--w", `${w}px`);
		el.style.removeProperty("--h");
		const natural = Math.min(el.offsetHeight, 352);
		const up = natural > below && above > below;
		const h = Math.min(natural, up ? above : below);
		el.style.setProperty("--h", `${h}px`);
		el.style.setProperty("--x", `${Math.max(8, Math.min(rect.left, window.innerWidth - w - 8))}px`);
		el.style.setProperty("--y", `${up ? rect.top - 6 - h : rect.bottom + 6}px`);
	}, [open, anchor, panel, width]);
	useEffect(() => {
		if (!open) return;
		window.addEventListener("resize", onClose);
		return () => window.removeEventListener("resize", onClose);
	}, [open, onClose]);

	return (
		<dialog
			ref={dialog}
			onClose={(event) => event.target === event.currentTarget && onClose()}
			aria-label={title}
			className="popup fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden bg-transparent p-0"
		>
			{open && (
				<div className="flex h-full items-end lg:block">
					<div
						ref={panel}
						tabIndex={-1}
						className="sheet-bottom flex max-h-[80dvh] w-full animate-rise flex-col rounded-t-3xl border border-b-0 border-line-strong bg-raise shadow-2xl outline-none lg:fixed lg:left-(--x) lg:top-(--y) lg:max-h-(--h) lg:w-(--w) lg:animate-pop lg:rounded-2xl lg:border-b lg:pb-0"
					>
						<div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-white/15 lg:hidden" aria-hidden />
						<p className="shrink-0 px-5 pb-1 pt-3 text-base font-semibold tracking-tight lg:hidden">{title}</p>
						{children}
					</div>
				</div>
			)}
		</dialog>
	);
}

const TRIGGER = "field flex items-center justify-between gap-2 text-left";

export type Option = { value: string; label: string; group?: string };

export const toOptions = (labels: Record<string, string>): Option[] =>
	Object.entries(labels).map(([value, label]) => ({ value, label }));
/** Dias 1 a 31, para fechamento, vencimento e recorrência. */
export const dayOptions = (): Option[] =>
	Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));

/** Select próprio: botão que abre uma lista (setas, Home/End, letras, Enter; Esc ou toque fora fecha). */
export function SelectField({
	label,
	hint,
	wrap,
	value,
	onValue,
	options,
	disabled,
	placeholder = "Escolha…",
}: FieldBase & {
	value: string;
	onValue: (value: string) => void;
	options: readonly Option[];
	disabled?: boolean;
	placeholder?: string;
}) {
	const id = useId();
	const anchor = useRef<HTMLButtonElement>(null);
	const typed = useRef({ text: "", at: 0 });
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const selected = options.find((o) => o.value === value);
	const first = selected ?? options[0];

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
		const at = items.indexOf(document.activeElement as HTMLElement);
		let next: number | undefined;
		if (event.key === "ArrowDown") next = Math.min(items.length - 1, at + 1);
		else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = items.length - 1;
		else if (event.key === "Tab") next = at;
		else if (event.key.length === 1 && event.key !== " ") {
			// Digitar leva à primeira opção que começa com o texto.
			const now = Date.now();
			typed.current = { text: now - typed.current.at > 700 ? event.key : typed.current.text + event.key, at: now };
			const text = typed.current.text.toLowerCase();
			const found = options.findIndex((o) => o.label.toLowerCase().startsWith(text));
			if (found >= 0) next = found;
		}
		if (next === undefined) return;
		event.preventDefault();
		if (event.key === "Tab") close();
		else items[next]?.focus();
	};

	return (
		<FieldShell id={id} label={label} hint={hint} className={wrap} labelId={`${id}-label`}>
			<button
				ref={anchor}
				id={id}
				type="button"
				role="combobox"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? `${id}-list` : undefined}
				aria-labelledby={`${id}-label`}
				disabled={disabled}
				onClick={() => setOpen(true)}
				onKeyDown={(event) => {
					if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
					event.preventDefault();
					setOpen(true);
				}}
				className={TRIGGER}
			>
				<span className={cx("min-w-0 truncate", !selected && "text-dim")}>{selected?.label ?? placeholder}</span>
				<ChevronDown className="size-4 shrink-0 text-mute" aria-hidden />
			</button>
			<Popup open={open} onClose={close} anchor={anchor} title={label}>
				<div
					role="listbox"
					id={`${id}-list`}
					aria-labelledby={`${id}-label`}
					tabIndex={-1}
					onKeyDown={onKeyDown}
					className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 outline-none"
				>
					{options.map((option, i) => (
						<Fragment key={option.value}>
							{option.group && option.group !== options[i - 1]?.group && (
								<p
									role="presentation"
									className="px-3 pb-1 pt-2.5 text-[10px] font-medium uppercase tracking-[0.14em] text-dim"
								>
									{option.group}
								</p>
							)}
							<button
								type="button"
								role="option"
								aria-selected={option.value === value}
								tabIndex={-1}
								data-autofocus={option === first ? true : undefined}
								onClick={() => {
									onValue(option.value);
									close();
								}}
								className={cx(
									"flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3 text-left text-[15px] transition hover:bg-white/6 focus:bg-white/10 focus-visible:-outline-offset-2 lg:min-h-9 lg:text-sm",
									option.value === value && "font-medium text-accent",
								)}
							>
								<span className="min-w-0 truncate">{option.label}</span>
								{option.value === value && <Check className="size-4 shrink-0" aria-hidden />}
							</button>
						</Fragment>
					))}
				</div>
			</Popup>
		</FieldShell>
	);
}

/** Posição numa grade navegável por setas: `move` leva o foco junto; `setCursor` só troca a página. */
function useCursor<T extends HTMLElement>(initial: string) {
	const [cursor, setCursor] = useState(initial);
	const grid = useRef<T>(null);
	const follow = useRef(false);
	useEffect(() => {
		if (follow.current) grid.current?.querySelector<HTMLElement>(`[data-at="${cursor}"]`)?.focus();
		follow.current = false;
	}, [cursor]);
	const move = (event: KeyboardEvent, to: string | undefined) => {
		if (!to) return;
		event.preventDefault();
		follow.current = true;
		setCursor(to);
	};
	return { cursor, setCursor, grid, move };
}

const WEEK = [
	["seg", "segunda-feira"],
	["ter", "terça-feira"],
	["qua", "quarta-feira"],
	["qui", "quinta-feira"],
	["sex", "sexta-feira"],
	["sáb", "sábado"],
	["dom", "domingo"],
];

type Picking = { value: string; onPick: (value: string) => void; onClear?: () => void };

const PickerFooter = ({ label, onNow, onClear }: { label: string; onNow: () => void; onClear?: () => void }) => (
	<div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2">
		<Button size="sm" variant="ghost" onClick={onNow}>
			{label}
		</Button>
		{onClear && (
			<Button size="sm" variant="ghost" onClick={onClear}>
				Limpar
			</Button>
		)}
	</div>
);

function Calendar({ value, onPick, onClear }: Picking) {
	const now = today();
	const { cursor, setCursor, grid, move } = useCursor<HTMLTableElement>(value || now);
	const month = cursor.slice(0, 7);
	const onKeyDown = (event: KeyboardEvent) => {
		const weekday = (new Date(`${cursor}T12:00:00Z`).getUTCDay() + 6) % 7;
		const steps: Record<string, string> = {
			ArrowLeft: addDays(cursor, -1),
			ArrowRight: addDays(cursor, 1),
			ArrowUp: addDays(cursor, -7),
			ArrowDown: addDays(cursor, 7),
			Home: addDays(cursor, -weekday),
			End: addDays(cursor, 6 - weekday),
			PageUp: addMonthsToDate(cursor, -1),
			PageDown: addMonthsToDate(cursor, 1),
		};
		move(event, steps[event.key]);
	};

	return (
		<div className="mx-auto w-full max-w-sm px-3 pb-3 pt-1 lg:pt-3">
			<div className="flex items-center justify-between">
				<IconButton label="Mês anterior" onClick={() => setCursor(addMonthsToDate(cursor, -1))}>
					<ChevronLeft className="size-4" aria-hidden />
				</IconButton>
				<p className="text-sm font-semibold" aria-live="polite">
					{monthLong(month)}
				</p>
				<IconButton label="Próximo mês" onClick={() => setCursor(addMonthsToDate(cursor, 1))}>
					<ChevronRight className="size-4" aria-hidden />
				</IconButton>
			</div>
			<table
				ref={grid}
				aria-label={monthLong(month)}
				onKeyDown={onKeyDown}
				className="mt-1 w-full table-fixed border-separate border-spacing-0.5 text-center"
			>
				<thead>
					<tr>
						{WEEK.map(([short, long]) => (
							<th key={long} scope="col" abbr={long} className="h-8 text-[11px] font-medium text-dim">
								{short}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{calendarWeeks(month).map((week) => (
						<tr key={week[0]}>
							{week.map((date) => (
								<td key={date} className="p-0">
									<button
										type="button"
										data-at={date}
										data-autofocus={date === cursor ? true : undefined}
										tabIndex={date === cursor ? 0 : -1}
										aria-label={dateLong(date)}
										aria-pressed={date === value}
										aria-current={date === now ? "date" : undefined}
										onClick={() => onPick(date)}
										className={cx(
											"num h-10 w-full rounded-xl text-sm transition lg:h-9",
											date === value
												? "bg-accent font-semibold text-accent-ink"
												: date === now
													? "text-accent ring-1 ring-inset ring-accent/50 hover:bg-white/8"
													: date.slice(0, 7) === month
														? "hover:bg-white/8"
														: "text-dim hover:bg-white/6",
										)}
									>
										{Number(date.slice(8))}
									</button>
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			<PickerFooter label="Hoje" onNow={() => onPick(now)} onClear={onClear} />
		</div>
	);
}

const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));

function Months({ value, onPick, onClear }: Picking) {
	const now = currentMonth();
	const { cursor, setCursor, grid, move } = useCursor<HTMLFieldSetElement>(value || now);
	const year = cursor.slice(0, 4);
	const onKeyDown = (event: KeyboardEvent) => {
		const steps: Record<string, string> = {
			ArrowLeft: addMonths(cursor, -1),
			ArrowRight: addMonths(cursor, 1),
			ArrowUp: addMonths(cursor, -3),
			ArrowDown: addMonths(cursor, 3),
			PageUp: addMonths(cursor, -12),
			PageDown: addMonths(cursor, 12),
			Home: `${year}-01`,
			End: `${year}-12`,
		};
		move(event, steps[event.key]);
	};

	return (
		<div className="mx-auto w-full max-w-sm px-3 pb-3 pt-1 lg:pt-3">
			<div className="flex items-center justify-between">
				<IconButton label="Ano anterior" onClick={() => setCursor(addMonths(cursor, -12))}>
					<ChevronLeft className="size-4" aria-hidden />
				</IconButton>
				<p className="num text-sm font-semibold" aria-live="polite">
					{year}
				</p>
				<IconButton label="Próximo ano" onClick={() => setCursor(addMonths(cursor, 12))}>
					<ChevronRight className="size-4" aria-hidden />
				</IconButton>
			</div>
			<fieldset
				ref={grid}
				aria-label={`Meses de ${year}`}
				onKeyDown={onKeyDown}
				className="mt-1 grid min-w-0 grid-cols-3 gap-1"
			>
				{MONTHS.map((m) => {
					const month = `${year}-${m}`;
					return (
						<button
							key={month}
							type="button"
							data-at={month}
							data-autofocus={month === cursor ? true : undefined}
							tabIndex={month === cursor ? 0 : -1}
							aria-label={monthLong(month)}
							aria-pressed={month === value}
							aria-current={month === now ? "date" : undefined}
							onClick={() => onPick(month)}
							className={cx(
								"h-11 rounded-xl text-sm capitalize transition lg:h-10",
								month === value
									? "bg-accent font-semibold text-accent-ink"
									: month === now
										? "text-accent ring-1 ring-inset ring-accent/50 hover:bg-white/8"
										: "hover:bg-white/8",
							)}
						>
							{monthShort(month)}
						</button>
					);
				})}
			</fieldset>
			<PickerFooter label="Este mês" onNow={() => onPick(now)} onClear={onClear} />
		</div>
	);
}

type PickerField = FieldBase & {
	value: string;
	onValue: (value: string) => void;
	/** Mostra "Limpar" e aceita ficar vazio. */
	clearable?: boolean;
	placeholder?: string;
};

function PickerShell({
	label,
	hint,
	wrap,
	value,
	onValue,
	clearable,
	placeholder = "Escolha…",
	text,
	width,
	Body,
}: PickerField & { text: (value: string) => string; width: number; Body: (props: Picking) => ReactNode }) {
	const id = useId();
	const anchor = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);
	const pick = (next: string) => {
		onValue(next);
		close();
	};
	return (
		<FieldShell id={id} label={label} hint={hint} className={wrap} labelId={`${id}-label`}>
			<button
				ref={anchor}
				id={id}
				type="button"
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-labelledby={`${id}-label ${id}`}
				onClick={() => setOpen(true)}
				className={TRIGGER}
			>
				<span className={cx("num min-w-0 truncate", !value && "text-dim")}>{value ? text(value) : placeholder}</span>
				<CalendarDays className="size-4 shrink-0 text-mute" aria-hidden />
			</button>
			<Popup open={open} onClose={close} anchor={anchor} title={label} width={width}>
				<Body value={value} onPick={pick} onClear={clearable && value ? () => pick("") : undefined} />
			</Popup>
		</FieldShell>
	);
}

/** Dia (AAAA-MM-DD) num calendário de segunda a domingo: setas, PageUp/PageDown trocam o mês, Enter escolhe. */
export const DateField = (props: PickerField) => <PickerShell {...props} text={dateBr} width={316} Body={Calendar} />;

/** Mês (AAAA-MM): setas andam pelos meses, PageUp/PageDown trocam o ano, Enter escolhe. */
export const MonthField = (props: PickerField) => (
	<PickerShell {...props} text={monthLabel} width={280} Body={Months} />
);
