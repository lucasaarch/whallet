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

Regras: dinheiro em centavos no banco, reais na entrada/saída (`toCents`/`toReais`). Erro para o usuário é
`UserError` (mensagem em pt-BR). Textos e descrições em pt-BR; identificadores em inglês.

Antes de subir: `npm run lint && npm run typecheck && npm test`. Testes usam `WHALLET_TODAY` para fixar a data.
