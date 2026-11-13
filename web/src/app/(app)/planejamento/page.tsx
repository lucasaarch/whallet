"use client";

import { Plus, Sparkles, Target } from "lucide-react";
import { useState } from "react";
import { AreaChart, SplitBar } from "@/components/charts";
import { ConfirmButton } from "@/components/confirm";
import { MonthField, SelectField } from "@/components/picker";
import { Sheet, SheetForm } from "@/components/sheet";
import { OriginSelect, originRef } from "@/components/tx-form";
import {
	Badge,
	Button,
	Card,
	Empty,
	ErrorBox,
	Load,
	Money,
	MoneyField,
	MonthNav,
	Notes,
	Notice,
	PageHeader,
	Progress,
	Segmented,
	Stat,
	TextAreaField,
	TextField,
} from "@/components/ui";
import { api } from "@/lib/api";
import { brl, currentMonth, moneyText, monthLabel, monthShort, num, parseMoney } from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type { Goal, Goals, Leftover, ReservePlan } from "@/lib/types";

const MODES = [
	{ value: "fixed", label: "Prazo fixo" },
	{ value: "auto", label: "Automático" },
	{ value: "none", label: "Sem prazo" },
] as const;
const MODE_HINT = {
	fixed: "Você escolhe o mês; o Whallet diz quanto guardar por mês.",
	auto: "O Whallet calcula valor e prazo pela folga do caixa, na ordem de prioridade.",
	none: "Só acompanha o progresso, sem cobrança de prazo.",
};
const SOURCES = [
	{ value: "manual", label: "Eu informo quanto já guardei" },
	{ value: "account", label: "Saldo de uma conta" },
	{ value: "reserve", label: "Reserva de emergência" },
];
const TARGET_MODE: Record<string, string> = {
	expenses: "média de gastos",
	income: "média de receitas",
	fixed: "valor fixo",
};

function GoalForm({ goal, onDone }: { goal: Goal | null; onDone: () => void }) {
	const store = useStore();
	const submit = useSubmit();
	const account = goal?.account ? store.accounts.find((a) => a.name === goal.account) : undefined;
	const [form, setForm] = useState({
		name: goal?.name ?? "",
		target: moneyText(goal?.target),
		mode: (goal?.deadline_mode ?? "fixed") as Goal["deadline_mode"],
		deadline: goal?.deadline_mode === "fixed" ? (goal.deadline ?? "") : "",
		priority: String(goal?.priority ?? 1),
		source: (goal?.source ?? "manual") as Goal["source"],
		account: account ? `a:${account.id}` : "",
		saved: goal?.source === "manual" ? moneyText(goal.current) : "",
		notes: goal?.notes ?? "",
	});
	const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
		setForm((f) => ({ ...f, [key]: value }));

	const save = () =>
		submit.run(async () => {
			const target = parseMoney(form.target);
			if (!form.name.trim()) throw new Error("Dê um nome à meta.");
			if (!target || target <= 0) throw new Error("Informe o valor da meta.");
			if (form.mode === "fixed" && !form.deadline) throw new Error("Com prazo fixo, escolha o mês do prazo.");
			if (form.source === "account" && !form.account) throw new Error("Escolha a conta que guarda o dinheiro da meta.");
			const saved = parseMoney(form.saved || "0");
			if (saved === null || saved < 0) throw new Error("Valor já guardado inválido.");
			await api("upsert_goal", {
				name: goal?.name ?? form.name.trim(),
				target,
				deadline_mode: form.mode,
				deadline: form.mode === "fixed" ? form.deadline : undefined,
				priority: Number(form.priority) || 1,
				source: form.source,
				account: form.source === "account" ? originRef(form.account).account : undefined,
				saved: form.source === "manual" ? saved : undefined,
				notes: form.notes.trim() || null,
			});
			store.changed(goal ? "Meta atualizada" : "Meta criada");
			onDone();
		});
	const remove = () =>
		submit.run(async () => {
			if (!goal) return;
			await api("delete_goal", { name: goal.name });
			store.changed("Meta apagada");
			onDone();
		});

	return (
		<SheetForm
			onSubmit={save}
			busy={submit.busy}
			error={submit.error}
			extra={
				goal && (
					<ConfirmButton
						onConfirm={remove}
						disabled={submit.busy}
						title="Apagar meta?"
						message={`"${goal.name}" sai do planejamento. O dinheiro guardado não muda.`}
					>
						Apagar
					</ConfirmButton>
				)
			}
		>
			<TextField
				label="Nome"
				value={form.name}
				onValue={(v) => set("name", v)}
				placeholder="Ex.: Viagem, carro, entrada do apê"
				maxLength={100}
				disabled={goal !== null}
				hint={goal ? "O nome identifica a meta e não muda" : undefined}
				data-autofocus={goal ? undefined : true}
			/>
			<MoneyField label="Valor da meta" value={form.target} onValue={(v) => set("target", v)} />
			<div>
				<Segmented full label="Prazo" value={form.mode} options={MODES} onChange={(mode) => set("mode", mode)} />
				<p className="mt-1.5 text-xs text-dim">{MODE_HINT[form.mode]}</p>
			</div>
			{form.mode === "fixed" && (
				<MonthField label="Mês do prazo" value={form.deadline} onValue={(v) => set("deadline", v)} />
			)}
			{form.mode === "auto" && (
				<TextField
					label="Prioridade"
					inputMode="numeric"
					maxLength={3}
					value={form.priority}
					onValue={(v) => set("priority", v)}
					hint="1 recebe a folga primeiro"
				/>
			)}
			<SelectField
				label="De onde vem o progresso"
				value={form.source}
				onValue={(v) => set("source", v as Goal["source"])}
				options={SOURCES}
			/>
			{form.source === "account" && (
				<OriginSelect label="Conta da meta" cards={false} value={form.account} onValue={(v) => set("account", v)} />
			)}
			{form.source === "manual" && (
				<MoneyField label="Já guardado" value={form.saved} onValue={(v) => set("saved", v)} />
			)}
			<TextAreaField label="Notas" value={form.notes} onValue={(v) => set("notes", v)} maxLength={2000} />
		</SheetForm>
	);
}

