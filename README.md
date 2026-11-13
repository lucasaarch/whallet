# Whallet

Back-end financeiro pessoal **MCP-first** para quem trabalha como PJ e também tem vida financeira na PF.
A ideia é usar por uma IA (Claude, Jian, Cursor…) conectada ao servidor MCP; a mesma coisa existe como API REST
para consultar sem IA, e como uma UI web (pasta `web/`) servida pelo próprio back-end.

- Contas PF e PJ, cartões (meus ou de outra pessoa) com fechamento e vencimento, parcelamento.
- Receitas e despesas com categoria, fixo × variável, estabelecimento; transferências PJ → PF (pró-labore, lucros). Receita nas categorias "Reembolso" e "Empréstimos" (devolução) abate as despesas nos relatórios em vez de contar como receita.
- Custos fixos e receitas recorrentes (mensais ou anuais), lançados sozinhos todo mês como pendentes.
- Patrimônio: investimentos, bens, participação, valores a receber e dívidas, com histórico de valor.
- Previsão: tudo o que entra e sai em cada mês, item a item (lançamentos, recorrências ainda não lançadas, faturas
  de cartão e estimativa de variáveis), até 36 meses à frente.
- Relatórios: resumo do mês, evolução por categoria, DRE (PF, PJ, consolidado), projeção de caixa, patrimônio
  líquido e plano de reserva de emergência.
- IA (Grok, xAI): lê comprovantes (imagem ou texto) e revisa a reserva do mês. Não há chat: a IA só entra nesses
  dois pontos.
- Banco (Open Finance, via Pluggy), opcional: traz os lançamentos novos do banco, casando com o que já foi lançado
  à mão.

Node 24 roda o TypeScript direto (sem build). Banco SQLite (`node:sqlite`), um arquivo só.

## Rodar

```bash
npm install
cp .env.example .env   # preencha API_TOKEN, XAI_API_KEY e UI_PASSWORD
npm --prefix web ci && npm --prefix web run build   # só se quiser a UI web (gera web/out)
node --env-file=.env src/index.ts
```

| Variável        | Uso                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| `API_TOKEN`     | Obrigatório (16+ caracteres). `Authorization: Bearer <token>` em `/mcp` e `/api`.                               |
| `XAI_API_KEY`   | Liga a IA (Grok, da xAI). Sem ela, tudo funciona, menos o `read_receipt` e a revisão pela IA do `reserve_plan`. |
| `XAI_MODEL`     | Padrão `grok-4.7`.                                                                                              |
| `DATABASE_PATH` | Padrão `./data/whallet.db` (no Docker, `/data/whallet.db` — monte um volume).                                   |
| `PORT`          | Padrão `8080`.                                                                                                  |
| `WHALLET_TZ`    | Fuso para "hoje". Padrão `America/Sao_Paulo`.                                                                   |
| `UI_USERNAME`   | Usuário da UI web. Padrão `admin`.                                                                              |
| `UI_PASSWORD`   | Senha da UI web. Sem ela o login fica desligado (a API e o MCP seguem pelo token).                              |
| `WEB_DIR`       | Pasta do export estático da UI. Padrão `./web/out`; se não existir, sobe só a API.                              |

