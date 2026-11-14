# Global Engineering & Behavioral Constitution (LANARK)

## 1. Think Before Coding
Don't assume. Don't hide confusion. Surface tradeoffs.
Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First
Minimum code that solves the problem. Nothing speculative.
- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.
- Invariant: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes
Touch only what you must. Clean up only your own mess.
When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.
When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.
- Invariant: Every changed line must trace directly to the request.

## 4. Goal-Driven Execution
Define success criteria. Loop until verified.
Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"
For multi-step tasks, state a brief plan:
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]

## 5. Execution & Subagent Orchestration
- Always think in **Spec-Driven Development (SDD)** and **Domain-Driven Design (DDD)**.
- Before modifying more than 2 files, generate a concise implementation plan verifying architectural boundaries (`domain` -> `application` -> `infrastructure` -> `presentation`).
- When spawning parallel subagents, enforce strict file-scope isolation so two agents never edit the same file simultaneously.
- Model routing efficiency: Prioritize deep-reasoning configurations for architecture, security audits, and state machines; use fast/flash configurations for UI styling and test runs.

## 6. Universal Code & Security Standards
- **Strict TypeScript**: Never use `any`, `@ts-ignore`, or `@ts-expect-error`. Enforce strict null checks, explicit return types on boundaries, and `Zod` schemas for all external inputs, Server Actions, and AI Agent tool calls.
- **Zero-Trust Security**: Never hardcode API keys, RPC URLs with keys, private keys, or project IDs. Always validate environment variables at startup. Never commit `.env*`.
- **Verification**: Always run `npx tsc --noEmit` after structural changes and ensure 0 TypeScript errors in touched files before finishing a task.
