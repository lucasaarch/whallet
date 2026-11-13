"use client";

import { LockKeyhole } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Mark } from "@/components/logo";
import { Button, ErrorBox, TextField } from "@/components/ui";
import { auth, errorText } from "@/lib/api";

export default function LoginPage() {
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Quem já tem sessão não precisa ver o login.
	useEffect(() => {
		auth.me().then(
			(me) => me.authenticated && window.location.replace("/"),
			() => null,
		);
	}, []);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		if (!username.trim() || !password) {
			setError("Informe usuário e senha.");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await auth.login(username.trim(), password);
			window.location.replace("/");
		} catch (e) {
			setError(errorText(e));
			setBusy(false);
		}
	};

	return (
		<main className="grid min-h-dvh place-items-center px-4 py-10">
			<title>Entrar · Whallet</title>
			<div className="w-full max-w-sm animate-enter">
				<div className="mb-8 flex flex-col items-center text-center">
					<Mark className="size-32" />
					<p className="-mt-1 text-3xl font-semibold tracking-[-0.04em] text-mute">
						<span className="text-accent">wh</span>allet
					</p>
					<p className="mt-2 text-sm text-mute">Suas finanças PF + PJ num lugar só.</p>
				</div>
				<form onSubmit={submit} className="surface space-y-4 rounded-xl p-5" noValidate>
					<h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
						<LockKeyhole className="size-4 text-mute" aria-hidden /> Entrar
					</h1>
					<TextField
						label="Usuário"
						name="username"
						autoComplete="username"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
						value={username}
						onValue={setUsername}
					/>
					<TextField
						label="Senha"
						name="password"
						type="password"
						autoComplete="current-password"
						value={password}
						onValue={setPassword}
					/>
					{error && <ErrorBox message={error} />}
					<Button type="submit" variant="primary" className="w-full" disabled={busy}>
						{busy ? "Entrando…" : "Entrar"}
					</Button>
				</form>
				<p className="mt-6 text-center text-xs text-dim">Acesso único definido no servidor.</p>
			</div>
		</main>
	);
}
