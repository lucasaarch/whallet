"use client";

import { useEffect, useId, useRef, useState } from "react";
import { brl, brlShort } from "@/lib/format";
import { cx } from "./ui";

// Gráficos em SVG à mão: leves, sem dependência, desenhados na largura real do contêiner.

function useWidth<T extends HTMLElement>() {
	const ref = useRef<T>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	return [ref, width] as const;
}

export type Point = { label: string; value: number };

const COLORS = { accent: "#c5ff3d", cyan: "#43e3ff", neg: "#ff4f7e", mute: "#8d97a6" };
type Tone = keyof typeof COLORS;

/** Índice do ponto mais perto do ponteiro. */
function nearest(event: React.PointerEvent<SVGSVGElement>, count: number, left: number, inner: number) {
	const x = event.clientX - event.currentTarget.getBoundingClientRect().left - left;
	return Math.max(0, Math.min(count - 1, Math.round((x / inner) * (count - 1))));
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
	const [ref, width] = useWidth<HTMLDivElement>();
	const [active, setActive] = useState<number | null>(null);
	const gradient = useId();
	const color = COLORS[tone];
	const pad = { top: compact ? 8 : 26, right: 10, bottom: compact ? 18 : 22, left: 10 };
	const inner = Math.max(1, width - pad.left - pad.right);
	const plot = height - pad.top - pad.bottom;
	const values = points.map((p) => p.value);
	const min = Math.min(0, ...values);
	const max = Math.max(0, ...values);
	const span = max - min || 1;
	const x = (i: number) => pad.left + (points.length > 1 ? (i / (points.length - 1)) * inner : inner / 2);
	const y = (v: number) => pad.top + (1 - (v - min) / span) * plot;
	const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
	const shown = active ?? points.length - 1;
	const step = Math.ceil(points.length / Math.max(1, Math.floor(inner / 44)));

	return (
		<div ref={ref} className="w-full min-w-0" style={{ height }}>
			{width > 0 && points.length > 0 && (
				<svg
					width={width}
					height={height}
					role="img"
					aria-label={`${label}: ${points.map((p) => `${p.label} ${brl(p.value)}`).join(", ")}`}
					className="block touch-pan-y select-none"
					onPointerMove={(e) => setActive(nearest(e, points.length, pad.left, inner))}
					onPointerDown={(e) => setActive(nearest(e, points.length, pad.left, inner))}
					onPointerLeave={() => setActive(null)}
				>
					<defs>
						<linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
							<stop offset="0%" stopColor={color} stopOpacity="0.32" />
							<stop offset="100%" stopColor={color} stopOpacity="0" />
						</linearGradient>
					</defs>
					{min < 0 && (
						<line
							x1={pad.left}
							x2={width - pad.right}
							y1={y(0)}
							y2={y(0)}
							stroke={COLORS.neg}
							strokeOpacity="0.5"
							strokeDasharray="3 4"
						/>
					)}
					<path d={`${line} L${x(points.length - 1)},${y(min)} L${x(0)},${y(min)} Z`} fill={`url(#${gradient})`} />
					<path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
					<line x1={x(shown)} x2={x(shown)} y1={pad.top} y2={pad.top + plot} stroke="white" strokeOpacity="0.14" />
					<circle cx={x(shown)} cy={y(points[shown].value)} r="4.5" fill="#05070a" stroke={color} strokeWidth="2" />
					{!compact && (
						<text
							x={Math.max(pad.left + 44, Math.min(width - pad.right - 44, x(shown)))}
							y={14}
							textAnchor="middle"
							className="num fill-ink text-[12px] font-semibold"
						>
							{brl(points[shown].value)}
						</text>
					)}
					{points.map((p, i) =>
						i % step === 0 ? (
							<text
								key={p.label}
								x={x(i)}
								y={height - 4}
								textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}
								className={cx("text-[10px] uppercase", i === shown ? "fill-ink" : "fill-dim")}
							>
								{p.label}
							</text>
						) : null,
					)}
				</svg>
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
	const [ref, width] = useWidth<HTMLDivElement>();
	const [active, setActive] = useState<number | null>(null);
	const pad = { top: 8, bottom: 20 };
	const plot = height - pad.top - pad.bottom;
	const max = Math.max(1, ...groups.flatMap((g) => [g.a, g.b]));
	const slot = groups.length ? width / groups.length : 0;
	const bar = Math.max(3, Math.min(18, slot * 0.28));
	const shown = active ?? groups.length - 1;
	const h = (v: number) => Math.max(v > 0 ? 2 : 0, (v / max) * plot);

	return (
		<div className="min-w-0">
			{groups.length > 0 && (
				<div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
					<span className="font-medium uppercase tracking-wider text-mute">{groups[shown].label}</span>
					<span className="flex items-center gap-1.5">
						<i className="size-2 rounded-full bg-accent" aria-hidden />
						<span className="text-mute">{names[0]}</span>
						<span className="num font-medium">{brl(groups[shown].a)}</span>
					</span>
					<span className="flex items-center gap-1.5">
						<i className="size-2 rounded-full bg-neg" aria-hidden />
						<span className="text-mute">{names[1]}</span>
						<span className="num font-medium">{brl(groups[shown].b)}</span>
					</span>
				</div>
			)}
			<div ref={ref} className="w-full min-w-0" style={{ height }}>
				{width > 0 && (
					<svg
						width={width}
						height={height}
						role="img"
						aria-label={`${label}: ${groups.map((g) => `${g.label} ${names[0]} ${brl(g.a)}, ${names[1]} ${brl(g.b)}`).join("; ")}`}
						className="block touch-pan-y select-none"
						onPointerMove={(e) => {
							const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
							setActive(Math.max(0, Math.min(groups.length - 1, Math.floor(x / slot))));
						}}
						onPointerLeave={() => setActive(null)}
					>
						<line x1="0" x2={width} y1={pad.top + plot} y2={pad.top + plot} stroke="white" strokeOpacity="0.1" />
						{groups.map((g, i) => {
							const cx0 = slot * i + slot / 2;
							return (
								<g key={g.label} opacity={i === shown ? 1 : 0.55}>
									<rect
										x={cx0 - bar - 1.5}
										y={pad.top + plot - h(g.a)}
										width={bar}
										height={h(g.a)}
										rx="3"
										fill={COLORS.accent}
									/>
									<rect
										x={cx0 + 1.5}
										y={pad.top + plot - h(g.b)}
										width={bar}
										height={h(g.b)}
										rx="3"
										fill={COLORS.neg}
									/>
									<text
										x={cx0}
										y={height - 4}
										textAnchor="middle"
										className={cx("text-[10px] uppercase", i === shown ? "fill-ink" : "fill-dim")}
									>
										{slot >= 30 || i % 2 === 0 ? g.label : ""}
									</text>
								</g>
							);
						})}
					</svg>
				)}
			</div>
		</div>
	);
}

/** Mini linha sem eixos, para caber numa linha de tabela. */
export function Spark({ values, tone = "cyan", label }: { values: number[]; tone?: Tone; label: string }) {
	const w = 72;
	const h = 22;
	const max = Math.max(1, ...values);
	const d = values
		.map(
			(v, i) =>
				`${i ? "L" : "M"}${((i / Math.max(1, values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`,
		)
		.join(" ");
	return (
		<svg width={w} height={h} role="img" aria-label={label} className="shrink-0">
			<path d={d} fill="none" stroke={COLORS[tone]} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
		</svg>
	);
}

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
					<div className="h-1.5 overflow-hidden rounded-full bg-white/8">
						<div
							className={cx("h-full rounded-full", colors[tone])}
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
	const colors = { accent: "bg-accent", cyan: "bg-cyan", neg: "bg-neg", mute: "bg-white/30" };
	return (
		<div className="min-w-0">
			<div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-white/8">
				{total > 0 &&
					parts.map((p) =>
						p.value > 0 ? (
							<div
								key={p.name}
								className={cx("h-full", colors[p.tone])}
								style={{ width: `${(p.value / total) * 100}%` }}
							/>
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
