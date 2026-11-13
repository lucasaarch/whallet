# Whallet — notas para agentes

Back-end financeiro pessoal MCP-first (PF + PJ). Node 24 roda TypeScript direto (type stripping): só sintaxe
apagável (sem enum, namespace ou parameter properties) e imports com extensão `.ts`.

- `src/db.ts` — SQLite (`node:sqlite`), migrações em ordem por `PRAGMA user_version`; nunca edite uma migração
  publicada, acrescente outra.
- `src/ledger.ts` — regras de lançamento: contas, cartões/faturas, parcelas, transferências, recorrências.
- `src/reports.ts` — resumo, DRE, projeção, patrimônio, reserva.
- `src/actions.ts` — **uma lista de ações** que vira as ferramentas MCP e a API REST (`src/server.ts`). Ação nova
  entra só aqui.
- `src/ai.ts` — cliente do Grok (xAI, chat completions com JSON schema).
- `src/pluggy.ts` — cliente do Pluggy (Open Finance, só leitura): autentica, renova a chave e pagina. Desligado
  sem `PLUGGY_CLIENT_ID`/`PLUGGY_CLIENT_SECRET`. Nunca ponha o segredo nem a chave em log ou mensagem de erro.
- `src/bank.ts` — vínculos (`bank_links`), linha de base (`bank_seen`: ids que o banco já tinha ao vincular e que
  nunca entram) e a sincronização: primeiro a rede, depois uma transação só (o `dry_run` faz tudo e dá ROLLBACK).
  Lançamento do banco tem `source = 'bank'` e `external_id`; `external_seen` guarda o que o banco disse da última
  vez. O webhook (`POST /webhooks/pluggy`, `recordWebhook`) é só sinal: marca novidades ou põe na fila serial
  (`queueSync`). Testes em `test/pluggy.test.ts` com o Pluggy de mentira de `test/fake-pluggy.ts` (nunca a API real).
- `src/session.ts` — login fixo da UI (`UI_USERNAME`/`UI_PASSWORD`): cookie assinado, sem estado no servidor.
- `web/` — UI (Next.js 16, App Router, `output: "export"`, Tailwind 4, só tema escuro). Projeto npm à parte; o
  build gera `web/out`, que o `src/server.ts` serve na raiz. Sem código de servidor no Next: tudo é componente de
  cliente que chama `/api/<ação>` por `web/src/lib/api.ts` (cookie de sessão). Telas em `web/src/app/(app)/`,
  peças comuns em `web/src/components/`, formatos pt-BR em `web/src/lib/format.ts`, tipos das respostas em
  `web/src/lib/types.ts`. Ação nova no back-end não precisa de nada no front além da tela que a usa.

Regras: dinheiro em centavos no banco, reais na entrada/saída (`toCents`/`toReais`). Erro para o usuário é
`UserError` (mensagem em pt-BR). Textos e descrições em pt-BR; identificadores em inglês.

Antes de subir: `npm run lint && npm run typecheck && npm test` e, se mexeu em `web/`,
`npm --prefix web run typecheck && npm --prefix web run build`. Testes usam `WHALLET_TODAY` para fixar a data.
O Biome da raiz cobre `web/` também. Nunca commite `web/out`, `web/.next` nem `node_modules`.
