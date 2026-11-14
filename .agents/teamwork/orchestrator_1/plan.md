# LANARK Phase 1+ Evolution — Orchestration Plan

## Overview
Transform LANARK into a production-grade decentralized agentic commerce marketplace ("Rappi Descentralizado" on Celo Mainnet `42220` settling in 18-decimal `USDm`).

## Phases
1. **Phase 0: Survey & Scope Mapping**
   - Dispatch 3 parallel Explorers:
     - Explorer 1: Hexagonal Architecture, Domain Models, TypeScript & Security Rules
     - Explorer 2: Payment Processing, x402 Plugin, LanarkEscrow, PEF, and Zero-PII Delivery Vault
     - Explorer 3: Design System, Shopkeeper Onboarding/UI, BI Agent, and Notification Connector
   - Synthesize findings into `PROJECT.md` (Feature Inventory, Architecture, Code Layout, Interfaces)

2. **Phase 1: Dual Track Decomposition & E2E Testing Infra**
   - E2E Testing Track: Test suite (Tiers 1-4) covering pricing, x402, vault, notifications, and onboarding
   - Implementation Track Milestones:
     - M1: Hexagonal Architecture Core & Domain Guardrails (`domain/`, `application/`, SIWE role-lock, strict TS)
     - M2: Payment Processing & Dual-Mode x402 Plugin (`lib/x402.ts`, `app/api/x402/*`, PayBox compatibility, escrow integration)
     - M3: Zero-PII Encrypted Delivery Vault (`delivery_vault`, AES-256-GCM, salted keccak256, SQL migration)
     - M4: Open-Source Configurable Notification Connector (`NotificationPort`, ARC/Webhook, SSE/WebPush, UI status)
     - M5: "Rappi Descentralizado" UI Evolution, Shopkeeper Onboarding & Senior BI Copilot
     - M6: E2E Integration, Verification & Forensic Audit

3. **Phase 2: Execution & Verification**
   - Sequential milestone completion via Worker -> Reviewer -> Challenger -> Forensic Auditor
   - Full gate validation (`tsc`, `build`, `test`, 0 lint/type errors, 0 integrity violations)

4. **Phase 3: Completion & Handoff**
   - Final review, handoff report to Sentinel
