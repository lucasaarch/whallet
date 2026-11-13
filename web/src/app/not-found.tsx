import Link from "next/link";
import { Mark } from "@/components/logo";

export default function NotFound() {
	return (
		<main className="grid min-h-dvh place-items-center px-6 text-center">
			<title>Página não encontrada · Whallet</title>
			<div>
				<Mark className="mx-auto size-20" />
				<p className="num text-6xl font-semibold tracking-[-0.04em] text-accent">404</p>
				<h1 className="mt-3 text-xl font-semibold tracking-tight">Página não encontrada</h1>
				<p className="mt-2 text-sm text-mute">O endereço não existe ou mudou de lugar.</p>
				<Link
					href="/"
					className="mt-6 inline-flex h-11 items-center rounded-lg bg-accent px-5 text-sm font-medium text-accent-ink transition hover:bg-white/85"
				>
					Voltar para o início
				</Link>
			</div>
		</main>
	);
}
