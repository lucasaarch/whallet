"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, errorText } from "./api";
import type { Account, Card, Category } from "./types";

export type TxPreset = {
	type?: "income" | "expense";
	amount?: number;
	date?: string;
	description?: string;
	category?: string | null;
	counterparty?: string | null;
	notes?: string | null;
	installments?: number;
	card?: string;
	account?: string;
};

type Toast = { id: number; message: string; tone: "ok" | "error" };

type Store = {
	username: string | null;
	/** Contas, cartões e categorias ativos, para os formulários. */
	accounts: Account[];
	cards: Card[];
	categories: Category[];
	/** Muda a cada alteração de dados: as telas recarregam. */
	version: number;
	/** Avise depois de gravar algo; com mensagem, mostra o aviso. */
	changed: (message?: string) => void;
	notify: (message: string, tone?: Toast["tone"]) => void;
	toast: Toast | null;
	/** Abre o formulário de novo lançamento (de qualquer tela). */
	newTx: (preset?: TxPreset) => void;
	txPreset: TxPreset | null;
	closeTx: () => void;
};

const StoreContext = createContext<Store | null>(null);

export function useStore(): Store {
	const store = useContext(StoreContext);
	if (!store) throw new Error("useStore fora do StoreProvider");
	return store;
}

export function StoreProvider({ username, children }: { username: string | null; children: ReactNode }) {
	const [version, setVersion] = useState(0);
	const [refs, setRefs] = useState<Pick<Store, "accounts" | "cards" | "categories">>({
		accounts: [],
		cards: [],
		categories: [],
	});
	const [toast, setToast] = useState<Toast | null>(null);
	const [txPreset, setTxPreset] = useState<TxPreset | null>(null);

	const notify = useCallback((message: string, tone: Toast["tone"] = "ok") => {
		setToast({ id: Date.now(), message, tone });
	}, []);
	const changed = useCallback(
		(message?: string) => {
			setVersion((v) => v + 1);
			if (message) notify(message);
		},
		[notify],
	);

	useEffect(() => {
		if (!toast) return;
		const timer = setTimeout(() => setToast(null), toast.tone === "error" ? 6000 : 3500);
		return () => clearTimeout(timer);
	}, [toast]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: version é o gatilho de recarga
	useEffect(() => {
		let alive = true;
		Promise.all([api<Account[]>("list_accounts"), api<Card[]>("list_cards"), api<Category[]>("list_categories")]).then(
			([accounts, cards, categories]) => alive && setRefs({ accounts, cards, categories }),
			(error) => alive && notify(errorText(error), "error"),
		);
		return () => {
			alive = false;
		};
	}, [version, notify]);

	const value = useMemo<Store>(
		() => ({
			username,
			...refs,
			version,
			changed,
			notify,
			toast,
			newTx: (preset) => setTxPreset(preset ?? {}),
			txPreset,
			closeTx: () => setTxPreset(null),
		}),
		[username, refs, version, changed, notify, toast, txPreset],
	);
	return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

type ApiState<T> = { data?: T; error?: string; loading: boolean };

/**
 * Lê uma ação e recarrega quando os parâmetros mudam ou quando algo é gravado (store.version).
 * Mantém o dado anterior enquanto recarrega; `action` nulo não busca nada.
 */
export function useApi<T>(action: string | null, input?: object): ApiState<T> & { reload: () => void } {
	const { version } = useStore();
	const [nonce, setNonce] = useState(0);
	const key = action ? JSON.stringify([action, input ?? {}]) : null;
	const [state, setState] = useState<ApiState<T> & { key: string | null }>({ loading: key !== null, key });

	// biome-ignore lint/correctness/useExhaustiveDependencies: version e nonce são gatilhos de recarga
	useEffect(() => {
		if (!key) return;
		let alive = true;
		const [name, body] = JSON.parse(key) as [string, object];
		setState((s) => ({ data: s.key === key ? s.data : undefined, loading: true, key }));
		api<T>(name, body).then(
			(data) => alive && setState({ data, loading: false, key }),
			(error) => alive && setState((s) => ({ data: s.data, error: errorText(error), loading: false, key })),
		);
		return () => {
			alive = false;
		};
	}, [key, version, nonce]);

	const reload = useCallback(() => setNonce((n) => n + 1), []);
	return { data: state.key === key ? state.data : undefined, error: state.error, loading: state.loading, reload };
}

/** Envio de formulário: estado de espera e erro da API (400 `{error}`) para mostrar na tela. */
export function useSubmit() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = useCallback(async (task: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await task();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}, []);
	return { busy, error, setError, run };
}