function ReserveCard() {
	const plan = useApi<ReservePlan>("reserve_plan", { use_ai: false });
	const ai = useSubmit();
	const [advice, setAdvice] = useState<ReservePlan | null>(null);
	const ask = () => ai.run(async () => setAdvice(await api<ReservePlan>("reserve_plan", { use_ai: true })));

	return (
		<Card title="Reserva de emergência" className="lg:col-span-7">
			<Load state={plan} rows={5}>
				{(r) => (
					<div className="space-y-5">
						<div>
							<div className="flex flex-wrap items-end justify-between gap-3">
								<Stat
									big
									label="Guardado"
									value={r.current}
									hint={`meta de ${brl(r.target)} · ${TARGET_MODE[r.target_mode] ?? r.target_mode}`}
								/>
								<div className="flex flex-wrap gap-2">
									{r.coverage_months !== null && <Badge tone="cyan">cobre {num(r.coverage_months)} meses</Badge>}
									{r.gap <= 0 ? (
										<Badge tone="accent">meta batida</Badge>
									) : (
										r.months_to_target !== null && <Badge>{r.months_to_target} meses para a meta</Badge>
									)}
								</div>
							</div>
							<div className="mt-3">
								<Progress value={r.target > 0 ? (r.current / r.target) * 100 : 0} tone="cyan" />
							</div>
							{r.gap > 0 && <p className="mt-2 text-xs text-mute">Faltam {brl(r.gap)}.</p>}
						</div>
						{r.history_warning && <Notice>{r.history_warning}</Notice>}
						<div className="rounded-xl border border-line bg-white/3 p-4">
							<div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
								<p className="text-sm font-medium">Dá para guardar em {monthLabel(r.month)}</p>
								<Money value={r.available_to_save} className="text-lg font-semibold" />
							</div>
							<dl className="mb-4 space-y-1 text-xs text-mute">
								<div className="flex justify-between gap-3">
									<dt>
										Dia a dia separado
										{r.cash_plan.living_budget.source === "configurado" ? " (seu orçamento)" : " (média do histórico)"}
									</dt>
									<dd className="num text-ink">{brl(r.cash_plan.living_budget.monthly)}/mês</dd>
								</div>
								<div className="flex justify-between gap-3">
									<dt>Colchão que fica na conta</dt>
									<dd className="num text-ink">{brl(r.cash_plan.cushion)}</dd>
								</div>
								{r.cash_plan.starts_month && r.cash_plan.starts_month > r.month && (
									<div className="flex justify-between gap-3">
										<dt>A partir de {monthLabel(r.cash_plan.starts_month)}</dt>
										<dd className="num text-ink">{brl(r.cash_plan.monthly_capacity)}/mês</dd>
									</div>
								)}
							</dl>
							<SplitBar
								parts={[
									{ name: "Reserva", value: r.distribution.reserve, tone: "cyan" },
									{ name: "Investimentos", value: r.distribution.investments, tone: "accent" },
									{ name: "Livre", value: r.distribution.free, tone: "mute" },
								]}
							/>
							{r.after_target && (
								<p className="mt-3 text-xs text-mute">
									Depois da meta{r.after_target.from_month ? ` (${monthLabel(r.after_target.from_month)})` : ""}:{" "}
									{brl(r.after_target.investments)} para investir e {brl(r.after_target.free)} livres por mês.
								</p>
							)}
						</div>
						{r.reserve_projection.length > 1 && (
							<div>
								<p className="mb-1 text-xs text-mute">Reserva projetada com o aporte sugerido</p>
								<AreaChart
									height={150}
									tone="cyan"
									label="Reserva projetada"
									points={r.reserve_projection.map((p) => ({ label: monthShort(p.month), value: p.reserve }))}
								/>
							</div>
						)}
						{r.reserve_sources.length > 0 && (
							<div>
								<p className="mb-2 text-xs text-mute">Onde a reserva está</p>
								<ul className="space-y-1.5 text-sm">
									{r.reserve_sources.map((s) => (
										<li key={`${s.type}-${s.name}`} className="flex items-baseline justify-between gap-3">
											<span className="min-w-0 truncate">
												{s.name}
												{s.excluded ? <span className="text-xs text-mute"> · {brl(s.excluded)} fora</span> : null}
											</span>
											<Money value={s.value} className="font-medium" />
										</li>
									))}
								</ul>
							</div>
						)}
						<div className="space-y-3 border-t border-line pt-4">
							<Button onClick={ask} disabled={ai.busy}>
								<Sparkles className="size-4 text-accent" aria-hidden />
								{ai.busy ? "Consultando a IA…" : "Pedir recomendação da IA"}
							</Button>
							{ai.error && <ErrorBox message={ai.error} />}
							{advice?.ai_error && <ErrorBox message={advice.ai_error} />}
							{typeof advice?.ai === "string" && <Notice tone="info">{advice.ai}</Notice>}
							{advice?.ai && typeof advice.ai === "object" && (
								<div className="space-y-2 rounded-xl border border-accent/25 bg-accent/5 p-4 text-sm">
									<p>
										Aporte recomendado:{" "}
										<span className="num font-semibold text-accent">{brl(advice.ai.recommended_contribution)}</span>
									</p>
									<p className="whitespace-pre-wrap leading-relaxed text-ink/90">{advice.ai.reasoning}</p>
									<Notes items={[...advice.ai.adjustments, ...advice.ai.warnings]} />
									<p className="text-[11px] text-dim">Modelo: {advice.ai.model}</p>
								</div>
							)}
						</div>
						<Notes items={r.notes} />
					</div>
				)}
			</Load>
		</Card>
	);
}

