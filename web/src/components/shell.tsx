"use client";

import {
	ArrowLeftRight,
	Building2,
	CalendarClock,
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
	Target,
	TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { auth } from "@/lib/api";
import { StoreProvider, useStore } from "@/lib/store";
import { Logo } from "./logo";
import { OfflineBanner } from "./pwa";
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
	{ href: "/previsao/", label: "Previsão", icon: CalendarClock },
	{ href: "/recorrencias/", label: "Recorrências", icon: Repeat },
	{ href: "/relatorios/", label: "Relatórios", icon: ChartColumn },
	{ href: "/configuracoes/", label: "Configurações", icon: Settings },
];

const clean = (path: string) => path.replace(/\/+$/, "") || "/";

export async function signOut() {
	await auth.logout().catch(() => null);
	window.location.replace("/login/");
}

const DESKTOP = "(min-width: 64rem)";

/**
 * iOS (Safari e app instalado): com o teclado aberto o sistema empurra a página para mostrar o campo e, ao fechar,
 * nem sempre a devolve. Com a barra inferior em `position: fixed` e a página rolando, ela ficava presa no meio da
 * tela, um teclado acima do lugar (bug do WebKit, 297779). Por isso, no celular, a casca tem a altura da tela, quem
 * rola é a área de conteúdo e a barra é um item do fluxo: a página em si nunca rola, e o lugar certo dela é sempre
 * o topo. Quando o teclado fecha (o foco saiu do campo, o viewport visual voltou a crescer), ela é devolvida para lá.
 */
function useKeyboardReset() {
	useEffect(() => {
		let timer = 0;
		const reset = () => {
			const el = document.activeElement;
			// Ainda digitando (o foco só passou para outro campo), desktop (a página rola de verdade) ou zoom de pinça.
			if (el instanceof HTMLElement && (el.isContentEditable || el.matches("input, textarea, select"))) return;
			if (window.matchMedia(DESKTOP).matches || (window.visualViewport?.scale ?? 1) > 1.01) return;
			window.scrollTo(0, 0);
		};
		// O teclado leva uns 250 ms para sair de cena.
		const later = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(reset, 300);
		};
		document.addEventListener("focusout", later);
		window.visualViewport?.addEventListener("resize", later);
		return () => {
			window.clearTimeout(timer);
			document.removeEventListener("focusout", later);
			window.visualViewport?.removeEventListener("resize", later);
		};
	}, []);
}

