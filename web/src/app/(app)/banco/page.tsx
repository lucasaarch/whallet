"use client";

import { Building2, CreditCard, Download, Eye, Landmark, Link2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ConfirmButton } from "@/components/confirm";
import { DateField, SelectField } from "@/components/picker";
import { Badge, Button, Card, cx, Empty, ErrorBox, Load, Money, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { brl, dateBr, dateTimeBr, dayLabel, monthLabel } from "@/lib/format";
import { useApi, useStore, useSubmit } from "@/lib/store";
import type {
	BankAccount,
	BankCheck,
	BankEntry,
	BankItem,
	BankLink,
	BankStatus,
	BankSync,
	BankSyncAccount,
} from "@/lib/types";

type Tone = "mute" | "accent" | "neg" | "warn" | "cyan";

const ENVS = [
	["PLUGGY_CLIENT_ID", "Client ID da aplicação no painel do Pluggy"],
	["PLUGGY_CLIENT_SECRET", "Client Secret da mesma aplicação"],
	["PLUGGY_ITEM_IDS", "ids das conexões (items) com o banco, separados por vírgula"],
	["PLUGGY_AUTO_SYNC", "opcional: true importa sozinho na subida e a cada 6 h"],
];

const ITEM_STATUS: Record<string, { label: string; tone: Tone }> = {
	UPDATED: { label: "Em dia", tone: "accent" },
	UPDATING: { label: "Atualizando", tone: "cyan" },
	OUTDATED: { label: "Desatualizado", tone: "warn" },
	WAITING_USER_INPUT: { label: "Aguardando você", tone: "warn" },
	LOGIN_ERROR: { label: "Reconectar", tone: "neg" },
	ERROR: { label: "Erro", tone: "neg" },
};

function ItemLine({ item }: { item: BankItem }) {
	const status = ITEM_STATUS[item.status ?? ""] ?? { label: item.status ?? "Sem status", tone: "mute" as Tone };
	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 lg:px-5">
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">{item.bank ?? "Conexão"}</span>
				<span className="num block truncate text-xs text-dim">{item.id}</span>
			</span>
			<span className="text-xs text-mute">
				{item.last_updated_at ? `Atualizado pelo banco em ${dateTimeBr(item.last_updated_at)}` : "Sem atualização"}
			</span>
			<Badge tone={status.tone}>{status.label}</Badge>
			{item.error && <p className="w-full break-words text-xs text-neg">{item.error}</p>}
		</li>
	);
}

/** Saldo do banco × Whallet; no cartão, limite usado × faturas em aberto. */
function Check({ check, card }: { check: BankCheck; card: boolean }) {
	const ok = Math.abs(check.difference) < 0.005;
	return (
		<p className={cx("text-xs", ok ? "text-mute" : "text-warn")}>
			{card ? "Limite usado no banco" : "Saldo no banco"} <span className="num">{brl(check.bank)}</span>
			{card ? " · faturas em aberto no Whallet " : " · no Whallet "}
			<span className="num">{brl(check.whallet)}</span>
			{ok ? (
				" · batem"
			) : (
				<>
					{" · diferença de "}
					<span className="num">{brl(check.difference)}</span>
				</>
			)}
		</p>
	);
}