function LeftoverCard() {
	const [month, setMonth] = useState(currentMonth);
	const state = useApi<Leftover>("month_leftover", { month });
	const line = (label: string, value: number, strong?: boolean) => (
		<div className="flex items-baseline justify-between gap-3 text-sm">
			<dt className={strong ? "font-medium" : "text-mute"}>{label}</dt>
			<dd>
				<Money value={value} signed={strong} className={strong ? "font-semibold" : ""} />
			</dd>
		</div>
	);
	return (
		<Card title="Sobra PF + PJ" className="lg:col-span-5" action={<MonthNav month={month} onChange={setMonth} />}>
			<Load state={state} rows={5}>
				{(l) => (
					<div className="space-y-4">
						<div>
							<p className="mb-2 flex items-center gap-2 text-sm font-medium">
								<Badge tone="cyan">PJ</Badge> Empresa
							</p>
							<dl className="space-y-1.5">
								{line("Receitas", l.pj.income)}
								{line("Despesas", -l.pj.expenses)}
								{line("Resultado antes de retiradas", l.pj.result_before_distributions)}
								{line("Já retirado (pró-labore/lucros)", -l.pj.already_distributed)}
								{l.pj.cash_end_of_month_projected !== null &&
									line("Caixa previsto no fim do mês", l.pj.cash_end_of_month_projected)}
								{line("Dá para distribuir", l.pj.distributable_profit, true)}
							</dl>
						</div>
						<div className="border-t border-line pt-4">
							<p className="mb-2 flex items-center gap-2 text-sm font-medium">
								<Badge>PF</Badge> Pessoa física
							</p>
							<dl className="space-y-1.5">
								{line("Receitas", l.pf.income)}
								{line("Despesas", -l.pf.expenses)}
								{line("Sobra hoje", l.pf.leftover, true)}
								{line("Sobra se distribuir o lucro", l.pf.leftover_if_distributed, true)}
							</dl>
						</div>
						<Notes items={l.notes} />
					</div>
				)}
			</Load>
		</Card>
	);
}

