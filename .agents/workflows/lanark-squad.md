---
description: Despliega un equipo de subagentes en paralelo para auditar y evolucionar LANARK en DDD, Seguridad Web3, PEF y UI.
---

Execute a parallel multi-agent sprint on the current workspace with strict file-lock separation:

1. **Subagent 1 (Architecture & PEF State Machine)**: Audit `app/actions/offers.ts`, `app/actions/orders.ts`, and `sql/` migrations. Ensure idempotent transitions, RLS role-locking, and clean separation between off-chain state and `lib/settlement/`.
2. **Subagent 2 (Web3 & Agentic Security)**: Inspect `lib/celo.ts`, `lib/settlement/`, and `lib/agent/tools.ts`. Verify 18-decimal `bigint` arithmetic (`microToWei`), deterministic spend guardrails, and protection against indirect prompt injection.
3. **Subagent 3 (Frontend & TypeScript Health)**: Run `npx tsc --noEmit`, inspect `components/` and `app/`, fix any broken types, and ensure UI messages honestly reflect `awaiting_settlement` vs on-chain `settled`.

Synthesize findings into a single actionable report before applying destructive changes.