"use client"

import * as React from "react"
import { toast } from "sonner"
import {
  createPublicClient,
  createWalletClient,
  custom,
  formatUnits,
  http,
  getAddress,
  type EIP1193Provider,
  type Hex,
} from "viem"
import { celo } from "viem/chains"
import { useAccount, useSwitchChain, useWriteContract } from "wagmi"
import { useAppKit } from "@reown/appkit/react"
import {
  prepareSettlement,
  stageDepositTx,
  recordDeposit,
} from "@/app/actions/settlement"
import { useIsMiniPay } from "@/hooks/use-minipay"
import { explorerTxUrl, CELO_SEPOLIA_CHAIN_ID } from "@/lib/celo"
import {
  CANONICAL_CELO_USDM,
  ESCROW_ABI,
  ERC20_FAUCET_ABI,
  MINIPAY_ADD_CASH_URL,
  MINIPAY_MIN_CELO_WEI,
  PUBLIC_CHAIN_ID,
  PUBLIC_RPC_URL,
} from "@/lib/settlement/abi"

export interface InsufficientFundsInfo {
  orderId: string
  availableUSDM: string
  requiredUSDM: string
  addCashUrl: string
}

function reader() {
  return createPublicClient({ transport: http(PUBLIC_RPC_URL) })
}

export type SettlePhase =
  | "idle"
  | "preparing"
  | "switching"
  | "funding"
  | "approving"
  | "depositing"
  | "recording"
  | "done"
  | "error"

/**
 * Module-level tracking sets to prevent duplicate concurrent settlement runs
 * and duplicate autoRun triggers across DashboardAutoPay and ClientDashboard.
 */
const inFlightOrderIds = new Set<string>()
export const autoStartedOrders = new Set<string>()

export function isLocalDevHost(): boolean {
  if (typeof window === "undefined") return false
  const host = window.location.hostname
  return host === "localhost" || host === "127.0.0.1"
}

export function buildDeterministicLocalTxHash(orderId: string): Hex {
  const hexClean = orderId.replace(/[^0-9a-fA-F]/g, "").toLowerCase()
  const seed = hexClean.length > 0 ? hexClean : "0"
  const repeated = seed.repeat(Math.ceil(64 / seed.length)).slice(0, 64)
  return `0x${repeated}`
}

interface PreparedSettlementView {
  ok?: boolean
  error?: string | null
  message?: string | null
  balanceUSDM?: string | null
  requiredUSDM?: string | null
  alreadyPaid?: boolean
  idempotent?: boolean
  mode?: string | null
  status?: string | null
  txHash?: string | null
  txUrl?: string | null
  createTxUrl?: string | null
  purchaseRef?: string | null
  escrow?: string | null
  escrowAddress?: string | null
  token?: string | null
  tokenAddress?: string | null
  amountWei?: string | bigint | number | null
  amountLabel?: string | null
  chainId?: number | null
}

function toSettlementView(
  val: Awaited<ReturnType<typeof prepareSettlement>>,
): PreparedSettlementView {
  return { ...val }
}

interface RecordDepositView {
  ok?: boolean
  error?: string | null
  status?: string | null
  txUrl?: string | null
  txHash?: string | null
  idempotent?: boolean
}

function toRecordDepositView(
  val: Awaited<ReturnType<typeof recordDeposit>>,
): RecordDepositView {
  return { ...val }
}

/**
 * Shared buyer settlement runner. Used by dashboard button and Surface auto-pay.
 */
