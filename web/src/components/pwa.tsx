"use client";

import { WifiOff } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

/** Registra o service worker (public/sw.js). Só no build: em `next dev` o cache atrapalharia. */
export function RegisterServiceWorker() {
	useEffect(() => {
		if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
		navigator.serviceWorker.register("/sw.js").catch(() => null);
	}, []);
	return null;
}

function subscribe(notify: () => void) {
	window.addEventListener("online", notify);
	window.addEventListener("offline", notify);
	return () => {
		window.removeEventListener("online", notify);
		window.removeEventListener("offline", notify);
	};
}

/** Aviso enquanto o aparelho está sem rede: as telas abrem do cache, os dados não. */
export function OfflineBanner() {
	const online = useSyncExternalStore(
		subscribe,
		() => navigator.onLine,
		() => true,
	);
	if (online) return null;
	return (
		<p
			role="status"
			className="mb-4 flex items-center gap-2.5 rounded-2xl border border-warn/30 bg-warn/8 px-4 py-3 text-sm text-warn"
		>
			<WifiOff className="size-4 shrink-0" aria-hidden />
			Sem conexão. Os dados voltam quando a internet voltar; nada é lançado enquanto isso.
		</p>
	);
}