function AccountBlock({
	account,
	status,
	onChanged,
}: {
	account: BankAccount;
	status: BankStatus;
	onChanged: (message: string) => void;
}) {
	const store = useStore();
	const submit = useSubmit();
	const card = account.type === "CREDIT";
	const link = account.link;
	const taken = new Set(status.links.map((l) => (card ? l.card : l.account)));
	const options = (card ? store.cards : store.accounts).filter((o) => !taken.has(o.name));
	const suggested = options.find((o) => o.name === account.suggestion);
	// A sugestão vale até o dono escolher outra coisa (as listas chegam depois da primeira pintura).
	const [picked, setPicked] = useState<string | null>(null);
	const target = picked ?? (suggested ? String(suggested.id) : "");
	// Vazio é o normal: o Whallet já está conciliado e só entra o que aparecer no banco depois do vínculo.
	const [from, setFrom] = useState("");

	const save = () =>
		submit.run(async () => {
			if (!target) throw new Error(card ? "Escolha o cartão do Whallet." : "Escolha a conta do Whallet.");
			const linked = await api<BankLink>("link_bank_account", {
				pluggy_account: account.pluggy_account,
				[card ? "card" : "account"]: Number(target),
				...(from ? { sync_from: from } : {}),
			});
			onChanged(`Vinculada: ${baselineText(linked.baseline)}`);
		});
	const unlink = () =>
		submit.run(async () => {
			await api("link_bank_account", { pluggy_account: account.pluggy_account, account: null });
			onChanged("Vínculo removido");
		});

	const Icon = card ? CreditCard : Landmark;
	return (
		<li className="space-y-3 px-4 py-4 lg:px-5">
			<div className="flex items-start gap-3">
				<span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-white/4 text-mute">
					<Icon className="size-4" aria-hidden />
				</span>
				<div className="min-w-0 flex-1">
					<p className="truncate text-sm font-medium">{account.name}</p>
					<p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-mute">
						<span className="min-w-0 truncate">{[account.bank, account.number].filter(Boolean).join(" · ")}</span>
						<Badge tone={card ? "cyan" : "mute"}>{card ? "Cartão" : "Conta"}</Badge>
						{link ? <Badge tone="accent">Vinculada</Badge> : <Badge tone="warn">Sem vínculo</Badge>}
						{link?.has_news && <Badge tone="cyan">Novidades</Badge>}
					</p>
				</div>
				{account.balance !== null && (
					<div className="shrink-0 text-right">
						<Money value={account.balance} className="text-sm font-medium" />
						<span className="block text-[11px] text-mute">{card ? "fatura atual" : "saldo no banco"}</span>
					</div>
				)}
			</div>
			{link ? (
				<>
					<p className="text-xs text-mute">
						Vai para <span className="text-ink">{link.account ?? link.card}</span> · vinculada em{" "}
						{dateBr(link.baseline_date ?? link.sync_from)} · {baselineText(link.baseline)} ·{" "}
						{link.last_synced_at ? `importada em ${dateTimeBr(link.last_synced_at)}` : "ainda não importada"}
					</p>
					{account.check && <Check check={account.check} card={card} />}
					{account.warnings.map((warning) => (
						<Notice key={warning}>{warning}</Notice>
					))}
					<ConfirmButton
						size="sm"
						title="Desvincular esta conta?"
						message="Os lançamentos já importados ficam. Ao vincular de novo, a linha de base é refeita."
						confirm="Desvincular"
						onConfirm={unlink}
						disabled={submit.busy}
					>
						Desvincular
					</ConfirmButton>
				</>
			) : options.length ? (
				<>
					<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_auto] sm:items-end">
						<SelectField
							label={card ? "Cartão do Whallet" : "Conta do Whallet"}
							value={target}
							onValue={setPicked}
							options={options.map((option) => ({
								value: String(option.id),
								label: `${option.name} (${option.scope.toUpperCase()})`,
							}))}
						/>
						<DateField label="Trazer desde (opcional)" clearable value={from} onValue={setFrom} />
						<Button variant="primary" onClick={save} disabled={submit.busy}>
							<Link2 className="size-4" aria-hidden /> Vincular
						</Button>
					</div>
					<p className="text-xs text-dim">
						{from
							? `O que o banco já tem de ${dateBr(from)} em diante entra na importação (casando com o que você já lançou); o que é anterior fica na linha de base.`
							: "Sem data, nada do que o banco já tem é importado: fica como linha de base e só entra o que aparecer no banco daqui em diante."}
					</p>
					{suggested && picked === null && (
						<p className="text-xs text-dim">Sugestão pelo nome do banco e pelo CPF/CNPJ da conta: confira antes.</p>
					)}
				</>
			) : (
				<Notice tone="info">
					{card
						? "Nenhum cartão livre no Whallet: cadastre o cartão em Cartões para vincular."
						: "Nenhuma conta livre no Whallet: cadastre a conta em Contas para vincular."}
				</Notice>
			)}
			{submit.error && <ErrorBox message={submit.error} />}
		</li>
	);
}

