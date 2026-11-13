"use client";

import { LogOut } from "lucide-react";
import { type FormEvent, useState } from "react";
import { SelectField } from "@/components/picker";
import { signOut } from "@/components/shell";
import { Button, Card, ErrorBox, Load, MoneyField, PageHeader, TextAreaField, TextField } from "@/components/ui";
import { api, changes } from "@/lib/api";
import { moneyText, num, parseMoney } from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type { Settings } from "@/lib/types";

const number = (text: string) => Number(text.replace(",", "."));

function SettingsForm({ settings }: { settings: Settings }) {
	const store = useStore();
	const submit = useSubmit();
	const original = {
		reserve_target_mode: settings.reserve_target_mode as string,
		reserve_months: String(settings.reserve_months).replace(".", ","),
		reserve_target_amount: moneyText(settings.reserve_target_amount),
		reserve_horizon_months: String(settings.reserve_horizon_months),
		reserve_min_rate: String(Math.round(settings.reserve_min_rate * 100)),
		invest_share: String(Math.round(settings.invest_share * 100)),
		living_budget: moneyText(settings.living_budget),
		notes_for_ai: settings.notes_for_ai ?? "",
	};
	const [form, setForm] = useState(original);
	const set = <K extends keyof typeof form>(key: K, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const d = settings.defaults;

	const save = (event: FormEvent) => {
		event.preventDefault();
		submit.run(async () => {
			const body = (f: typeof form) => ({
				reserve_target_mode: f.reserve_target_mode,
				reserve_months: number(f.reserve_months),
				reserve_target_amount: parseMoney(f.reserve_target_amount),
				reserve_horizon_months: number(f.reserve_horizon_months),
				reserve_min_rate: number(f.reserve_min_rate) / 100,
				invest_share: number(f.invest_share) / 100,
				living_budget: parseMoney(f.living_budget),
				notes_for_ai: f.notes_for_ai.trim(),
			});
			const next = body(form);
			if (!(next.reserve_months > 0 && next.reserve_months <= 36)) throw new Error("Meses de cobertura: entre 1 e 36.");
			if (
				!(
					Number.isInteger(next.reserve_horizon_months) &&
					next.reserve_horizon_months > 0 &&
					next.reserve_horizon_months <= 120
				)
			)
				throw new Error("Prazo para completar: de 1 a 120 meses, número inteiro.");
			for (const rate of [next.reserve_min_rate, next.invest_share])
				if (!(rate >= 0 && rate <= 1)) throw new Error("Percentuais vão de 0 a 100.");
			if (next.reserve_target_mode === "fixed" && !next.reserve_target_amount)
				throw new Error("Com meta fixa, informe o valor da meta.");
			if (next.living_budget !== null && !(next.living_budget > 0))
				throw new Error("Orçamento do dia a dia: um valor maior que zero, ou vazio para usar a média.");
			const diff = changes(body(original), next);
			if (Object.keys(diff).length) {
				await api("update_settings", diff);
				store.changed("Configurações salvas");
			} else {
				store.notify("Nada para salvar");
			}
		});
	};

	return (
		<form onSubmit={save} className="space-y-4" noValidate>
			<Card title="Dia a dia">
				<MoneyField
					label="Orçamento do dia a dia (por mês)"
					value={form.living_budget}
					onValue={(v) => set("living_budget", v)}
					placeholder="Média do histórico"
					hint="Mercado, comida, lazer e compras: tudo fora das contas fixas, recorrências, parcelas e faturas já lançadas. O planejamento separa esse valor antes de dizer quanto dá para guardar. Vazio = média do histórico."
				/>
			</Card>
			<Card title="Reserva de emergência">
				<div className="grid gap-4 lg:grid-cols-2">
					<SelectField
						label="Como calcular a meta"
						value={form.reserve_target_mode}
						onValue={(v) => set("reserve_target_mode", v)}
						options={[
							{ value: "expenses", label: "Média de gastos × meses" },
							{ value: "income", label: "Média de receitas × meses" },
							{ value: "fixed", label: "Valor fixo" },
						]}
					/>
					{form.reserve_target_mode === "fixed" ? (
						<MoneyField
							label="Meta fixa da reserva"
							value={form.reserve_target_amount}
							onValue={(v) => set("reserve_target_amount", v)}
						/>
					) : (
						<TextField
							label="Meses de cobertura"
							inputMode="decimal"
							value={form.reserve_months}
							onValue={(v) => set("reserve_months", v)}
							hint={`Padrão: ${num(d.reserve_months)}`}
						/>
					)}
					<TextField
						label="Prazo para completar (meses)"
						inputMode="numeric"
						value={form.reserve_horizon_months}
						onValue={(v) => set("reserve_horizon_months", v)}
						hint={`Padrão: ${d.reserve_horizon_months}`}
					/>
					<TextField
						label="Mínimo da sobra para a reserva (%)"
						inputMode="numeric"
						value={form.reserve_min_rate}
						onValue={(v) => set("reserve_min_rate", v)}
						hint={`Até bater a meta. Padrão: ${num(d.reserve_min_rate * 100)}%`}
					/>
					<TextField
						label="Depois da meta, investir (%)"
						inputMode="numeric"
						value={form.invest_share}
						onValue={(v) => set("invest_share", v)}
						hint={`O resto da sobra fica livre. Padrão: ${num(d.invest_share * 100)}%`}
					/>
				</div>
			</Card>
			<Card title="Contexto para a IA">
				<TextAreaField
					label="O que a IA deve saber sobre você"
					rows={5}
					maxLength={4000}
					value={form.notes_for_ai}
					onValue={(v) => set("notes_for_ai", v)}
					placeholder="Ex.: sou PJ no Simples, pago escola das crianças em janeiro, quero trocar de carro em 2027"
					hint="Usado na recomendação da reserva (Planejamento)"
				/>
			</Card>
			{submit.error && <ErrorBox message={submit.error} />}
			<div className="flex justify-end">
				<Button type="submit" variant="primary" disabled={submit.busy} className="min-w-32">
					{submit.busy ? "Salvando…" : "Salvar"}
				</Button>
			</div>
		</form>
	);
}

export default function SettingsPage() {
	const store = useStore();
	const settings = useApi<Settings>("get_settings");
	return (
		<>
			<PageHeader title="Configurações" subtitle="Reserva, contexto da IA e sessão" />
			<div className="mx-auto max-w-3xl space-y-4 lg:mx-0">
				<Load state={settings} rows={5}>
					{(s) => <SettingsForm key={JSON.stringify(s)} settings={s} />}
				</Load>
				<Card title="Sessão">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="min-w-0">
							<p className="truncate text-sm font-medium">{store.username}</p>
							<p className="mt-0.5 text-xs text-mute">
								Acesso único definido no servidor. A API e o MCP continuam com o token próprio.
							</p>
						</div>
						<Button variant="danger" onClick={signOut}>
							<LogOut className="size-4" aria-hidden /> Sair
						</Button>
					</div>
				</Card>
			</div>
		</>
	);
}