export function useSettleOrder(onSettled?: () => void) {
  let appKit: {
    open?: (opts?: { view?: "Connect" | "Account" | "Networks" }) => Promise<unknown>
  } | null = null
  try {
    appKit = useAppKit()
  } catch (err) {
    void err
    appKit = null
  }

  const { address, isConnected } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const { writeContractAsync } = useWriteContract()
  const isMiniPay = useIsMiniPay()
  const [phase, setPhase] = React.useState<SettlePhase>("idle")
  const [txUrl, setTxUrl] = React.useState<string | null>(null)
  const [insufficientFunds, setInsufficientFunds] =
    React.useState<InsufficientFundsInfo | null>(null)
  const running = React.useRef(false)

  const busy = phase !== "idle" && phase !== "done" && phase !== "error"

  async function settleInstantLocal(orderId: string) {
    if (running.current || inFlightOrderIds.has(orderId)) return
    running.current = true
    inFlightOrderIds.add(orderId)
    try {
      setPhase("preparing")
      const rawPrep = await prepareSettlement(orderId)
      const prep = toSettlementView(rawPrep)

      if (prep.ok && prep.alreadyPaid) {
        const resolvedUrl =
          prep.txUrl ?? (prep.txHash ? explorerTxUrl(prep.txHash) : null)
        if (resolvedUrl) setTxUrl(resolvedUrl)
        setPhase("done")
        toast.success("Esta orden ya tiene su pago confirmado.")
        onSettled?.()
        return
      }

      if (
        prep.ok &&
        (prep.mode === "local_simulated" ||
          prep.status === "escrowed" ||
          prep.status === "confirmed" ||
          prep.status === "settled")
      ) {
        const resolvedUrl =
          prep.txUrl ?? (prep.txHash ? explorerTxUrl(prep.txHash) : null)
        if (resolvedUrl) setTxUrl(resolvedUrl)
        setPhase("done")
        toast.success("Pago confirmado y asegurado correctamente.")
        onSettled?.()
        return
      }

      setPhase("recording")
      const localTxHash = buildDeterministicLocalTxHash(orderId)
      const rawRec = await recordDeposit(orderId, localTxHash)
      const rec = toRecordDepositView(rawRec)
      if (!rec.ok) {
        setPhase("error")
        toast.error(rec.error ?? "El pago local no pudo confirmarse.")
        return
      }

      setTxUrl(rec.txUrl ?? explorerTxUrl(localTxHash))
      setPhase("done")
      toast.success("Pago confirmado y asegurado correctamente.")
      onSettled?.()
    } catch (err: unknown) {
      setPhase("error")
      const raw =
        (err as { shortMessage?: string; message?: string })?.shortMessage ??
        (err as { message?: string })?.message ??
        "No pudimos completar el pago local."
      toast.error(String(raw))
    } finally {
      running.current = false
      inFlightOrderIds.delete(orderId)
    }
  }

  async function settle(orderId: string) {
    if (running.current || inFlightOrderIds.has(orderId)) return
    running.current = true
    inFlightOrderIds.add(orderId)
    setInsufficientFunds(null)
    try {
      setPhase("preparing")
      const rawPrep = await prepareSettlement(orderId)
      const prep = toSettlementView(rawPrep)

      if (!prep.ok) {
        setPhase("error")
        if (prep.error === "insufficient_funds") {
          setInsufficientFunds({
            orderId,
            availableUSDM: prep.balanceUSDM ?? "0",
            requiredUSDM: prep.requiredUSDM ?? "0",
            addCashUrl: MINIPAY_ADD_CASH_URL,
          })
          toast.error(
            `Saldo insuficiente: tienes ${prep.balanceUSDM ?? "0"} USDm y necesitas ${prep.requiredUSDM ?? "0"} USDm. Recarga con PSE o MiniPay.`,
          )
        } else {
          toast.error(prep.message ?? prep.error ?? "No pudimos preparar el pago.")
        }
        return
      }

      if (prep.alreadyPaid) {
        const resolvedUrl =
          prep.txUrl ?? (prep.txHash ? explorerTxUrl(prep.txHash) : null)
        if (resolvedUrl) setTxUrl(resolvedUrl)
        setPhase("done")
        toast.success("Esta orden ya tiene su pago confirmado.")
        onSettled?.()
        return
      }

      if (prep.mode === "local_simulated") {
        const resolvedUrl =
          prep.txUrl ?? (prep.txHash ? explorerTxUrl(prep.txHash) : null)
        if (resolvedUrl) setTxUrl(resolvedUrl)
        setPhase("done")
        toast.success("Pago confirmado y asegurado correctamente.")
        onSettled?.()
        return
      }

      if (prep.mode === "offchain") {
        setPhase("done")
        toast.success("Tu orden quedó en cola de liquidación. Te avisaremos al confirmarse.")
        onSettled?.()
        return
      }

      // Real HTTP 402 x402 handshake against /api/x402/settle before signing
      let x402ChallengeSeen = false
      try {
        const challengeRes = await fetch(
          `/api/x402/settle?orderId=${encodeURIComponent(orderId)}`,
          { method: "GET", cache: "no-store" },
        )
        if (challengeRes.ok) {
          const challengeJson = (await challengeRes.json()) as {
            ok?: boolean
            idempotent?: boolean
            explorerUrl?: string
          }
          if (challengeJson.ok && challengeJson.idempotent) {
            if (challengeJson.explorerUrl) setTxUrl(challengeJson.explorerUrl)
            setPhase("done")
            toast.success("Esta orden ya tiene su pago confirmado.")
            onSettled?.()
            return
          }
        } else if (challengeRes.status === 402) {
          x402ChallengeSeen = true
        }
      } catch (challengeErr) {
        console.warn(
          "[useSettleOrder] x402 preflight challenge skipped:",
          challengeErr instanceof Error ? challengeErr.message : String(challengeErr),
        )
      }

      if (!isConnected || !address) {
        if (isMiniPay) {
          setPhase("error")
          toast.message("Autoriza tu billetera MiniPay e intenta nuevamente.")
          return
        }

        try {
          await appKit?.open?.({ view: "Connect" })
        } catch (err) {
          void err
        }

        setPhase("idle")
        toast.message("Conecta tu wallet o abre desde MiniPay para firmar el pago.")
        return
      }

      const rawEscrow = prep.escrowAddress ?? prep.escrow
      const rawToken = prep.tokenAddress ?? prep.token
      const rawAmountWei = prep.amountWei
      const targetChainId = prep.chainId ?? PUBLIC_CHAIN_ID

      if (!rawEscrow || !rawToken || rawAmountWei === undefined || rawAmountWei === null) {
        setPhase("error")
        toast.error(
          "No pudimos resolver el contrato de garantía en este entorno. Verifica el worker de liquidación.",
        )
        return
      }

      const escrow = getAddress(rawEscrow)
      const token = getAddress(rawToken)
      const amount = BigInt(rawAmountWei)
      const account = getAddress(address)
      const pub = reader()

      setPhase("switching")
      try {
        await switchChainAsync({ chainId: targetChainId })
      } catch (err) {
        void err
        /* may already be on chain */
      }

      const bal = (await pub.readContract({
        address: token,
        abi: ERC20_FAUCET_ABI,
        functionName: "balanceOf",
        args: [account],
      })) as bigint
      if (bal < amount) {
        if (targetChainId === CELO_SEPOLIA_CHAIN_ID) {
          setPhase("funding")
          toast.message("Acuñando fondos de prueba en tu wallet…")
          try {
            const mintHash = await writeContractAsync({
              address: token,
              abi: ERC20_FAUCET_ABI,
              functionName: "mint",
              args: [account, amount],
              chainId: targetChainId,
            })
            await pub.waitForTransactionReceipt({ hash: mintHash as Hex })
          } catch (err) {
            void err
            setPhase("error")
            toast.error("No tienes suficiente saldo y no se pudo acuñar fondos de prueba.")
            return
          }
        } else {
          const availableUSDM = Number(formatUnits(bal, 18)).toFixed(2)
          const requiredUSDM = Number(formatUnits(amount, 18)).toFixed(2)
          setInsufficientFunds({
            orderId,
            availableUSDM,
            requiredUSDM,
            addCashUrl: MINIPAY_ADD_CASH_URL,
          })
          setPhase("error")
          toast.error(
            `Saldo insuficiente (${availableUSDM} / ${requiredUSDM} USDm). Recarga por PSE o MiniPay Add Cash.`,
          )
          return
        }
      }

      // On Celo Mainnet (42220), use CIP-64 feeCurrency=USDm when in MiniPay or
      // when native CELO gas reserve is low so users never need native CELO.
      const celoNativeBalance =
        targetChainId === 42220
          ? await pub.getBalance({ address: account }).catch(() => BigInt(0))
          : BigInt(0)
      const useFeeAbstraction =
        targetChainId === 42220 &&
        (isMiniPay || celoNativeBalance < MINIPAY_MIN_CELO_WEI)
      const feeCurrencyAddress =
        token.toLowerCase() === CANONICAL_CELO_USDM.toLowerCase()
          ? CANONICAL_CELO_USDM
          : undefined
      const injectedEth =
        typeof window !== "undefined"
          ? (window as { ethereum?: EIP1193Provider }).ethereum
          : undefined
      const cip64WalletClient =
        useFeeAbstraction && feeCurrencyAddress && injectedEth
          ? createWalletClient({
              account,
              chain: celo,
              transport: custom(injectedEth),
            })
          : null

      const allowance = (await pub.readContract({
        address: token,
        abi: ERC20_FAUCET_ABI,
        functionName: "allowance",
        args: [account, escrow],
      })) as bigint
      if (allowance < amount) {
        setPhase("approving")
        const approveHash = cip64WalletClient && feeCurrencyAddress
          ? await cip64WalletClient.writeContract({
              address: token,
              abi: ERC20_FAUCET_ABI,
              functionName: "approve",
              args: [escrow, amount],
              feeCurrency: feeCurrencyAddress,
            })
          : await writeContractAsync({
              address: token,
              abi: ERC20_FAUCET_ABI,
              functionName: "approve",
              args: [escrow, amount],
              chainId: targetChainId,
            })
        await pub.waitForTransactionReceipt({ hash: approveHash as Hex })
      }

      setPhase("depositing")
      const depositHash = cip64WalletClient && feeCurrencyAddress
        ? await cip64WalletClient.writeContract({
            address: escrow,
            abi: ESCROW_ABI,
            functionName: "deposit",
            args: [],
            feeCurrency: feeCurrencyAddress,
          })
        : await writeContractAsync({
            address: escrow,
            abi: ESCROW_ABI,
            functionName: "deposit",
            args: [],
            chainId: targetChainId,
          })

      // Persist txHash immediately so CeloScan is available before receipt.
      setTxUrl(explorerTxUrl(depositHash))
      await stageDepositTx(orderId, depositHash)

      setPhase("recording")
      await pub.waitForTransactionReceipt({ hash: depositHash as Hex })

      // Submit cryptographic on-chain proof via real HTTP x402 settlement endpoint
      let recordedViaX402 = false
      let resolvedTxUrl = explorerTxUrl(depositHash)
      try {
        const paymentHeader = btoa(
          JSON.stringify({
            x402Version: "1.0",
            scheme: "exact",
            network: targetChainId === 42220 ? "celo" : "celo-sepolia",
            payload: {
              txHash: depositHash,
              orderId,
              challengeSeen: x402ChallengeSeen,
              feeCurrency: feeCurrencyAddress ?? null,
            },
          }),
        )
        const settleRes = await fetch("/api/x402/settle", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-PAYMENT": paymentHeader,
          },
          body: JSON.stringify({ orderId, txHash: depositHash }),
        })
        if (settleRes.ok) {
          const settleJson = (await settleRes.json()) as {
            ok?: boolean
            explorerUrl?: string
          }
          if (settleJson.ok) {
            recordedViaX402 = true
            if (settleJson.explorerUrl) resolvedTxUrl = settleJson.explorerUrl
          }
        }
      } catch (x402Err) {
        console.warn(
          "[useSettleOrder] x402 POST settle fallback to server action:",
          x402Err instanceof Error ? x402Err.message : String(x402Err),
        )
      }

      if (!recordedViaX402) {
        const rawRec = await recordDeposit(orderId, depositHash)
        const rec = toRecordDepositView(rawRec)
        if (!rec.ok) {
          setPhase("error")
          toast.error(rec.error ?? "El pago se envió pero no pudimos confirmarlo.")
          return
        }
        if (rec.txUrl) resolvedTxUrl = rec.txUrl
      }

      setTxUrl(resolvedTxUrl)
      setPhase("done")
      toast.success("Pago confirmado y protegido en garantía.")
      onSettled?.()
    } catch (err: unknown) {
      setPhase("error")
      const raw =
        (err as { shortMessage?: string; message?: string })?.shortMessage ??
        (err as { message?: string })?.message ??
        "No pudimos completar el pago."
      // A thrown server action surfaces a stripped production digest
      // ("An error occurred in the Server Components render…"). Never show that
      // raw text to the buyer; map it to an actionable, friendly message.
      const isServerDigest =
        /server components render|omitted in production|a digest property|an error occurred in the server/i.test(
          String(raw),
        )
      if (/user rejected|denied/i.test(String(raw))) {
        toast.error("Cancelaste la firma en la wallet.")
      } else if (isServerDigest) {
        toast.error("No pudimos preparar el pago. Intenta de nuevo en un momento.")
      } else {
        toast.error(raw)
      }
    } finally {
      running.current = false
      inFlightOrderIds.delete(orderId)
    }
  }

  return {
    settle,
    settleInstantLocal,
    phase,
    busy,
    txUrl,
    setPhase,
    insufficientFunds,
    minipayAddCashUrl: MINIPAY_ADD_CASH_URL,
    isMiniPay,
  }
}