/** O que o banco já tinha ao vincular: não entra, não atualiza, não some. */
const baselineText = (count: number) =>
	`${count} lançamento(s) que o banco já tinha ao vincular ficam de fora da importação`;

// ---------- Pré-visualização e resultado da importação ----------

const TOTALS: [keyof BankSync["totals"], string][] = [
	["create", "Novos"],
	["link", "Casados"],
	["update", "Atualizados"],
	["transfers", "Transferências"],
	["card_payments", "Faturas pagas"],
	["needs_review", "Para revisar"],
	["skipped", "Ignorados"],
	["vanished", "Sumidos"],
];

const TITLE_TONE: Record<Tone, string> = {
	mute: "text-ink",
	accent: "text-accent",
	neg: "text-neg",
	warn: "text-warn",
	cyan: "text-cyan",
};

/** Uma lista da prévia (some quando vazia). `sign` dá a direção; sem ele o valor sai sem sinal. */
function Group<T extends BankEntry>({
	title,
	hint,
	tone = "mute",
	items,
	sign,
	detail,
}: {
	title: string;
	hint: string;
	tone?: Tone;
	items: T[];
	sign?: (item: T) => 1 | -1;
	detail?: (item: T) => ReactNode;
}) {
	if (!items.length) return null;
	return (
		<section aria-label={title} className="border-t border-line">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-white/3 px-4 py-2 lg:px-5">
				<h3 className={cx("text-xs font-semibold", TITLE_TONE[tone])}>{title}</h3>
				<Badge tone={tone}>{items.length}</Badge>
				<span className="text-xs text-dim">{hint}</span>
			</div>
			<ul className="divide-y divide-line">
				{items.map((item, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: o banco repete data, descrição e valor
					<li key={i} className="flex items-start gap-3 px-4 py-2.5 lg:px-5">
						<span className="w-12 shrink-0 pt-0.5 text-xs text-mute">{dayLabel(item.date)}</span>
						<div className="min-w-0 flex-1">
							<p className="break-words text-sm">{item.description}</p>
							{detail && <div className="mt-0.5 break-words text-xs text-mute">{detail(item)}</div>}
						</div>
						<Money value={sign ? sign(item) * item.amount : item.amount} signed={Boolean(sign)} className="text-sm" />
					</li>
				))}
			</ul>
		</section>
	);
}

function SyncAccount({
	account,
	busy,
	onCategorize,
}: {
	account: BankSyncAccount;
	busy: boolean;
	onCategorize: (ids: number[], category: string) => void;
}) {
	const card = account.type === "CREDIT";
	const empty = TOTALS.every(([key]) => !account[key].length);
	return (
		<Card
			pad={false}
			title={`${account.name} → ${account.whallet}`}
			action={
				<span className="text-xs text-mute">
					banco consultado de {dateBr(account.from)} a {account.to ? dateBr(account.to) : "hoje"}
				</span>
			}
		>
			<Group
				title="Novos"
				hint="Entram como lançamentos"
				tone="accent"
				items={account.create}
				sign={(t) => (t.type === "income" ? 1 : -1)}
				detail={(t) =>
					[
						t.category ?? "Sem categoria",
						t.invoice_month && `fatura de ${monthLabel(t.invoice_month)}`,
						t.installment && `parcela ${t.installment}`,
					]
						.filter(Boolean)
						.join(" · ")
				}
			/>
			<Group
				title="Casados"
				hint="Já estavam no Whallet: passam a seguir o banco, sem duplicar"
				tone="cyan"
				items={account.link}
				detail={(t) =>
					`${t.by === "recurring" ? "Recorrência" : "Lançamento manual"}: ${t.matched.description}, ${dayLabel(t.matched.date)}, ${brl(t.matched.amount)}`
				}
			/>
			<Group
				title="Atualizados"
				hint="O banco mudou depois da última importação"
				items={account.update}
				detail={(t) => t.changes.join(" · ")}
			/>
			<Group
				title="Transferências"
				hint="Entre contas suas: não contam como gasto nem receita"
				items={account.transfers}
				detail={(t) => `${t.from} → ${t.to}`}
			/>
			<Group
				title="Pagamentos de fatura"
				hint="Quitam a fatura do cartão, sem virar despesa"
				items={account.card_payments}
				sign={() => -1}
				detail={(t) => `${t.card} · fatura de ${monthLabel(t.invoice_month)}`}
			/>
			<Group
				title="Para revisar"
				hint="O Whallet não decide sozinho"
				tone="warn"
				items={account.needs_review}
				sign={(t) => (t.direction === "in" ? 1 : -1)}
				detail={(t) => (
					<>
						{t.reason}
						{t.ids && t.suggestions && (
							<span className="mt-2 flex flex-wrap gap-2">
								{t.suggestions.map((category) => (
									<Button
										key={category}
										size="sm"
										disabled={busy}
										onClick={() => onCategorize(t.ids as number[], category)}
									>
										{category}
									</Button>
								))}
							</span>
						)}
					</>
				)}
			/>
			<Group title="Ignorados" hint="Não viram lançamento" items={account.skipped} detail={(t) => t.reason} />
			<Group
				title="Sumidos do banco"
				hint="Importados antes e que o banco não mostra mais; nada é apagado"
				tone="neg"
				items={account.vanished}
			/>
			<div className={cx("space-y-1 px-4 py-3 lg:px-5", !empty && "border-t border-line")}>
				<p className="text-xs text-mute">
					{empty ? "Nada novo nesta conta. " : ""}
					{account.unchanged} lançamento(s) já importado(s) e sem mudança.
				</p>
				<p className="text-xs text-mute">Linha de base: {baselineText(account.baseline)}.</p>
				{account.balance && <Check check={account.balance} card={card} />}
			</div>
		</Card>
	);
}

