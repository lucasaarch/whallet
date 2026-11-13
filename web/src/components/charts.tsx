"use client";

import { useId } from "react";
import {
	Area,
	Bar,
	CartesianGrid,
	Line,
	LineChart,
	AreaChart as RAreaChart,
	BarChart as RBarChart,
	ReferenceLine,
	ResponsiveContainer,
	Tooltip,
	type TooltipContentProps,
	XAxis,
	YAxis,
} from "recharts";
import { brl, brlShort } from "@/lib/format";
import { cx } from "./ui";

// Linhas e barras com Recharts (só roda no cliente, medindo o contêiner); as barras de participação são HTML/CSS.
// A animação de entrada é a do Recharts, que já respeita prefers-reduced-motion.

export type Point = { label: string; value: number };

const COLORS = { accent: "#ededed", cyan: "#8f8f8f", neg: "#ff4d4f", mute: "#666666" };
type Tone = keyof typeof COLORS;

const BAR_B = "#525252";
const GRID = "rgb(255 255 255 / 0.06)";
const TICK = { fill: "#737373", fontSize: 10 };
const upper = (value: unknown) => String(value).toUpperCase();

/** Caixa escura de borda fina com o rótulo do ponto e os valores em reais. */
function Tip({ active, payload, label }: TooltipContentProps) {
	if (!active || !payload.length) return null;
	return (
		<div className="rounded-lg border border-line-strong bg-panel px-3 py-2 text-xs shadow-[0_8px_24px_-8px_rgb(0_0_0/0.9)]">
			<p className="text-[10px] font-medium uppercase tracking-wider text-mute">{label}</p>
			{payload.map((item) => (
				<p key={String(item.dataKey)} className="mt-1 flex items-center gap-2">
					<i className="size-2 shrink-0 rounded-full" style={{ background: item.color }} aria-hidden />
					{payload.length > 1 && <span className="text-mute">{item.name}</span>}
					<span className="num ml-auto pl-3 font-medium text-ink">{brl(Number(item.value))}</span>
				</p>
			))}
		</div>
	);
}

/** Linha com área: evolução de um saldo. Toque/hover mostra o valor do ponto. */
export function AreaChart({
	points,
	height = 180,
	tone = "accent",
	label,
	compact,
}: {
	points: Point[];
	height?: number;
	tone?: Tone;
	label: string;
	compact?: boolean;
}) {
	const gradient = useId();
	const color = COLORS[tone];
	const negative = points.some((p) => p.value < 0);

	return (
		<div
			role="img"
			aria-label={`${label}: ${points.map((p) => `${p.label} ${brl(p.value)}`).join(", ")}`}
			className="w-full min-w-0 touch-pan-y select-none"
			style={{ height }}
		>
			{points.length > 0 && (
				<ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height }}>
					<RAreaChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} accessibilityLayer={false}>
						<defs>
							<linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
								<stop offset="0%" stopColor={color} stopOpacity="0.2" />
								<stop offset="100%" stopColor={color} stopOpacity="0" />
							</linearGradient>
						</defs>
						{!compact && <CartesianGrid vertical={false} stroke={GRID} />}
						<XAxis
							dataKey="label"
							tick={TICK}
							tickFormatter={upper}
							tickLine={false}
							axisLine={false}
							interval="preserveStartEnd"
							minTickGap={16}
						/>
						{/* O domínio padrão [0, auto] sempre inclui o zero, também com saldo negativo. */}
						<YAxis
							hide={compact}
							width="auto"
							tick={TICK}
							tickFormatter={brlShort}
							tickLine={false}
							axisLine={false}
							tickCount={4}
						/>
						<Tooltip
							content={Tip}
							cursor={{ stroke: "#ffffff", strokeOpacity: 0.2 }}
							animationDuration={150}
							wrapperStyle={{ outline: "none", zIndex: 20 }}
						/>
						{negative && <ReferenceLine y={0} stroke={COLORS.neg} strokeOpacity={0.5} strokeDasharray="3 4" />}
						<Area
							type="monotone"
							dataKey="value"
							name={label}
							stroke={color}
							strokeWidth={1.5}
							fill={`url(#${gradient})`}
							activeDot={{ r: 4, fill: "#000000", stroke: color, strokeWidth: 2 }}
							animationDuration={700}
							animationEasing="ease-out"
						/>
					</RAreaChart>
				</ResponsiveContainer>
			)}
		</div>
	);
}

export type BarGroup = { label: string; a: number; b: number };

