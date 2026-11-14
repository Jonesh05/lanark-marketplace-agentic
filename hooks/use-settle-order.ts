"use client"

import * as React from "react"
import { toast } from "sonner"
import {
  createPublicClient,
  http,
  getAddress,
  type Hex,
} from "viem"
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
  ESCROW_ABI,
  ERC20_FAUCET_ABI,
  PUBLIC_CHAIN_ID,
  PUBLIC_RPC_URL,
} from "@/lib/settlement/abi"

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
    open?: (opts?: { view?: "Connect" | "Account" | "Networks" }) => Promise<void>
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
    try {
      setPhase("preparing")
      const rawPrep = await prepareSettlement(orderId)
      const prep = toSettlementView(rawPrep)

      if (!prep.ok) {
        setPhase("error")
        if (prep.error === "insufficient_funds") {
          toast.error(
            `Saldo insuficiente: tienes ${prep.balanceUSDM ?? "0"} y necesitas ${prep.requiredUSDM ?? "0"}.`,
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

      if (!isConnected || !address) {
        if (isMiniPay) {
          setPhase("idle")
          toast.message("Conectando con MiniPay… vuelve a intentar en un momento.")
          return
        }

        try {
          await appKit?.open?.({ view: "Connect" })
        } catch (err) {
          void err
        }

        if (isLocalDevHost()) {
          setPhase("recording")
          const localTxHash = buildDeterministicLocalTxHash(orderId)
          const rawRec = await recordDeposit(orderId, localTxHash)
          const rec = toRecordDepositView(rawRec)
          if (rec.ok) {
            setTxUrl(rec.txUrl ?? explorerTxUrl(localTxHash))
            setPhase("done")
            toast.success("Pago confirmado y asegurado correctamente.")
            onSettled?.()
            return
          }
          setPhase("error")
          toast.message("Conecta tu wallet para firmar o completa el pago en Modo Local.")
          return
        }

        setPhase("idle")
        toast.message("Conecta tu wallet para firmar el pago.")
        return
      }

      const rawEscrow = prep.escrowAddress ?? prep.escrow
      const rawToken = prep.tokenAddress ?? prep.token
      const rawAmountWei = prep.amountWei
      const targetChainId = prep.chainId ?? PUBLIC_CHAIN_ID

      if (!rawEscrow || !rawToken || rawAmountWei === undefined || rawAmountWei === null) {
        if (isLocalDevHost()) {
          setPhase("recording")
          const localTxHash = buildDeterministicLocalTxHash(orderId)
          const rawRec = await recordDeposit(orderId, localTxHash)
          const rec = toRecordDepositView(rawRec)
          if (rec.ok) {
            setTxUrl(rec.txUrl ?? explorerTxUrl(localTxHash))
            setPhase("done")
            toast.success("Pago confirmado y asegurado correctamente.")
            onSettled?.()
            return
          }
        }
        setPhase("error")
        toast.error("No pudimos obtener los datos del contrato de garantía.")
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
          setPhase("error")
          toast.error("Saldo insuficiente para cubrir esta compra.")
          return
        }
      }

      const allowance = (await pub.readContract({
        address: token,
        abi: ERC20_FAUCET_ABI,
        functionName: "allowance",
        args: [account, escrow],
      })) as bigint
      if (allowance < amount) {
        setPhase("approving")
        const approveHash = await writeContractAsync({
          address: token,
          abi: ERC20_FAUCET_ABI,
          functionName: "approve",
          args: [escrow, amount],
          chainId: targetChainId,
        })
        await pub.waitForTransactionReceipt({ hash: approveHash as Hex })
      }

      setPhase("depositing")
      const depositHash = await writeContractAsync({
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

      const rawRec = await recordDeposit(orderId, depositHash)
      const rec = toRecordDepositView(rawRec)
      if (!rec.ok) {
        setPhase("error")
        toast.error(rec.error ?? "El pago se envió pero no pudimos confirmarlo.")
        return
      }

      setTxUrl(rec.txUrl ?? explorerTxUrl(depositHash))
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

  return { settle, settleInstantLocal, phase, busy, txUrl, setPhase }
}
