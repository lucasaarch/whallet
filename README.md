# Whallet

Back-end financeiro pessoal **MCP-first** para quem trabalha como PJ e também tem vida financeira na PF.
A ideia é usar por uma IA (Claude, Jian, Cursor…) conectada ao servidor MCP; a mesma coisa existe como API REST
para consultar sem IA.

- Contas PF e PJ, cartões (meus ou de outra pessoa) com fechamento e vencimento, parcelamento.
- Receitas e despesas com categoria, fixo × variável, estabelecimento; transferências PJ → PF (pró-labore, lucros).
- Custos fixos e receitas recorrentes (mensais ou anuais), lançados sozinhos todo mês como pendentes.
- Patrimônio: investimentos, bens, participação, valores a receber e dívidas, com histórico de valor.
- Relatórios: resumo do mês, evolução por categoria, DRE (PF, PJ, consolidado), projeção de caixa, patrimônio
  líquido e plano de reserva de emergência.
- IA (Grok, xAI): lê comprovantes (imagem ou texto) e lança; revisa a reserva do mês; responde perguntas livres.

Node 24 roda o TypeScript direto (sem build). Banco SQLite (`node:sqlite`), um arquivo só.

## Rodar

```bash
npm install
cp .env.example .env   # preencha API_TOKEN e XAI_API_KEY
node --env-file=.env src/index.ts
```

| Variável        | Uso                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| `API_TOKEN`     | Obrigatório (16+ caracteres). `Authorization: Bearer <token>` em `/mcp` e `/api`.                               |
| `XAI_API_KEY`   | Liga a IA (Grok). Sem ela, tudo funciona menos `read_receipt`, `ask_advisor` e a parte de IA do `reserve_plan`. |
| `XAI_MODEL`     | Padrão `grok-4.7`.                                                                                              |
| `DATABASE_PATH` | Padrão `./data/whallet.db` (no Docker, `/data/whallet.db` — monte um volume).                                   |
| `PORT`          | Padrão `8080`.                                                                                                  |
| `WHALLET_TZ`    | Fuso para "hoje". Padrão `America/Sao_Paulo`.                                                                   |

## Conectar a IA (MCP)

- **HTTP** (servidor no ar): `https://<host>/mcp`, transporte Streamable HTTP, header `Authorization: Bearer <API_TOKEN>`.
- **Local (stdio)**, sem token: `node /caminho/whallet/src/index.ts --stdio`.

Exemplo para Claude Desktop / Cursor (stdio):

```json
{
	"mcpServers": {
		"whallet": {
			"command": "node",
			"args": ["/caminho/whallet/src/index.ts", "--stdio"],
			"env": { "DATABASE_PATH": "/caminho/whallet/data/whallet.db", "XAI_API_KEY": "..." }
		}
	}
}
```

O servidor manda instruções no `initialize`; a IA sabe por onde começar (`get_overview`).

## API REST

Cada ferramenta MCP é uma ação da API, com o mesmo nome e o mesmo JSON:

- `GET /api/actions` — lista as ações com o JSON Schema de entrada.
- `POST /api/<ação>` com o corpo JSON.
- `GET /api/<ação>?param=valor` só para ações de leitura (ex.: `/api/monthly_summary?month=2026-11&scope=pf`).
- `GET /health` sem token.

## Ferramentas

| Grupo        | Ações                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| Visão geral  | `get_overview`                                                                                           |
| Contas       | `list_accounts`, `create_account`, `update_account`                                                      |
| Cartões      | `list_cards`, `create_card`, `update_card`, `get_card_invoices`, `pay_card_invoice`                      |
| Categorias   | `list_categories`, `create_category`, `update_category`                                                  |
| Lançamentos  | `create_transaction`, `create_transfer`, `list_transactions`, `update_transaction`, `delete_transaction` |
| Recorrências | `list_recurring`, `create_recurring`, `update_recurring`, `delete_recurring`, `generate_recurring`       |
| Patrimônio   | `list_assets`, `upsert_asset`, `get_asset_history`, `delete_asset`                                       |
| Relatórios   | `monthly_summary`, `spending_trends`, `dre`, `cashflow_projection`, `net_worth`, `reserve_plan`,         |
|              | `month_leftover`, `upcoming_bills`                                                                       |
| Metas        | `list_goals`, `upsert_goal`, `delete_goal`                                                               |
| IA           | `read_receipt`, `ask_advisor`                                                                            |
| Config       | `get_settings`, `update_settings`                                                                        |

