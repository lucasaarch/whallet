/** A baleia-carteira em traço branco (public/logo.svg; a marca simples do favicon é public/icon.svg). */
export function Mark({ className = "" }: { className?: string }) {
	// biome-ignore lint/performance/noImgElement: export estático, sem o otimizador de imagens do Next
	return <img src="/logo.svg" alt="" width={64} height={64} className={`shrink-0 select-none ${className}`} />;
}

export function Logo() {
	return (
		<span className="inline-flex items-center gap-1.5 font-semibold tracking-[-0.03em]">
			<Mark className="size-10" />
			<span className="text-lg text-mute">
				<span className="text-accent">wh</span>allet
			</span>
		</span>
	);
}
