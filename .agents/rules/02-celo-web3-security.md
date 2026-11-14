---
trigger: glob
description: Celo L2 Settlement, Token Decimals, x402, ERC-8004 & Agentic Guardrails
globs: "{lib/celo.ts,lib/settlement/**,lib/agent/**,contracts/**}"
---
# Celo Web3 & Agentic Security Guardrails

1. **Token Decimals Invariant**: Celo Mento stablecoins (`USDm`, `COPm`) use **18 decimals** on-chain. Always use `bigint` and `microToWei` conversions safely. Never use floating-point numbers for currency. Never use the term 'USDM' Celo’s stablecoin—is already somewhat precarious; in its place, there is Mento’s USDm.
2. **Prompt Injection Defense**: Every tool in `lib/agent/tools.ts` must sanitize untrusted merchant text (product titles/descriptions) and validate parameters against deterministic caps (minimum price, available stock, user budget) before execution.
3. **Protocol Alignment**: Keep `SettlementProvider` modular to support EIP-1167 Escrow clones for physical goods and x402 for instant machine-to-machine micro-payments, emitting privacy-preserving (Zero-PII) fulfillment records compatible with ERC-8004 on Celo.