/** Barras lado a lado (ex.: receitas × despesas por mês). */
export function BarChart({
	groups,
	height = 200,
	names,
	label,
}: {
	groups: BarGroup[];
	height?: number;
	names: [string, string];
	label: string;
}) {
	const series = [
		{ key: "a", name: names[0], color: COLORS.accent },
		{ key: "b", name: names[1], color: BAR_B },
	];
	// Valor maior que zero nunca some: ao menos 2px de barra.
	const minSize = (value: number | null | undefined) => (value && value > 0 ? 2 : 0);

	return (
		<div className="min-w-0">
			{groups.length > 0 && (
				<div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-mute">
					{series.map((s) => (
						<span key={s.key} className="flex items-center gap-1.5">
							<i className="size-2 rounded-full" style={{ background: s.color }} aria-hidden />
							{s.name}
						</span>
					))}
				</div>
			)}
			<div
				role="img"
				aria-label={`${label}: ${groups.map((g) => `${g.label} ${names[0]} ${brl(g.a)}, ${names[1]} ${brl(g.b)}`).join("; ")}`}
				className="w-full min-w-0 touch-pan-y select-none"
				style={{ height }}
			>
				{groups.length > 0 && (
					<ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height }}>
						<RBarChart
							data={groups}
							margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
							barGap={3}
							barCategoryGap="24%"
							accessibilityLayer={false}
						>
							<CartesianGrid vertical={false} stroke={GRID} />
							<XAxis
								dataKey="label"
								tick={TICK}
								tickFormatter={upper}
								tickLine={false}
								axisLine={false}
								interval="preserveStartEnd"
								minTickGap={8}
							/>
							<YAxis
								width="auto"
								tick={TICK}
								tickFormatter={brlShort}
								tickLine={false}
								axisLine={false}
								tickCount={4}
							/>
							<Tooltip
								content={Tip}
								cursor={{ fill: "rgb(255 255 255 / 0.05)" }}
								animationDuration={150}
								wrapperStyle={{ outline: "none", zIndex: 20 }}
							/>
							{series.map((s) => (
								<Bar
									key={s.key}
									dataKey={s.key}
									name={s.name}
									fill={s.color}
									radius={[3, 3, 0, 0]}
									maxBarSize={18}
									minPointSize={minSize}
									animationDuration={600}
									animationEasing="ease-out"
								/>
							))}
						</RBarChart>
					</ResponsiveContainer>
				)}
			</div>
		</div>
	);
}

/** Mini linha sem eixos, para caber numa linha de tabela. */
export function Spark({ values, tone = "cyan", label }: { values: number[]; tone?: Tone; label: string }) {
	return (
		<span role="img" aria-label={label} className="block shrink-0">
			<LineChart
				width={72}
				height={22}
				data={values.map((value) => ({ value }))}
				margin={{ top: 2, right: 1, bottom: 2, left: 1 }}
				accessibilityLayer={false}
			>
				<YAxis hide domain={[0, (max: number) => Math.max(1, max)]} />
				<Line
					type="monotone"
					dataKey="value"
					stroke={COLORS[tone]}
					strokeWidth={1.5}
					dot={false}
					activeDot={false}
					animationDuration={600}
				/>
			</LineChart>
		</span>
	);
}

const BAR = "h-full origin-left animate-grow transition-[width] duration-500 ease-out";

/** Barras horizontais de participação (categorias, formas de pagamento…). */
export function ShareBars({
	items,
	tone = "accent",
	max: limit = 8,
}: {
	items: { name: string; value: number; extra?: React.ReactNode }[];
	tone?: "accent" | "neg" | "cyan";
	max?: number;
}) {
	const top = Math.max(1, ...items.map((i) => i.value));
	const colors = { accent: "bg-accent", neg: "bg-neg", cyan: "bg-cyan" };
	return (
		<ul className="space-y-3">
			{items.slice(0, limit).map((item) => (
				<li key={item.name} className="min-w-0">
					<div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
						<span className="min-w-0 truncate">{item.name}</span>
						<span className="flex shrink-0 items-baseline gap-2">
							{item.extra}
							<span className="num font-medium">{brl(item.value)}</span>
						</span>
					</div>
					<div className="h-1.5 overflow-hidden rounded-full bg-white/10">
						<div
							className={cx(BAR, "rounded-full", colors[tone])}
							style={{ width: `${(Math.max(0, item.value) / top) * 100}%` }}
						/>
					</div>
				</li>
			))}
		</ul>
	);
}

/** Barra empilhada com legenda (ex.: PF × PJ, distribuição da sobra). */
export function SplitBar({
	parts,
}: {
	parts: { name: string; value: number; tone: "accent" | "cyan" | "neg" | "mute" }[];
}) {
	const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
	const colors = { accent: "bg-accent", cyan: "bg-cyan", neg: "bg-neg", mute: "bg-white/25" };
	return (
		<div className="min-w-0">
			<div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-white/10">
				{total > 0 &&
					parts.map((p) =>
						p.value > 0 ? (
							<div key={p.name} className={cx(BAR, colors[p.tone])} style={{ width: `${(p.value / total) * 100}%` }} />
						) : null,
					)}
			</div>
			<dl className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
				{parts.map((p) => (
					<div key={p.name} className="min-w-0">
						<dt className="flex items-center gap-1.5 text-xs text-mute">
							<i className={cx("size-2 rounded-full", colors[p.tone])} aria-hidden />
							{p.name}
						</dt>
						<dd className="num mt-0.5 text-sm font-medium" title={brl(p.value)}>
							{Math.abs(p.value) >= 100000 ? brlShort(p.value) : brl(p.value)}
						</dd>
					</div>
				))}
			</dl>
		</div>
	);
}
