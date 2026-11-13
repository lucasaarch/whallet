"use client";

import {
	ArrowLeftRight,
	Building2,
	ChartColumn,
	CheckCircle2,
	CreditCard,
	Ellipsis,
	Landmark,
	LayoutDashboard,
	LogOut,
	type LucideIcon,
	Plus,
	Repeat,
	Settings,
	Sparkles,
	Target,
	TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { auth } from "@/lib/api";
import { StoreProvider, useStore } from "@/lib/store";
import { Sheet, SheetBody } from "./sheet";
import { NewTxSheet } from "./tx-form";
import { cx, Skeleton } from "./ui";

type NavItem = { href: string; label: string; icon: LucideIcon };

const PRIMARY: NavItem[] = [
	{ href: "/", label: "Início", icon: LayoutDashboard },
	{ href: "/lancamentos/", label: "Lançamentos", icon: ArrowLeftRight },
	{ href: "/cartoes/", label: "Cartões", icon: CreditCard },
	{ href: "/planejamento/", label: "Planejamento", icon: Target },
];
const SECONDARY: NavItem[] = [
	{ href: "/contas/", label: "Contas", icon: Landmark },
	{ href: "/banco/", label: "Banco", icon: Building2 },
	{ href: "/recorrencias/", label: "Recorrências", icon: Repeat },
	{ href: "/relatorios/", label: "Relatórios", icon: ChartColumn },
	{ href: "/assistente/", label: "Assistente", icon: Sparkles },
	{ href: "/configuracoes/", label: "Configurações", icon: Settings },
];

const clean = (path: string) => path.replace(/\/+$/, "") || "/";

export function Logo({ className }: { className?: string }) {
	return (
		<span className={cx("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
			<span className="glow grid size-7 place-items-center rounded-lg bg-accent text-accent-ink" aria-hidden>
				<svg
					viewBox="0 0 24 24"
					className="size-4"
					fill="none"
					stroke="currentColor"
					strokeWidth="2.6"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M3 7l4 11 5-9 5 9 4-11" />
				</svg>
			</span>
			<span className="text-lg">whallet</span>
		</span>
	);
}

export async function signOut() {
	await auth.logout().catch(() => null);
	window.location.replace("/login/");
}

function Toast() {
	const { toast } = useStore();
	return (
		<div
			aria-live="polite"
			className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4 lg:bottom-6 lg:justify-end lg:px-6"
		>
			{toast && (
				<div
					key={toast.id}
					role="status"
					className={cx(
						"pointer-events-auto flex max-w-full animate-rise items-center gap-2 rounded-2xl border bg-raise px-4 py-3 text-sm shadow-2xl",
						toast.tone === "error" ? "border-neg/40 text-neg" : "border-accent/30 text-ink",
					)}
				>
					{toast.tone === "error" ? (
						<TriangleAlert className="size-4 shrink-0" aria-hidden />
					) : (
						<CheckCircle2 className="size-4 shrink-0 text-accent" aria-hidden />
					)}
					<span className="min-w-0 break-words">{toast.message}</span>
				</div>
			)}
		</div>
	);
}

function Frame({ children }: { children: ReactNode }) {
	const store = useStore();
	const path = clean(usePathname());
	const [more, setMore] = useState(false);
	const active = (item: NavItem) => clean(item.href) === path;
	const inMore = SECONDARY.some(active);

	return (
		<div className="lg:pl-64">
			{/* Desktop: barra lateral */}
			<aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-bg/70 px-4 py-5 backdrop-blur-xl lg:flex">
				<Link href="/" className="rounded-lg px-2" aria-label="Whallet, início">
					<Logo />
				</Link>
				<button
					type="button"
					onClick={() => store.newTx()}
					className="mt-6 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-accent-ink shadow-[0_6px_24px_-8px_rgb(197_255_61/0.6)] transition hover:brightness-110 active:scale-[0.98]"
				>
					<Plus className="size-4" aria-hidden /> Novo lançamento
				</button>
				<nav className="mt-6 flex-1 space-y-1 overflow-y-auto" aria-label="Principal">
					{[...PRIMARY, ...SECONDARY].map((item) => (
						<Link
							key={item.href}
							href={item.href}
							aria-current={active(item) ? "page" : undefined}
							className={cx(
								"flex h-10 items-center gap-3 rounded-xl px-3 text-sm transition",
								active(item) ? "bg-white/8 font-medium text-ink" : "text-mute hover:bg-white/4 hover:text-ink",
							)}
						>
							<item.icon className={cx("size-[18px]", active(item) && "text-accent")} aria-hidden />
							{item.label}
						</Link>
					))}
				</nav>
				<div className="flex items-center justify-between gap-2 border-t border-line pt-4">
					<div className="min-w-0 px-2">
						<p className="text-[10px] uppercase tracking-[0.14em] text-dim">Sessão</p>
						<p className="truncate text-sm">{store.username}</p>
					</div>
					<button
						type="button"
						onClick={signOut}
						className="flex h-9 items-center gap-1.5 rounded-xl px-3 text-sm text-mute transition hover:bg-white/6 hover:text-ink"
					>
						<LogOut className="size-4" aria-hidden /> Sair
					</button>
				</div>
			</aside>

			{/* Celular: topo */}
			<header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-line bg-bg/75 px-4 backdrop-blur-xl lg:hidden">
				<Link href="/" aria-label="Whallet, início">
					<Logo />
				</Link>
				<span className="rounded-full border border-line px-2.5 py-1 text-[11px] text-mute">{store.username}</span>
			</header>

			<main className="mx-auto w-full max-w-7xl px-4 pb-32 pt-5 lg:px-8 lg:pb-12 lg:pt-8">{children}</main>

			{/* Celular: botão flutuante e barra inferior */}
			<button
				type="button"
				onClick={() => store.newTx()}
				aria-label="Novo lançamento"
				className="glow fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] right-4 z-30 grid size-14 place-items-center rounded-2xl bg-accent text-accent-ink transition active:scale-95 lg:hidden"
			>
				<Plus className="size-6" strokeWidth={2.5} aria-hidden />
			</button>
			<nav
				aria-label="Principal"
				className="safe-bottom fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-bg/85 px-1 pt-1.5 backdrop-blur-xl lg:hidden"
			>
				{PRIMARY.map((item) => (
					<Link
						key={item.href}
						href={item.href}
						aria-current={active(item) ? "page" : undefined}
						className={cx(
							"flex min-w-0 flex-col items-center gap-1 rounded-xl py-1.5 text-[10px] transition",
							active(item) ? "text-accent" : "text-mute",
						)}
					>
						<item.icon className="size-5" aria-hidden />
						<span className="max-w-full truncate">{item.label}</span>
					</Link>
				))}
				<button
					type="button"
					onClick={() => setMore(true)}
					aria-haspopup="dialog"
					className={cx(
						"flex min-w-0 flex-col items-center gap-1 rounded-xl py-1.5 text-[10px] transition",
						inMore ? "text-accent" : "text-mute",
					)}
				>
					<Ellipsis className="size-5" aria-hidden />
					<span>Mais</span>
				</button>
			</nav>

			<Sheet open={more} onClose={() => setMore(false)} title="Mais">
				<SheetBody>
					<div className="grid grid-cols-2 gap-2">
						{SECONDARY.map((item) => (
							<Link
								key={item.href}
								href={item.href}
								onClick={() => setMore(false)}
								aria-current={active(item) ? "page" : undefined}
								className={cx(
									"flex items-center gap-3 rounded-2xl border px-3 py-3.5 text-sm transition active:scale-[0.98]",
									active(item) ? "border-accent/40 bg-accent/8 text-ink" : "border-line bg-white/3 text-ink",
								)}
							>
								<item.icon className={cx("size-5", active(item) ? "text-accent" : "text-mute")} aria-hidden />
								{item.label}
							</Link>
						))}
						<button
							type="button"
							onClick={signOut}
							className="flex items-center gap-3 rounded-2xl border border-line bg-white/3 px-3 py-3.5 text-sm text-neg transition active:scale-[0.98]"
						>
							<LogOut className="size-5" aria-hidden /> Sair
						</button>
					</div>
				</SheetBody>
			</Sheet>

			<NewTxSheet />
			<Toast />
		</div>
	);
}

/** Casca das telas internas: confere a sessão e monta navegação, "+" e avisos. */
export function Shell({ children }: { children: ReactNode }) {
	const [username, setUsername] = useState<string | null | undefined>(undefined);
	useEffect(() => {
		auth.me().then(
			(me) => {
				if (me.authenticated) setUsername(me.username);
				else window.location.replace("/login/");
			},
			() => setUsername(null),
		);
	}, []);

	if (username === undefined) {
		return (
			<output className="mx-auto block max-w-7xl space-y-4 px-4 py-8 lg:px-8" aria-label="Carregando">
				<title>Whallet</title>
				<Skeleton className="h-8 w-40" />
				<Skeleton className="h-40 w-full" />
				<Skeleton className="h-64 w-full" />
			</output>
		);
	}
	return (
		<StoreProvider username={username}>
			<Frame>{children}</Frame>
		</StoreProvider>
	);
}