function SyncView({
	sync,
	busy,
	onCategorize,
}: {
	sync: BankSync;
	busy: boolean;
	onCategorize: (ids: number[], category: string) => void;
}) {
	return (
		<div className="space-y-4">
			<Card title={sync.dry_run ? "Pré-visualização: nada foi gravado" : "Importação concluída"}>
				<dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 lg:grid-cols-8">
					{TOTALS.map(([key, label]) => (
						<div key={key} className="min-w-0">
							<dt className="truncate text-[11px] font-medium uppercase tracking-[0.14em] text-mute">{label}</dt>
							<dd
								className={cx(
									"num mt-1 text-xl font-semibold",
									key === "needs_review" && sync.totals[key] > 0 && "text-warn",
									key === "vanished" && sync.totals[key] > 0 && "text-neg",
								)}
							>
								{sync.totals[key]}
							</dd>
						</div>
					))}
				</dl>
				{sync.dry_run && (
					<p className="mt-3 text-xs text-dim">
						Só entra o que apareceu no banco depois do vínculo. Os saldos abaixo já consideram a importação: confira as
						listas e a diferença de cada conta e use Importar para gravar.
					</p>
				)}
			</Card>
			{sync.accounts.map((account) => (
				<SyncAccount key={account.pluggy_account} account={account} busy={busy} onCategorize={onCategorize} />
			))}
		</div>
	);
}