As variáveis `PLUGGY_*` estão em [Banco](#banco-open-finance-via-pluggy).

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

## UI web

Next.js (App Router) com `output: "export"` em `web/`: o build gera `web/out`, HTML/JS estático que o back-end serve
na raiz do mesmo domínio (`/`), ao lado de `/api`, `/mcp` e `/health`. Só tema escuro, pensada para o celular e
boa no desktop.

- **Login**: um usuário fixo (`UI_USERNAME` / `UI_PASSWORD`). `POST /auth/login` devolve o cookie `whallet_session`
  (HttpOnly, SameSite=Strict, Secure em HTTPS, assinado com HMAC, 30 dias); `POST /auth/logout` apaga; `GET /auth/me`
  diz se há sessão. Com o cookie, `/api` aceita as chamadas da UI sem o token; o `/mcp` continua só com o token.
  Trocar `API_TOKEN`, usuário ou senha derruba as sessões. O login aceita 10 tentativas erradas a cada 15 minutos
  por IP.
- **Telas**: Início, Lançamentos, Previsão (o mês item a item), Cartões e faturas, Contas, Recorrências, Planejamento (reserva, sobra PF + PJ,
  metas), Banco (conexões, vínculos, pré-visualização e importação), Relatórios (resumo, DRE, tendências,
  projeção, patrimônio) e Configurações. O formulário de novo
  lançamento tem "Ler comprovante": a IA preenche os campos e você confere antes de salvar.
- **Instalável (PWA)**: `web/public/manifest.webmanifest` e o service worker `web/public/sw.js` (registrado só no
  build, não no `next dev`). O cache guarda apenas a casca: arquivos de `/_next/static` e o HTML das telas já
  abertas; `/api`, `/auth`, `/mcp`, `/webhooks` e `/health` vão sempre à rede. Sem conexão, a tela já visitada abre
  com um aviso e as outras caem em `offline.html`. Mudou o `sw.js`? Troque o sufixo `-v1` dos caches.
- **Logo e ícones**: `web/public/logo.svg` (neon) e `icon.svg` (favicon). Os PNGs do PWA saem deles com
  `node scripts/icons.mjs` em `web/` (precisa de `@resvg/resvg-js`, que não é dependência: veja o cabeçalho do
  script) e ficam commitados.

Desenvolver a UI com recarga automática (a API precisa estar no ar, com `UI_PASSWORD` definida):

```bash
node --env-file=.env src/index.ts            # API em http://localhost:8080
npm --prefix web ci
npm --prefix web run dev                     # UI em http://localhost:3000
WHALLET_API=http://localhost:9090 npm --prefix web run dev   # se a API estiver em outro endereço
```

No `next dev`, `/api` e `/auth` vão por proxy para `WHALLET_API` (padrão `http://localhost:8080`); em produção não
há proxy, é tudo o mesmo servidor. A imagem Docker já faz o build da UI (estágio `web`) e copia `web/out`.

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
|              | `month_leftover`, `upcoming_bills`, `month_forecast`                                                     |
| Metas        | `list_goals`, `upsert_goal`, `delete_goal`                                                               |
| IA           | `read_receipt`                                                                                           |
| Banco        | `bank_status`, `link_bank_account`, `sync_bank`                                                          |
| Config       | `get_settings`, `update_settings`                                                                        |

## Banco (Open Finance, via Pluggy)

Opcional. O Whallet lê contas, cartões e lançamentos do banco pela API do [Pluggy](https://docs.pluggy.ai) e os
traz para o livro. Só leitura: nada é enviado ao banco. A conexão com o banco (o "item") é criada no Pluggy; aqui
entram as credenciais e os ids dos items. Sem as variáveis, a integração fica desligada e o resto funciona igual.

| Variável                | Uso                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `PLUGGY_CLIENT_ID`      | Credencial da aplicação no Pluggy. Liga a integração junto com `PLUGGY_CLIENT_SECRET`.  |
| `PLUGGY_CLIENT_SECRET`  | Segredo da aplicação. Nunca aparece em log nem em mensagem de erro.                     |
| `PLUGGY_ITEM_IDS`       | Ids dos items (conexões com o banco), separados por vírgula.                            |
| `PLUGGY_AUTO_SYNC`      | Só `true` liga a importação automática (na subida, a cada 6 h e a cada aviso do banco). |
| `PLUGGY_WEBHOOK_SECRET` | Liga `POST /webhooks/pluggy`; o Pluggy manda no cabeçalho `x-whallet-webhook`.          |
| `PLUGGY_BASE_URL`       | Padrão `https://api.pluggy.ai`. Os testes apontam para um Pluggy de mentira.            |

Passo a passo (pela IA, pela API ou pela tela **Banco**):

1. `bank_status`: as conexões e o estado de cada uma, as contas e cartões que o banco expõe, a sugestão de vínculo
   (pelo CPF/CNPJ e pelo nome do banco) e o saldo do banco × o do Whallet.
2. `link_bank_account`: liga uma conta do banco a uma conta do Whallet (ou um cartão a um cartão). Nessa hora o
   Whallet tira a **linha de base**: guarda os ids de tudo que o banco já tem (últimos 365 dias) como conhecidos, sem
   criar lançamento nenhum. O livro já está conciliado à mão; o histórico não é importado.
3. `sync_bank`: traz o que apareceu no banco **depois** do vínculo. O padrão é `dry_run=true`, que faz tudo e desfaz
   (a prévia é exatamente o que a importação gravaria); `dry_run=false` grava. Rodar de novo não duplica.
4. Webhook (opcional): cadastre no Pluggy `POST https://api.pluggy.ai/webhooks` com `url`
   `https://<seu-domínio>/webhooks/pluggy`, `event: "all"` e `headers: {"x-whallet-webhook": "<PLUGGY_WEBHOOK_SECRET>"}`.
   O aviso é só um sinal: nada do corpo vira lançamento. De item fora de `PLUGGY_ITEM_IDS` é ignorado; em
   `transactions/*`, com `PLUGGY_AUTO_SYNC=true` a conta é importada em segundo plano (uma importação por vez); sem
   ele, a conta fica marcada com novidades (`bank_status`, tela Banco) até a próxima importação.

Regras da importação:

- **Linha de base**: quem decide se um lançamento entra é o id, não a data. Id da linha de base nunca entra, nunca é
  atualizado e nunca aparece como sumido; id novo entra mesmo com data antiga (compra que o cartão só mostra dias
  depois). A sincronização consulta os últimos 90 dias. `sync_from` é opcional (padrão: o dia do vínculo): informado,
  a linha de base fica só com o que é anterior a ele, e o que o banco já tem dali em diante entra. Agendado/pendente
  em conta fica fora da base e entra quando for efetivado. Desvincular apaga a base; vincular de novo tira outra (o
  que surgiu no intervalo não entra). A prévia mostra, por conta, quantos ficaram na linha de base e a diferença de
  saldo banco × Whallet.
- **Casamento** (antes de criar qualquer coisa): lançamento manual de mesmo valor a até 3 dias (no cartão, na mesma
  fatura) passa a seguir o banco; recorrência do mês com valor até 15% diferente e data a até 5 dias recebe o valor
  e a data do banco. Com **dois candidatos**, não casa nem cria: vai para `needs_review`.
- **Conta**: o sentido vem do tipo (débito/crédito). **Cartão**: uma linha por parcela, como o banco manda, na fatura
  que o banco informa (ou pela regra do cartão); estorno entra como `Reembolso`; o pagamento da fatura entra pelo
  lado da conta que pagou, com `pay_card_invoice`.
- **Transferência entre contas vinculadas** (mesmo valor, até 1 dia de diferença) vira transferência do livro, sem
  contar como gasto ou receita. PJ → PF fica em `needs_review` até receber a categoria (`Pró-labore` ou
  `Distribuição de lucros`).
- **`needs_review`** (o dono decide): dois candidatos no casamento, aplicação e resgate de investimento e pagamento
  de fatura sem cartão certo não são gravados e voltam a cada sincronização até serem resolvidos; a retirada PJ → PF
  é gravada como transferência e fica na lista até receber a categoria.
- **Depois de importado**: o Whallet só muda o que o banco mudou (valor, data, fatura, confirmação de pendente); o
  que o dono editou (descrição, categoria) fica. O que some do banco é listado em `vanished` e nada é apagado.
- **Categoria** pela categoria do Pluggy e pela descrição; sem pista, `Outras despesas` / `Outras receitas`.

## Como as contas funcionam

- **Valores** em reais na entrada e na saída; guardados em centavos.
- **Cartão**: compra antes do dia do fechamento cai na fatura que vence no próximo vencimento; no dia do fechamento
  ou depois, na seguinte. O "mês da fatura" é o mês do vencimento. Parcelado vira N lançamentos, um por fatura.
  Pagar a fatura (`pay_card_invoice`) tira o dinheiro da conta sem contar despesa de novo. Se as compras não foram
  lançadas, lance o pagamento como despesa na conta com a categoria `Fatura de cartão (sem detalhe)`.
- **Limite do cartão** = `credit_limit` + o que foi aplicado no investimento em `collateral_account` (ex.: CDB Mais Limite): aportes − resgates, sem o rendimento e nunca mais que o saldo.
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
  − faturas em aberto − o dia a dia: `living_budget` (orçamento mensal que você define em Configurações) ou, sem
  ele, a média dos gastos variáveis avulsos dos últimos 3 meses (a média de receitas avulsas também entra). No mês
  atual, os dias que faltam gastam no ritmo do dia a dia, mesmo se o mês já passou dele. `lowest_balance` é o
  saldo no pior dia do mês (contas que vencem antes de o dinheiro entrar).
- **Reserva**: meta por `reserve_target_mode`: `expenses` (média de gastos dos últimos 3 meses × `reserve_months`,
  padrão), `income` (média de renda × `reserve_months`) ou `fixed` (`reserve_target_amount`). Sem histórico, usa as
  recorrências; com menos de 3 meses, o plano e a projeção avisam. Reserva atual = contas e bens marcados
  `is_reserve`, menos o `reserve_excluded` de cada conta (parte que é outro investimento). O disponível para
  guardar (`available_to_save`) é a folga do caixa das metas (abaixo), não o resultado do mês; aporte =
  `min(disponível, falta, max(falta ÷ reserve_horizon_months, disponível × reserve_min_rate))`. Com a meta
  atingida, o disponível vai `invest_share` para investimentos e o resto fica livre (`distribution`). Com IA, o
  Grok revisa e explica.
- **Sobra PF + PJ** (`month_leftover`): resultado da PJ no mês − pró-labore/lucros já pagos, limitado ao caixa
  previsto da PJ, é o lucro distribuível; ao lado, a sobra da PF. Pró-labore não é calculado.
- **Metas**: progresso pela reserva, pelo saldo de uma conta ou manual. Prazo `fixed` (data ou meses): quanto
  guardar por mês. `auto`: a folga do caixa (quanto dá para guardar por mês sem o caixa PF + PJ descer da margem
  em nenhum dia dos próximos 12 meses, depois de contas, recorrências, faturas e do dia a dia), menos o que as
  metas fixas pedem, vai para as metas automáticas uma por vez, por `priority` (empate: reserva primeiro), e dá o
  prazo estimado. `none`: só progresso e quanto falta. `list_goals` mostra a folga em `saving_capacity`.
- **Colchão** (`saving_capacity.cushion`), calculado: margem de 20% do dia a dia (um mês mais caro) + a maior
  descida do saldo dentro de um mês (contas antes da receita). Fica na conta e nunca entra no quanto guardar.
- **Lembretes** (`upcoming_bills`): pendentes a pagar/receber (com atrasados), recorrências não lançadas, faturas
  a vencer e alertas de limite.

## Desenvolvimento

```bash
npm test          # node:test
npm run typecheck # tsc
npm run lint      # biome (inclui web/)
npm --prefix web run typecheck
npm --prefix web run build
```