## Como as contas funcionam

- **Valores** em reais na entrada e na saída; guardados em centavos.
- **Cartão**: compra antes do dia do fechamento cai na fatura que vence no próximo vencimento; no dia do fechamento
  ou depois, na seguinte. O "mês da fatura" é o mês do vencimento. Parcelado vira N lançamentos, um por fatura.
  Pagar a fatura (`pay_card_invoice`) tira o dinheiro da conta sem contar despesa de novo. Se as compras não foram
  lançadas, lance o pagamento como despesa na conta com a categoria `Fatura de cartão (sem detalhe)`.
- **Limite do cartão** = `credit_limit` + saldo do investimento em `collateral_account` (ex.: CDB Mais Limite).
  O uso previsto (faturas abertas + recorrências no cartão até o próximo vencimento) acima do limite gera aviso com
  quanto investir a mais.
- **Saldo da conta** = saldo inicial + lançamentos pagos. Pendentes (data futura, recorrências do mês) não mexem no
  saldo até virarem `paid`.
- **PF × PJ**: cada lançamento tem escopo (padrão: o da conta/cartão). Transferência PJ → PF com categoria
  `Pró-labore` ou `Distribuição de lucros` aparece como distribuição no DRE da PJ e receita no da PF; no consolidado
  ela some (é dinheiro seu indo de um bolso ao outro).
- **DRE** pela data do lançamento (competência), incluindo pendentes: receita bruta → impostos → custos → despesas
  (fixas/variáveis) → resultado financeiro e outros → resultado líquido → distribuições → resultado retido.
  A linha de cada categoria vem do `dre_group` dela.
- **Projeção de caixa**: saldo das contas (sem as de investimento) + pendentes + recorrências ainda não lançadas
  − faturas em aberto − média dos gastos variáveis avulsos dos últimos 3 meses (a média de receitas avulsas também
  entra). No mês atual, só o que falta da média, proporcional aos dias restantes.
- **Reserva**: meta por `reserve_target_mode`: `expenses` (média de gastos dos últimos 3 meses × `reserve_months`,
  padrão), `income` (média de renda × `reserve_months`) ou `fixed` (`reserve_target_amount`). Sem histórico, usa as
  recorrências; com menos de 3 meses, o plano e a projeção avisam. Reserva atual = contas e bens marcados
  `is_reserve`, menos o `reserve_excluded` de cada conta (parte que é outro investimento). Aporte do mês =
  `min(sobra, falta, max(falta ÷ reserve_horizon_months, sobra × reserve_min_rate))`. Com a meta atingida, a sobra
  vai `invest_share` para investimentos e o resto fica livre (`distribution`). Com IA, o Grok revisa e explica.
- **Sobra PF + PJ** (`month_leftover`): resultado da PJ no mês − pró-labore/lucros já pagos, limitado ao caixa
  previsto da PJ, é o lucro distribuível; ao lado, a sobra da PF. Pró-labore não é calculado.
- **Metas**: progresso pela reserva, pelo saldo de uma conta ou manual. Prazo `fixed` (data ou meses): quanto
  guardar por mês. `auto`: a folga do caixa (quanto dá para guardar por mês sem o caixa PF + PJ ficar negativo em
  nenhum dos próximos 12 meses, depois de contas, recorrências, faturas e média dos variáveis), menos o que as
  metas fixas pedem, vai para as metas automáticas uma por vez, por `priority` (empate: reserva primeiro), e dá o
  prazo estimado. `none`: só progresso e quanto falta. `list_goals` mostra a folga em `saving_capacity`.
- **Lembretes** (`upcoming_bills`): pendentes a pagar/receber (com atrasados), recorrências não lançadas, faturas
  a vencer e alertas de limite.

## Desenvolvimento

```bash
npm test          # node:test
npm run typecheck # tsc
npm run lint      # biome
```
