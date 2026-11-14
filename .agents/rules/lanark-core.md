# LANARK — Core Rules (always on)

LANARK is a role-aware, agentic marketplace for LATAM weekly markets: the agent interprets intent, executes the workflow, and settles value on Celo with privacy-preserving data handling.
These rules apply to EVERY task in this workspace. If a task prompt or spec line conflicts with a rule here, the rule wins and you report the conflict in `docs/PROGRESS.md`.

## 1. Stack (do not substitute)
- Next.js App Router · Vercel AI SDK (`ai`, `useChat`) · Supabase (schema, RLS, persistence) · Reown (auth, SIWE) · Celo mainnet (chain id 42220) · Foundry (contracts + tests) · Sentry · Vercel.
- Use the chain client already used in `lib/celo.ts`. Do not add a second one.
- Any new dependency needs a one-line justification in `docs/PROGRESS.md`. Privy, Dynamic, Thirdweb or similar are NOT in the stack unless a spec task explicitly approves them.

## 2. Privacy (non-negotiable)
- No raw PII in DB columns, logs, Sentry events, agent traces, analytics, error messages or test fixtures. PII = street address, phone, name, email, delivery notes.
- Persist `keccak256(userSalt ‖ normalized(value))`. NEVER a bare keccak256 of a low-entropy value (address, phone): it is reversible by dictionary.
- Raw delivery data lives only in the encrypted delivery vault (spec P1) and is read only through a server action that checks caller role and order ownership.
- Fixtures load from `.env.local` (gitignored): `LANARK_TEST_PHONE`, `LANARK_TEST_ADDRESS`. Never paste real values into code, specs, docs or commits.
- UI masks by default: phone `+57 *** ** 40`, address shown only as "Dirección guardada ✓" unless the task says otherwise.

## 3. Identity and roles
- Wallet = role anchor. Role is set at first login and is immutable (no migration flow exists).
- Derive the caller from the verified SIWE session on the server. NEVER trust `buyerAddress`, `shopkeeperAddress`, `role` or `storeId` coming from the client.
- Shopkeeper tools act only on the shopkeeper's own store. Client tools expose only client-safe reads/actions.

## 4. Truth sources and chain integrity
- Order of truth: on-chain state > Supabase > external APIs > derived UI state.
- No mock data, fake rows, hardcoded balances, or optimistic "paid"/"settled" states. If data is missing, render an explicit empty or error state.
- A status moves to `funded` only after a verified successful receipt that matches order, buyer, contract and amount. `settled` is written only by the code path that reads on-chain release/payout state.
- Token amounts are `bigint` in wei. No floating-point math on token amounts. Use `microToWei` from `lib/celo.ts`.
- Token and contract addresses come from the single constants module (`lib/celo.ts`). Do not paste address literals elsewhere.
- Production = Celo mainnet. Dev/validation = testnet. NEVER send transactions, deploy, or call owner-only contract functions from scripts or agent runs.

## 5. Secrets
- Never read, print, copy or commit `.env*` files, private keys, mnemonics or service-role keys. Never place secrets in `NEXT_PUBLIC_*`.
- If you encounter a secret in the repo or in chat: stop, report its location (not its value), do not use it.
- Use only env var names listed in `.env.example`. A new variable is added to `.env.example` with a one-line description, never invented silently.

## 6. Compatibility and visual identity
- Never remove or rename existing exports. New fields on existing types are optional (`?:`).
- Migrations are additive and idempotent (`IF NOT EXISTS`). No DROP, RENAME or type changes on existing columns.
- Do NOT modify `lib/format.ts` in this program. Existing `0.00 USDm` / `COPM 0` rendering stays as is.
- Keep the existing dark identity (near-black surfaces, subtle borders, serif display headings, uppercase monospace micro-labels). Reuse existing components; no duplicate card implementations. Page files stay thin; logic goes to server actions, hooks or `lib/`.
- Every new surface has loading, empty, error and confirmation states, plus one line saying what happens next. Avoid wallet jargon.
- Language: user-facing copy es-CO. Code identifiers, comments and commit messages in English.

## 7. Anti-hallucination protocol (mandatory)
1. Before editing a file, open it. Before importing a symbol, grep its export. Before using a table, column, route or env var, confirm it exists (migrations, `.env.example`, code).
2. Never invent ABIs, function names, event names, column names or package APIs. ABIs come from Foundry artifacts or `contracts/`. If absent → BLOCKED.
3. Spec values tagged `[VERIFY]` must be checked with a tool (cast, grep, browser) and recorded in `docs/CHAIN_FACTS.md` or `docs/REPO_FACTS.md` before use.
4. Forbidden: `any`, `@ts-ignore`, `@ts-expect-error`, `as unknown as`, empty `catch`, TODO stubs that return fake success. A not-yet-built path returns a typed `{ ok: false, error: "not_implemented" }` and the UI shows it honestly.
5. Smallest diff: touch only the files in the task's `Touch` list. Anything else → note it in `docs/PROGRESS.md` and ask.
6. When stuck, write `BLOCKED: <what> — <what you checked> — <what you need>` and stop that task. Do not guess.

## 8. Tool-failure policy
Surface failures verbatim (without PII) in the agent reply and in logs. Retry at most once. Never mask a failed tool call as success.

## 9. Definition of Done (per task)
- The task's `Accept` checks pass, with raw command output pasted into `docs/PROGRESS.md` (not summaries).
- `npx tsc --noEmit` error count ≤ recorded baseline (0 after P0). `npm run lint` clean. `npm run build` at phase end. `forge test` if contracts were touched.
- One commit per task on branch `phase-<N>-<slug>`.
- Completion is claimed only with evidence. "Should work" is not evidence.
