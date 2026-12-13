import {
  createPublicClient,
  fallback,
  http,
  verifyMessage,
  type Chain,
  type Hex,
} from "viem"
import { celo, celoAlfajores, mainnet } from "viem/chains"
import {
  CELO_CHAIN_ID,
  CELO_SEPOLIA_CHAIN_ID,
  celoSepolia,
  settlementChainId,
} from "@/lib/celo"

const ERC6492_MAGIC_SUFFIX =
  "6492649264926492649264926492649264926492649264926492649264926492"

const SUPPORTED_CHAINS: Record<number, Chain> = {
  [CELO_CHAIN_ID]: celo,
  [CELO_SEPOLIA_CHAIN_ID]: celoSepolia,
  [celoAlfajores.id]: celoAlfajores,
  [mainnet.id]: mainnet,
}

const PUBLIC_RPCS: Record<number, readonly string[]> = {
  [CELO_CHAIN_ID]: [
    "https://forno.celo.org",
    "https://celo.drpc.org",
    "https://1rpc.io/celo",
  ],
  [CELO_SEPOLIA_CHAIN_ID]: ["https://forno.celo-sepolia.celo-testnet.org"],
  [celoAlfajores.id]: ["https://alfajores-forno.celo-testnet.org"],
  [mainnet.id]: ["https://ethereum-rpc.publicnode.com"],
}

function getReownProjectId(): string {
  return (
    process.env.NEXT_PUBLIC_REOWN_PROJECT_ID ??
    process.env.NEXT_PUBLIC_WC_PROJECT_ID ??
    process.env.NEXT_PUBLIC_PROJECT_ID ??
    ""
  ).trim()
}

function buildRpcUrls(chainId: number): string[] {
  const urls: string[] = []
  const activeChainId = settlementChainId()

  // 1. Prefer Reown's own RPC for AppKit Smart Account (ERC-6492/ERC-1271)
  //    verification when projectId is configured, matching the RPC used by
  //    Reown's Auth iframe.
  const projectId = getReownProjectId()
  if (projectId && projectId !== "missing-project-id") {
    urls.push(
      `https://rpc.walletconnect.org/v1/?chainId=eip155:${chainId}&projectId=${encodeURIComponent(projectId)}`,
    )
  }

  // 2. Configured server RPC for the active settlement chain.
  const configuredRpc = process.env.CELO_RPC_URL?.trim()
  if (configuredRpc && chainId === activeChainId) {
    urls.push(configuredRpc)
  }

  // 3. Reliable public fallback RPCs for the chain.
  for (const rpc of PUBLIC_RPCS[chainId] ?? []) {
    urls.push(rpc)
  }

  return Array.from(new Set(urls))
}

function buildCandidateChainIds(clientChainId?: number): number[] {
  const ordered: number[] = []
  const pushIfSupported = (id: number | undefined) => {
    if (
      typeof id === "number" &&
      id in SUPPORTED_CHAINS &&
      !ordered.includes(id)
    ) {
      ordered.push(id)
    }
  }

  // Try the exact chain the client wallet reported first, then the server's
  // active settlement chain, then Celo Mainnet / Sepolia / Ethereum Mainnet
  // (Reown's Auth iframe defaults to eip155:1 before network sync).
  pushIfSupported(clientChainId)
  pushIfSupported(settlementChainId())
  pushIfSupported(CELO_CHAIN_ID)
  pushIfSupported(CELO_SEPOLIA_CHAIN_ID)
  pushIfSupported(mainnet.id)
  pushIfSupported(celoAlfajores.id)

  return ordered
}

export interface VerifyWalletSignatureInput {
  address: `0x${string}`
  message: string
  signature: Hex
  chainId?: number
  kind?: "guest" | "sca" | "eoa"
}

export interface VerifyWalletSignatureResult {
  valid: boolean
  method?: "eoa" | "onchain"
  verifiedChainId?: number
  rpcError: boolean
  isErc6492: boolean
  sigBytes: number
  diagnostics: string[]
}

/**
 * Verifies a wallet sign-in signature for both EOAs (local ECDSA) and
 * Smart Contract Accounts (ERC-1271 / ERC-6492 / ERC-8010 via on-chain
 * deployless verification across the client's reported chain and fallbacks).
 */
export async function verifyWalletSignature(
  input: VerifyWalletSignatureInput,
): Promise<VerifyWalletSignatureResult> {
  const { address, message, signature, chainId } = input
  const normalizedSig = signature.toLowerCase()
  const isErc6492 = normalizedSig.endsWith(ERC6492_MAGIC_SUFFIX)
  const sigBytes = Math.max(0, Math.floor((signature.length - 2) / 2))
  const diagnostics: string[] = []

  // 1. Fast local ECDSA check (zero RPC calls for EOA wallets).
  if (!isErc6492 && sigBytes === 65) {
    try {
      const eoaValid = await verifyMessage({ address, message, signature })
      if (eoaValid) {
        return {
          valid: true,
          method: "eoa",
          rpcError: false,
          isErc6492,
          sigBytes,
          diagnostics,
        }
      }
      diagnostics.push("eoa:false")
    } catch (err: unknown) {
      diagnostics.push(
        `eoa:err(${err instanceof Error ? err.message.slice(0, 80) : "unknown"})`,
      )
    }
  }

  // 2. On-chain verification (ERC-6492 counterfactual + ERC-1271 deployed)
  //    across candidate chains with multi-RPC fallback.
  const candidateChains = buildCandidateChainIds(chainId)
  let attemptedChains = 0
  let erroredChains = 0

  for (const cid of candidateChains) {
    const chain = SUPPORTED_CHAINS[cid]
    const rpcUrls = buildRpcUrls(cid)
    if (!chain || rpcUrls.length === 0) continue

    attemptedChains += 1
    try {
      const client = createPublicClient({
        chain,
        transport: fallback(
          rpcUrls.map((url) => http(url, { timeout: 6_000, retryCount: 1 })),
        ),
      })
      const ok = await client.verifyMessage({ address, message, signature })
      if (ok) {
        return {
          valid: true,
          method: "onchain",
          verifiedChainId: cid,
          rpcError: false,
          isErc6492,
          sigBytes,
          diagnostics,
        }
      }
      diagnostics.push(`chain:${cid}:false`)
    } catch (err: unknown) {
      erroredChains += 1
      const msg = err instanceof Error ? err.message.slice(0, 100) : "unknown"
      diagnostics.push(`chain:${cid}:err(${msg})`)
    }
  }

  return {
    valid: false,
    rpcError: attemptedChains > 0 && erroredChains === attemptedChains,
    isErc6492,
    sigBytes,
    diagnostics,
  }
}
