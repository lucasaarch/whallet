"use client";

import { Landmark, Plus, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Sheet, SheetForm } from "@/components/sheet";
import {
	Badge,
	Button,
	Card,
	Empty,
	Load,
	Money,
	MoneyField,
	PageHeader,
	Row,
	Rows,
	SelectField,
	Stat,
	TextField,
	Toggle,
} from "@/components/ui";
import { api, changes } from "@/lib/api";
import { ACCOUNT_KIND, brl, moneyText, parseMoney } from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type { Account, Scope } from "@/lib/types";

function AccountForm({ account, onDone }: { account: Account | null; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const original = {
		name: account?.name ?? "",
		scope: (account?.scope ?? "pf") as Scope,
		kind: account?.kind ?? "checking",
		institution: account?.institution ?? "",
		initial_balance: moneyText(account?.initial_balance ?? 0),
		is_reserve: account?.is_reserve ?? false,
		reserve_excluded: moneyText(account?.reserve_excluded || null),
		archived: account?.archived ?? false,
	};
	const [form, setForm] = useState(original);
	const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
		setForm((f) => ({ ...f, [key]: value }));

	const save = () =>
		submit.run(async () => {
			if (!form.name.trim()) throw new Error("Informe o nome da conta.");
			if (parseMoney(form.initial_balance || "0") === null) throw new Error("Saldo inicial inválido.");
			const excluded = parseMoney(form.reserve_excluded || "0");
			if (excluded === null || excluded < 0) throw new Error("Valor fora da reserva inválido.");
			const body = (f: typeof form) => ({
				name: f.name.trim(),
				scope: f.scope,
				kind: f.kind,
				institution: f.institution.trim() || (account ? null : undefined),
				initial_balance: parseMoney(f.initial_balance || "0") ?? 0,
				is_reserve: f.is_reserve,
				reserve_excluded: f.is_reserve ? (parseMoney(f.reserve_excluded || "0") ?? 0) : 0,
				archived: account ? f.archived : undefined,
			});
			if (account) {
				const diff = changes(body(original), body(form));
				if (Object.keys(diff).length) {
					await api("update_account", { account: account.id, ...diff });
					store.changed("Conta atualizada");
				}
			} else {
				await api("create_account", body(form));
				store.changed("Conta criada");
			}
			onDone();
		});

	return (
		<SheetForm onSubmit={save} busy={submit.busy} error={submit.error}>
			<TextField
				label="Nome"
				value={form.name}
				onValue={(v) => set("name", v)}
				placeholder="Ex.: Nubank PF"
				maxLength={100}
				data-autofocus={account ? undefined : true}
			/>
			<div className="grid grid-cols-2 gap-3">
				<SelectField label="PF ou PJ" value={form.scope} onValue={(v) => set("scope", v as Scope)}>
					<option value="pf">PF</option>
					<option value="pj">PJ</option>
				</SelectField>
				<SelectField label="Tipo" value={form.kind} onValue={(v) => set("kind", v)}>
					{Object.entries(ACCOUNT_KIND).map(([value, label]) => (
						<option key={value} value={value}>
							{label}
						</option>
					))}
				</SelectField>
			</div>
			<TextField
				label="Instituição"
				value={form.institution}
				onValue={(v) => set("institution", v)}
				placeholder="Banco ou corretora"
				maxLength={100}
			/>
			<MoneyField
				label={account ? "Saldo inicial" : "Saldo atual"}
				value={form.initial_balance}
				onValue={(v) => set("initial_balance", v)}
				hint={
					account
						? `Ponto de partida antes dos lançamentos. Saldo de hoje: ${brl(account.balance)}`
						: "Quanto há na conta hoje; os lançamentos partem daqui"
				}
			/>
			<Toggle
				label="Guarda a reserva de emergência"
				hint="O saldo desta conta conta como reserva"
				checked={form.is_reserve}
				onChange={(v) => set("is_reserve", v)}
			/>
			{form.is_reserve && (
				<MoneyField
					label="Parte que não conta como reserva"
					value={form.reserve_excluded}
					onValue={(v) => set("reserve_excluded", v)}
					hint="Ex.: CDB que garante o limite do cartão"
				/>
			)}
			{account && (
				<Toggle
					label="Arquivada"
					hint="Some das listas e dos formulários; o histórico fica"
					checked={form.archived}
					onChange={(v) => set("archived", v)}
				/>
			)}
		</SheetForm>
	);
}

export default function AccountsPage() {
	const state = useApi<Account[]>("list_accounts", { include_archived: true });
	const [form, setForm] = useState<{ account: Account | null } | null>(null);

	return (
		<>
			<PageHeader title="Contas" subtitle="Saldos de pessoa física e da empresa">
				<Button variant="primary" onClick={() => setForm({ account: null })}>
					<Plus className="size-4" aria-hidden /> Nova conta
				</Button>
			</PageHeader>
			<Load state={state} rows={6}>
				{(accounts) => {
					if (!accounts.length) {
						return (
							<Card>
								<Empty icon={Landmark} title="Nenhuma conta cadastrada">
									Comece pela conta corrente: é dela que saem e entram os lançamentos.
								</Empty>
							</Card>
						);
					}
					const active = accounts.filter((a) => !a.archived);
					const sum = (list: Account[]) => list.reduce((s, a) => s + a.balance, 0);
					const reserve = active.filter((a) => a.is_reserve).reduce((s, a) => s + a.balance - a.reserve_excluded, 0);
					const groups = [
						{ title: "Pessoa física", list: accounts.filter((a) => a.scope === "pf") },
						{ title: "Empresa (PJ)", list: accounts.filter((a) => a.scope === "pj") },
					].filter((g) => g.list.length);
					return (
						<div className="space-y-4">
							<Card>
								<div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
									<Stat label="Total" value={sum(active)} />
									<Stat label="PF" value={sum(active.filter((a) => a.scope === "pf"))} />
									<Stat label="PJ" value={sum(active.filter((a) => a.scope === "pj"))} />
									<Stat label="Em reserva" value={reserve} />
								</div>
							</Card>
							<div className="grid gap-4 lg:grid-cols-2">
								{groups.map((group) => (
									<Card key={group.title} pad={false} title={group.title}>
										<Rows>
											{group.list.map((account) => (
												<Row
													key={account.id}
													dim={account.archived}
													icon={
														account.is_reserve ? (
															<ShieldCheck className="size-4 text-cyan" aria-hidden />
														) : (
															<Landmark className="size-4" aria-hidden />
														)
													}
													title={account.name}
													detail={
														<>
															<span className="truncate">
																{ACCOUNT_KIND[account.kind] ?? account.kind}
																{account.institution ? ` · ${account.institution}` : ""}
															</span>
															{account.is_reserve && <Badge tone="cyan">Reserva</Badge>}
															{account.archived && <Badge>Arquivada</Badge>}
														</>
													}
													right={
														<>
															<Money
																value={account.balance}
																className={account.balance < 0 ? "font-medium text-neg" : "font-medium"}
															/>
															{account.is_reserve && account.reserve_excluded > 0 && (
																<span className="num block text-[11px] text-mute">
																	{brl(account.reserve_excluded)} fora da reserva
																</span>
															)}
														</>
													}
													onClick={() => setForm({ account })}
												/>
											))}
										</Rows>
									</Card>
								))}
							</div>
						</div>
					);
				}}
			</Load>
			<Sheet open={form !== null} onClose={() => setForm(null)} title={form?.account ? "Editar conta" : "Nova conta"}>
				{form && <AccountForm account={form.account} onDone={() => setForm(null)} />}
			</Sheet>
		</>
	);
}