function Connected({ status }: { status: BankStatus }) {
	const store = useStore();
	const submit = useSubmit();
	const [sync, setSync] = useState<BankSync | null>(null);
	const linked = status.links.length > 0;

	const run = (dryRun: boolean) =>
		submit.run(async () => {
			const result = await api<BankSync>("sync_bank", { dry_run: dryRun });
			setSync(result);
			if (!dryRun) store.changed("Importação concluída");
		});
	const categorize = (ids: number[], category: string) =>
		submit.run(async () => {
			for (const id of ids) await api("update_transaction", { id, category });
			setSync(await api<BankSync>("sync_bank", { dry_run: true }));
			store.changed(`Marcado como ${category}`);
		});
	// Vínculo novo ou desfeito muda o que a importação faria: a prévia antiga não vale mais.
	const linksChanged = (message: string) => {
		setSync(null);
		store.changed(message);
	};

	return (
		<div className="space-y-4">
			{status.message && <Notice>{status.message}</Notice>}
			{status.webhook?.pending.length ? (
				<Notice>
					O banco avisou que há lançamentos novos em {status.webhook.pending.length} conta(s). Pré-visualize e importe
					quando quiser.
				</Notice>
			) : null}
			<Card
				pad={false}
				title="Conexões"
				action={
					<Badge tone={status.auto_sync ? "accent" : "mute"}>
						{status.auto_sync ? "Importação automática ligada" : "Importação manual"}
					</Badge>
				}
			>
				{status.items.length ? (
					<ul className="divide-y divide-line">
						{status.items.map((item) => (
							<ItemLine key={item.id} item={item} />
						))}
					</ul>
				) : (
					<p className="px-4 pb-4 text-sm text-mute lg:px-5">Nenhuma conexão informada em PLUGGY_ITEM_IDS.</p>
				)}
				{status.webhook?.last_event_at && (
					<p className="px-4 pb-4 text-xs text-mute lg:px-5">
						Último aviso do banco: {status.webhook.last_event} em {dateTimeBr(status.webhook.last_event_at)}
					</p>
				)}
			</Card>
			{status.accounts.length > 0 && (
				<Card pad={false} title="Contas e cartões do banco">
					<ul className="divide-y divide-line">
						{status.accounts.map((account) => (
							<AccountBlock key={account.pluggy_account} account={account} status={status} onChanged={linksChanged} />
						))}
					</ul>
				</Card>
			)}
			<Card title="Importar lançamentos">
				<div className="flex flex-wrap items-center gap-3">
					<Button
						variant={sync?.dry_run ? "soft" : "primary"}
						onClick={() => run(true)}
						disabled={!linked || submit.busy}
					>
						<Eye className="size-4" aria-hidden /> Pré-visualizar
					</Button>
					{sync?.dry_run && (
						<ConfirmButton
							variant="primary"
							title="Gravar no Whallet?"
							message="Os lançamentos da prévia entram no Whallet. O que ficou em revisão não é gravado."
							confirm="Importar"
							onConfirm={() => run(false)}
							disabled={submit.busy}
						>
							<Download className="size-4" aria-hidden /> Importar
						</ConfirmButton>
					)}
					<p className="min-w-0 flex-1 text-xs text-mute" aria-live="polite">
						{submit.busy
							? "Falando com o banco…"
							: linked
								? "A pré-visualização mostra o que entraria, sem gravar. Importar de novo não duplica."
								: "Vincule ao menos uma conta do banco para importar."}
					</p>
				</div>
				{submit.error && (
					<div className="mt-3">
						<ErrorBox message={submit.error} />
					</div>
				)}
			</Card>
			{sync && <SyncView sync={sync} busy={submit.busy} onCategorize={categorize} />}
		</div>
	);
}

function NotConfigured({ status }: { status: BankStatus }) {
	return (
		<div className="space-y-4">
			<Card>
				<Empty icon={Building2} title="Banco não configurado">
					O Whallet traz os lançamentos do banco pelo Open Finance (Pluggy). Defina as variáveis abaixo no servidor e
					reinicie.
				</Empty>
				<dl className="mx-auto max-w-xl space-y-2 pb-2 text-sm">
					{ENVS.map(([name, text]) => (
						<div key={name} className="flex flex-wrap items-baseline gap-x-3">
							<dt className="num text-accent">{name}</dt>
							<dd className="min-w-0 text-mute">{text}</dd>
						</div>
					))}
				</dl>
			</Card>
			{status.links.length > 0 && (
				<Card title="Vínculos guardados">
					<ul className="space-y-1 text-sm">
						{status.links.map((link) => (
							<li key={link.pluggy_account} className="break-words">
								{link.name} → {link.account ?? link.card}{" "}
								<span className="text-xs text-mute">desde {dateBr(link.sync_from)}</span>
							</li>
						))}
					</ul>
				</Card>
			)}
		</div>
	);
}

export default function BankPage() {
	const status = useApi<BankStatus>("bank_status");
	return (
		<>
			<PageHeader title="Banco" subtitle="Open Finance: contas do banco, vínculos e importação" />
			<Load state={status} rows={4}>
				{(s) => (s.configured ? <Connected status={s} /> : <NotConfigured status={s} />)}
			</Load>
		</>
	);
}