function goalDeadline(goal: Goal) {
	if (goal.deadline_mode === "none") return "sem prazo";
	if (!goal.deadline) return goal.deadline_mode === "auto" ? "prazo ainda não calculado" : "sem prazo";
	return `${goal.estimated ? "previsão" : "prazo"} ${monthLabel(goal.deadline)}`;
}

export default function PlanningPage() {
	const goals = useApi<Goals>("list_goals");
	const [form, setForm] = useState<{ goal: Goal | null } | null>(null);

	return (
		<>
			<PageHeader title="Planejamento" subtitle="Reserva, metas e quanto sobra para a PF" />
			<div className="grid gap-4 lg:grid-cols-12">
				<ReserveCard />
				<LeftoverCard />
				<Card
					title="Metas"
					className="lg:col-span-12"
					action={
						<Button size="sm" variant="primary" onClick={() => setForm({ goal: null })}>
							<Plus className="size-3.5" aria-hidden /> Nova meta
						</Button>
					}
				>
					<Load state={goals} rows={4}>
						{(g) => (
							<div className="space-y-4">
								<div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-line bg-white/3 p-4">
									<Stat
										label="Folga do caixa por mês"
										value={g.saving_capacity.monthly_capacity}
										tone={g.saving_capacity.monthly_capacity > 0 ? "pos" : "plain"}
										hint={
											g.saving_capacity.starts_month
												? `a partir de ${monthLabel(g.saving_capacity.starts_month)}`
												: `em ${g.saving_capacity.horizon_months} meses de projeção`
										}
									/>
									<div className="space-y-0.5 text-right text-xs text-mute">
										<p>
											Dia a dia <Money value={g.saving_capacity.living_budget.monthly} className="text-ink" />
											/mês · colchão <Money value={g.saving_capacity.cushion} className="text-ink" />
										</p>
										<p>
											Pior dia projetado:{" "}
											<Money value={g.saving_capacity.lowest_projected_balance} className="text-ink" /> em{" "}
											{monthLabel(g.saving_capacity.lowest_month)}
										</p>
									</div>
								</div>
								{g.saving_capacity.warning && <Notice>{g.saving_capacity.warning}</Notice>}
								{g.goals.length === 0 ? (
									<Empty icon={Target} title="Nenhuma meta ainda">
										Crie uma meta com prazo fixo, automático ou sem prazo e acompanhe o progresso por aqui.
									</Empty>
								) : (
									<ul className="grid gap-3 lg:grid-cols-2">
										{g.goals.map((goal) => (
											<li key={goal.id}>
												<button
													type="button"
													onClick={() => setForm({ goal })}
													className="block w-full rounded-xl border border-line bg-white/3 p-4 text-left transition hover:border-line-strong hover:bg-white/5"
												>
													<span className="flex items-center justify-between gap-3">
														<span className="truncate font-medium">{goal.name}</span>
														<span className="flex shrink-0 gap-1.5">
															{goal.on_track === true && <Badge tone="accent">no ritmo</Badge>}
															{goal.on_track === false && <Badge tone="neg">apertada</Badge>}
															<Badge>{MODES.find((m) => m.value === goal.deadline_mode)?.label}</Badge>
														</span>
													</span>
													<span className="num mt-3 flex items-baseline justify-between gap-3 text-sm">
														<span>
															<span className="font-semibold">{brl(goal.current)}</span>{" "}
															<span className="text-mute">de {brl(goal.target)}</span>
														</span>
														<span className="text-xs text-mute">{num(goal.progress_pct)}%</span>
													</span>
													<span className="mt-2 block">
														<Progress value={goal.progress_pct} tone={goal.on_track === false ? "warn" : "accent"} />
													</span>
													<span className="mt-2 block text-xs text-mute">
														{goalDeadline(goal)}
														{goal.monthly_needed !== null && goal.gap > 0
															? ` · ${brl(goal.monthly_needed)} por mês`
															: ""}
														{goal.source === "account" && goal.account ? ` · ${goal.account}` : ""}
														{goal.source === "reserve" ? " · reserva" : ""}
													</span>
													{goal.warning && <span className="mt-2 block text-xs text-warn">{goal.warning}</span>}
												</button>
											</li>
										))}
									</ul>
								)}
								<Notes items={g.saving_capacity.notes} />
							</div>
						)}
					</Load>
				</Card>
			</div>
			<Sheet open={form !== null} onClose={() => setForm(null)} title={form?.goal ? "Editar meta" : "Nova meta"}>
				{form && <GoalForm goal={form.goal} onDone={() => setForm(null)} />}
			</Sheet>
		</>
	);
}
