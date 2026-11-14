---
trigger: glob
description: LANARK Core Domain, PEF State Machine & Supabase RLS Rules
globs: "**/*.{ts,tsx,sql}"
---
# LANARK Operational Truth & PEF Rules

1. **System Architecture**: Agents execute intents, Supabase stores operational truth, Celo settles value.
2. **PEF State Machine**: Strictly enforce transitions: `pending` -> `accepted` -> `awaiting_settlement` -> `funded` -> `shipped` -> `delivered` -> `settled` | `disputed`.
3. **No Fake Settlement**: Client-side actions or Server Actions (`app/actions/*`) can NEVER transition an order directly to `funded` or `settled` without verified on-chain state from `lib/settlement/`.
4. **Role-Locked Identity**: Enforce strict separation between `Client`, `Shopkeeper`, `SystemWorker`, and `Admin` in both Server Actions and Supabase RLS policies. Self-trading (offering on own listing) is strictly forbidden.