function Toast() {
	const { toast } = useStore();
	return (
		<div
			aria-live="polite"
			className="pointer-events-none absolute inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4 lg:fixed lg:bottom-6 lg:justify-end lg:px-6"
		>
			{toast && (
				<div
					key={toast.id}
					role="status"
					className={cx(
						"pointer-events-auto flex max-w-full animate-enter items-center gap-2 rounded-lg border bg-raise px-4 py-3 text-sm shadow-[0_12px_32px_-12px_rgb(0_0_0/0.9)]",
						toast.tone === "error" ? "border-neg/40 text-neg" : "border-line-strong text-ink",
					)}
				>
					{toast.tone === "error" ? (
						<TriangleAlert className="size-4 shrink-0" aria-hidden />
					) : (
						<CheckCircle2 className="size-4 shrink-0 text-pos" aria-hidden />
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
	const scroller = useRef<HTMLDivElement>(null);
	useKeyboardReset();
	// No celular a área de conteúdo é a mesma entre as telas: cada tela começa do topo.
	// biome-ignore lint/correctness/useExhaustiveDependencies: roda a cada troca de tela
	useLayoutEffect(() => {
		scroller.current?.scrollTo(0, 0);
	}, [path]);
	const tab = (on: boolean) =>
		cx(
			"flex min-w-0 flex-col items-center gap-1 rounded-lg py-1.5 text-[10px] transition-colors",
			on ? "font-medium text-accent" : "text-dim",
		);

	return (
		// Celular: coluna da altura da tela (conteúdo rolável + barra no fluxo). Desktop: página normal ao lado da barra lateral.
		<div className="relative flex h-dvh flex-col overflow-hidden lg:block lg:h-auto lg:overflow-visible lg:pl-64">
			{/* Desktop: barra lateral */}
			<aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-bg px-4 py-5 lg:flex">
				<Link href="/" className="self-start rounded-md px-1" aria-label="Whallet, início">
					<Logo />
				</Link>
				<button
					type="button"
					onClick={() => store.newTx()}
					className="mt-6 flex h-10 items-center justify-center gap-2 rounded-lg bg-accent text-sm font-medium text-accent-ink transition hover:bg-white/85 active:scale-[0.98]"
				>
					<Plus className="size-4" aria-hidden /> Novo lançamento
				</button>
				<nav className="mt-6 flex-1 space-y-0.5 overflow-y-auto" aria-label="Principal">
					{[...PRIMARY, ...SECONDARY].map((item) => (
						<Link
							key={item.href}
							href={item.href}
							aria-current={active(item) ? "page" : undefined}
							className={cx(
								"flex h-9 items-center gap-3 rounded-lg px-3 text-sm transition-colors",
								active(item) ? "bg-white/10 font-medium text-accent" : "text-mute hover:bg-white/6 hover:text-ink",
							)}
						>
							<item.icon className="size-4" aria-hidden />
							{item.label}
						</Link>
					))}
				</nav>
				<button
					type="button"
					onClick={signOut}
					className="flex h-9 items-center gap-3 rounded-lg px-3 text-sm text-mute transition-colors hover:bg-white/6 hover:text-ink"
				>
					<LogOut className="size-4" aria-hidden /> Sair
				</button>
			</aside>

			{/* Celular: sem barra no topo; só um véu atrás do relógio quando o app roda instalado. */}
			<div
				className="absolute inset-x-0 top-0 z-20 h-[env(safe-area-inset-top)] bg-bg/80 backdrop-blur-xl lg:hidden"
				aria-hidden
			/>

			<div
				ref={scroller}
				className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain lg:overflow-visible"
			>
				<main className="mx-auto w-full max-w-7xl pb-24 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[calc(1.25rem+env(safe-area-inset-top))] lg:px-8 lg:pb-12 lg:pt-8">
					<OfflineBanner />
					{children}
				</main>
			</div>

			{/* Celular: barra inferior no fluxo da casca (sem position: fixed) e o "+" ancorado nela. */}
			<div className="relative z-30 shrink-0 lg:hidden">
				<button
					type="button"
					onClick={() => store.newTx()}
					aria-label="Novo lançamento"
					className="absolute bottom-full right-4 mb-3 grid size-14 place-items-center rounded-full bg-accent text-accent-ink shadow-[0_8px_24px_-6px_rgb(0_0_0/0.9)] ring-1 ring-black/10 transition active:scale-95"
				>
					<Plus className="size-6" strokeWidth={2.25} aria-hidden />
				</button>
				<nav aria-label="Principal" className="safe-bottom grid grid-cols-5 border-t border-line bg-bg px-1 pt-1.5">
					{PRIMARY.map((item) => (
						<Link
							key={item.href}
							href={item.href}
							aria-current={active(item) ? "page" : undefined}
							className={tab(active(item))}
						>
							<item.icon className="size-5" aria-hidden />
							<span className="max-w-full truncate">{item.label}</span>
						</Link>
					))}
					<button type="button" onClick={() => setMore(true)} aria-haspopup="dialog" className={tab(inMore)}>
						<Ellipsis className="size-5" aria-hidden />
						<span>Mais</span>
					</button>
				</nav>
			</div>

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
									"flex items-center gap-3 rounded-lg border px-3 py-3.5 text-sm transition active:scale-[0.98]",
									active(item) ? "border-line-strong bg-white/10 text-ink" : "border-line bg-white/3 text-ink",
								)}
							>
								<item.icon className={cx("size-5", active(item) ? "text-accent" : "text-mute")} aria-hidden />
								{item.label}
							</Link>
						))}
						<button
							type="button"
							onClick={signOut}
							className="col-span-2 flex items-center justify-center gap-3 rounded-lg border border-line bg-white/3 px-3 py-3.5 text-sm text-neg transition active:scale-[0.98]"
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
