"use client"

import React, { useState, useTransition } from "react"
import { toast } from "sonner"
import {
  MapPin,
  Lock,
  Copy,
  Check,
  Phone,
  User,
  FileText,
  ShieldCheck,
  Loader2,
  Link2,
  Truck,
  KeyRound,
  CheckCircle2,
  ShieldAlert,
  ExternalLink,
  Clock,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  getDeliveryDetailsForOrder,
  dispatchOrderWithNotification,
  verifyOrderReceptionPin,
  type OrderDeliveryMeta,
} from "@/app/actions/vault"
import type { PlaintextDeliveryRecord } from "@/lib/vault/funded-pin"
import { releaseOrder } from "@/app/actions/settlement"
import { canReleaseEscrow } from "@/domain/value-objects/order-payment-phase"
import { paymentBadge } from "@/lib/orders/status-presenter"

export interface OrderDeliveryDrawerProps {
  orderId: string
  orderStatus: string
  paymentRail?: string | null
  purchaseRef?: string | null
}

const FUNDED_STATES = new Set([
  "funded",
  "escrowed",
  "packed",
  "preparing",
  "shipped",
  "dispatched",
  "delivered",
  "settled",
  "confirmed",
])

const IN_PROGRESS_STATES = new Set([
  "preinscribed",
  "pending",
  "awaiting_settlement",
  "escrowed",
  "confirmed",
  "funded",
  "preparing",
  "packed",
])

const AWAITING_PAYMENT_STATES = new Set([
  "preinscribed",
  "pending",
  "awaiting_settlement",
])

const ESTIMATED_PREP_TIME = "~30 min"

const FRIENDLY_ORDER_IN_PROGRESS_MESSAGE =
  "Orden en proceso de compra · El cliente ha sido notificado con el tiempo estimado de preparación. Los datos completos de dirección se desencriptan automáticamente al confirmarse el pago."

function formatOrderNumber(orderId: string, purchaseRef?: string | null): string {
  const cleanRef = purchaseRef?.trim()
  if (cleanRef) {
    return cleanRef.toUpperCase().startsWith("LNK-") ? cleanRef : `LNK-${cleanRef}`
  }
  const cleanId = orderId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase()
  return `LNK-${cleanId || "00000000"}`
}

function shortHex(value: string | null | undefined): string {
  if (!value) return "—"
  if (value.length <= 12) return value
  return `${value.slice(0, 6)}…${value.slice(-4)}`
}

export function OrderDeliveryDrawer({
  orderId,
  orderStatus,
  paymentRail,
  purchaseRef,
}: OrderDeliveryDrawerProps) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [dispatching, setDispatching] = useState(false)
  const [verifyingPin, setVerifyingPin] = useState(false)
  const [releasingEscrow, setReleasingEscrow] = useState(false)

  const [deliveryData, setDeliveryData] = useState<PlaintextDeliveryRecord | null>(null)
  const [orderMeta, setOrderMeta] = useState<OrderDeliveryMeta | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [errorReason, setErrorReason] = useState<string | null>(null)
  const [copiedPaybox, setCopiedPaybox] = useState(false)

  const [pinInput, setPinInput] = useState("")
  const [pinError, setPinError] = useState<string | null>(null)
  const [releaseTxUrl, setReleaseTxUrl] = useState<string | null>(null)

  const isFunded = FUNDED_STATES.has(orderMeta?.status ?? orderStatus)
  const currentStatus = orderMeta?.status ?? orderStatus
  const paymentLabel = paymentBadge(currentStatus, paymentRail).label
  const canRelease = canReleaseEscrow(currentStatus, paymentRail)
  const fulfillmentStatus = orderMeta?.fulfillmentStatus ?? "pending_review"
  const isDispatched =
    fulfillmentStatus === "dispatched" ||
    fulfillmentStatus === "shipped" ||
    fulfillmentStatus === "delivered"
  const isDeliveredAndVerified =
    Boolean(orderMeta?.pinVerified) || fulfillmentStatus === "delivered"
  const pinAttempts = orderMeta?.pinAttempts ?? 0
  const maxPinAttempts = orderMeta?.maxPinAttempts ?? 5
  const isPinLocked = pinAttempts >= maxPinAttempts && !isDeliveredAndVerified

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (nextOpen && !deliveryData && !pending) {
      fetchDeliveryDetails()
    }
  }

  function fetchDeliveryDetails() {
    setErrorMsg(null)
    setErrorReason(null)
    startTransition(async () => {
      const res = await getDeliveryDetailsForOrder({ orderId })
      if ("orderMeta" in res && res.orderMeta) {
        setOrderMeta(res.orderMeta)
      }
      if (!res.ok) {
        setErrorMsg(res.error ?? "No se pudieron obtener los datos de domicilio")
        setErrorReason("reason" in res && typeof res.reason === "string" ? res.reason : null)
        return
      }
      setDeliveryData(res.data)
    })
  }

  async function handleDispatchOrder() {
    setDispatching(true)
    try {
      const res = await dispatchOrderWithNotification({
        orderId,
        deliverySlot: deliveryData?.deliverySlot,
      })
      if (!res.ok) {
        toast.error(res.error ?? "No se pudo despachar el pedido")
        return
      }
      setOrderMeta((prev) =>
        prev
          ? { ...prev, fulfillmentStatus: "dispatched" }
          : {
              id: orderId,
              status: orderStatus,
              fulfillmentStatus: "dispatched",
              purchaseRef: purchaseRef ?? null,
              escrowAddress: null,
              depositTxHash: null,
              releaseTxHash: null,
              pinVerified: false,
              pinVerifiedAt: null,
              pinAttempts: 0,
              maxPinAttempts: 5,
            },
      )
      if (res.notificationStatus === "sent" || res.notificationStatus === "dispatched") {
        toast.success("Pedido despachado y notificación enviada al cliente")
      } else if (res.notificationStatus === "unconfigured" || res.notificationStatus === "skipped") {
        toast.success("Pedido despachado (aviso externo pendiente sin proveedor configurado)")
      } else {
        toast.success("Pedido marcado como despachado")
      }
    } finally {
      setDispatching(false)
    }
  }

  async function handleVerifyPin(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const cleanPin = pinInput.trim()
    if (!/^\d{4}$/.test(cleanPin)) {
      setPinError("Ingresa los 4 dígitos numéricos del PIN del cliente.")
      return
    }
    setPinError(null)
    setVerifyingPin(true)
    try {
      const res = await verifyOrderReceptionPin({ orderId, pin: cleanPin })
      if (!res.ok) {
        const nextAttempts =
          "attempts" in res && typeof res.attempts === "number"
            ? res.attempts
            : pinAttempts + 1
        setOrderMeta((prev) =>
          prev ? { ...prev, pinAttempts: nextAttempts } : prev,
        )
        setPinError(res.error ?? "PIN incorrecto")
        toast.error(res.error ?? "PIN de recepción inválido")
        return
      }

      setOrderMeta((prev) =>
        prev
          ? {
              ...prev,
              fulfillmentStatus: "delivered",
              pinVerified: true,
              pinVerifiedAt: res.verifiedAt,
            }
          : null,
      )
      setPinInput("")
      toast.success("PIN de 4 dígitos verificado · Pedido marcado como entregado")

      if ((orderMeta?.status ?? orderStatus) === "escrowed") {
        await handleReleaseEscrow()
      }
    } finally {
      setVerifyingPin(false)
    }
  }

  async function handleReleaseEscrow() {
    setReleasingEscrow(true)
    try {
      const res = await releaseOrder(orderId)
      if (!res.ok) {
        toast.error(res.error ?? "No se pudo liberar el pago en garantía")
        return
      }
      if (res.txUrl) {
        setReleaseTxUrl(res.txUrl)
      }
      setOrderMeta((prev) => (prev ? { ...prev, status: "settled" } : prev))
      toast.success("Pago liberado en Celo a tu billetera de comercio")
    } finally {
      setReleasingEscrow(false)
    }
  }

  function handleCopyPayBoxLink() {
    if (typeof window === "undefined") return
    const url = `${window.location.origin}/api/x402/settle?orderId=${orderId}`
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopiedPaybox(true)
        toast.success("Link de cobro PayBox copiado")
        setTimeout(() => setCopiedPaybox(false), 2500)
      })
      .catch(() => {
        toast.error("No se pudo copiar el enlace")
      })
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={handleCopyPayBoxLink}
        className="h-7 gap-1.5 px-2.5 font-mono text-[10px] uppercase tracking-wider"
        title="Copiar link de cobro MoonPay PayBox (x402)"
      >
        {copiedPaybox ? (
          <Check className="h-3 w-3 text-emerald-400" />
        ) : (
          <Link2 className="h-3 w-3 text-accent" />
        )}
        <span>Copiar Link PayBox (x402)</span>
      </Button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 px-2.5 font-mono text-[10px] uppercase tracking-wider"
          >
            <MapPin className="h-3 w-3 text-accent" />
            <span>Datos de entrega & PIN</span>
          </Button>
        </DialogTrigger>

        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-serif text-xl">
              <MapPin className="h-5 w-5 text-accent" />
              <span>Bóveda de Entrega, Despacho & PIN</span>
            </DialogTitle>
          </DialogHeader>

          <div className="flex flex-col gap-4 pt-1">
            <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2 font-mono text-xs">
              <span className="text-muted-foreground">
                Referencia:{" "}
                <strong className="text-foreground">
                  {orderMeta?.purchaseRef ?? purchaseRef ?? orderId.slice(0, 8)}
                </strong>
              </span>
              <span
                className={
                  "rounded px-1.5 py-0.5 text-[10px] uppercase tracking-widest " +
                  (isDeliveredAndVerified
                    ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/40"
                    : isFunded
                      ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/30"
                      : "bg-amber-500/10 text-amber-400 border border-amber-500/30")
                }
              >
                {isDeliveredAndVerified
                  ? `PIN ✓ · ${paymentLabel}`
                  : isFunded
                    ? paymentLabel
                    : "Por asegurar pago"}
              </span>
            </div>

            {pending ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border/60 bg-card/40 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin text-accent" />
                <span>Verificando permisos Anti-IDOR y descifrando bóveda…</span>
              </div>
            ) : errorReason === "unauthorized" ? (
              <div className="flex flex-col items-center gap-2.5 rounded-xl border border-destructive/40 bg-destructive/10 p-5 text-center">
                <ShieldAlert className="h-6 w-6 text-destructive" />
                <p className="text-sm font-medium text-foreground">
                  Acceso bloqueado por protección Anti-IDOR
                </p>
                <p className="text-xs text-muted-foreground">
                  {errorMsg ??
                    "Solo el comercio propietario del pedido puede revelar el destino cifrado o validar el PIN de recepción."}
                </p>
              </div>
            ) : !isFunded || errorReason === "order_not_funded" ? (
              <div className="flex flex-col items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-5 text-center">
                <Lock className="h-6 w-6 text-amber-400" />
                <p className="text-sm font-medium text-foreground">
                  Los datos de domicilio se desbloquean automáticamente cuando el pago queda asegurado
                </p>
                <p className="text-xs text-muted-foreground">
                  Por privacidad del comprador, la dirección exacta y el teléfono se revelan tan pronto el pedido queda pagado en garantía. Puedes compartir el link de cobro PayBox abajo para agilizar el pago.
                </p>
              </div>
            ) : (
              <>
                {/* 1. Decrypted Delivery Vault Destination */}
                {deliveryData ? (
                  <div className="flex flex-col gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>Domicilio descifrado para despacho</span>
                      </div>
                      {deliveryData.deliverySlot ? (
                        <span className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-accent">
                          <Clock className="h-2.5 w-2.5" />
                          {deliveryData.deliverySlot}
                        </span>
                      ) : null}
                    </div>

                    <div className="grid gap-2.5 text-sm">
                      <div className="flex items-start gap-2.5">
                        <User className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div>
                          <span className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                            Destinatario
                          </span>
                          <span className="font-medium text-foreground">
                            {deliveryData.recipientName}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div>
                          <span className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                            Dirección de entrega
                          </span>
                          <span className="font-medium text-foreground">
                            {deliveryData.streetAddress}
                            {deliveryData.complement ? ` · ${deliveryData.complement}` : ""}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {deliveryData.city}, {deliveryData.department}
                            {deliveryData.postalCode ? ` (${deliveryData.postalCode})` : ""}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <Phone className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div>
                          <span className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                            Teléfono de contacto
                          </span>
                          <span className="font-mono text-sm font-medium text-foreground">
                            {deliveryData.phone}
                          </span>
                        </div>
                      </div>

                      {deliveryData.deliveryNotes ? (
                        <div className="flex items-start gap-2.5 border-t border-border/60 pt-2">
                          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                          <div>
                            <span className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                              Indicaciones de entrega
                            </span>
                            <span className="text-xs text-foreground">
                              {deliveryData.deliveryNotes}
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border/60 bg-card/40 p-4 text-center">
                    <MapPin className="h-5 w-5 text-muted-foreground" />
                    <p className="text-sm font-medium text-foreground">
                      El cliente aún no ha actualizado su dirección detallada
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {errorMsg ??
                        "Cuando el comprador guarde sus datos de entrega en su panel, aparecerán aquí."}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={fetchDeliveryDetails}
                      className="mt-1 h-8 text-xs"
                    >
                      Volver a consultar
                    </Button>
                  </div>
                )}

                {/* 2. Dispatch Order with Automated Notification */}
                <div className="flex flex-col gap-2.5 rounded-xl border border-border/60 bg-card/50 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      <Truck className="h-3.5 w-3.5 text-accent" />
                      Paso 1 · Despacho y Aviso al Cliente
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-wider text-accent">
                      {isDeliveredAndVerified
                        ? "Entregado"
                        : isDispatched
                          ? "En camino"
                          : "Listo para salir"}
                    </span>
                  </div>

                  {isDispatched ? (
                    <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-400">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        Pedido despachado · El evento de despacho quedó registrado para notificar al comprador por los canales activos.
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs text-muted-foreground">
                        Al despachar, LANARK notifica automáticamente al comprador sin exponer su número en registros públicos.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        disabled={dispatching}
                        onClick={handleDispatchOrder}
                        className="w-full justify-center gap-2 font-mono text-xs"
                      >
                        {dispatching ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Truck className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {dispatching
                            ? "Despachando y notificando…"
                            : "Despachar Pedido y Notificar al Cliente"}
                        </span>
                      </Button>
                    </div>
                  )}
                </div>

                {/* 3. Bidirectional 4-Digit Reception PIN Verification & Escrow Release */}
                <div className="flex flex-col gap-3 rounded-xl border border-accent/40 bg-accent/5 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-accent">
                      <KeyRound className="h-3.5 w-3.5" />
                      Paso 2 · Verificación de PIN de Recepción (4 dígitos)
                    </span>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      Intentos: {pinAttempts}/{maxPinAttempts}
                    </span>
                  </div>

                  {isDeliveredAndVerified ? (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-400">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="flex flex-col gap-0.5">
                          <strong className="font-medium">
                            PIN de recepción verificado · Entrega confirmada
                          </strong>
                          <span className="text-emerald-300/90">
                            {canRelease
                              ? "La entrega quedó registrada en el historial de dominio y el contrato de garantía está desbloqueado para liberar tus fondos."
                              : `La entrega quedó registrada en el historial de dominio. Estado del pago: ${paymentLabel}.`}
                          </span>
                        </div>
                      </div>

                      {canRelease && !releaseTxUrl ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={releasingEscrow}
                          onClick={handleReleaseEscrow}
                          className="w-full justify-center gap-2 font-mono text-xs"
                        >
                          {releasingEscrow ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {releasingEscrow
                              ? "Liberando garantía en Celo…"
                              : "Liberar Pago de Garantía (Escrow Release)"}
                          </span>
                        </Button>
                      ) : null}

                      {(releaseTxUrl ||
                        orderMeta?.releaseTxHash ||
                        orderMeta?.escrowAddress) && (
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                          {orderMeta?.escrowAddress ? (
                            <a
                              href={`https://celoscan.io/address/${orderMeta.escrowAddress}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-accent hover:underline"
                            >
                              <span>Escrow {shortHex(orderMeta.escrowAddress)}</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : null}
                          {(releaseTxUrl || orderMeta?.releaseTxHash) ? (
                            <a
                              href={
                                releaseTxUrl ??
                                `https://celoscan.io/tx/${orderMeta?.releaseTxHash}`
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                            >
                              <span>Ver TX de liberación en Celoscan</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ) : isPinLocked ? (
                    <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        Se alcanzó el límite máximo de 5 intentos fallidos de PIN para este pedido. Contacta soporte de arbitraje para validación manual.
                      </span>
                    </div>
                  ) : (
                    <form onSubmit={handleVerifyPin} className="flex flex-col gap-2.5">
                      <p className="text-xs text-muted-foreground">
                        Solicita al cliente su código PIN de 4 dígitos al entregar el pedido para confirmar la recepción y habilitar la liberación del pago.
                      </p>
                      <div className="flex items-center gap-2">
                        <Input
                          type="text"
                          inputMode="numeric"
                          pattern="\d{4}"
                          maxLength={4}
                          value={pinInput}
                          onChange={(e) => {
                            const digitsOnly = e.target.value.replace(/\D/g, "").slice(0, 4)
                            setPinInput(digitsOnly)
                            if (pinError) setPinError(null)
                          }}
                          placeholder="0000"
                          aria-label="Código PIN de 4 dígitos del cliente"
                          className="h-9 w-28 text-center font-mono text-base tracking-[0.35em]"
                          required
                        />
                        <Button
                          type="submit"
                          size="sm"
                          disabled={verifyingPin || pinInput.length !== 4}
                          className="h-9 flex-1 gap-1.5 font-mono text-xs"
                        >
                          {verifyingPin ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <KeyRound className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {verifyingPin ? "Verificando…" : "Verificar PIN y Marcar Entregado"}
                          </span>
                        </Button>
                      </div>
                      {pinError ? (
                        <span className="font-mono text-[11px] text-destructive">
                          {pinError}
                        </span>
                      ) : null}
                    </form>
                  )}
                </div>
              </>
            )}

            {/* PayBox x402 Payment Link section inside drawer */}
            <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-muted/10 p-3.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                  Link de Cobro Directo · PayBox (x402)
                </span>
                <span className="font-mono text-[10px] text-accent">0% comisión</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Comparte este enlace con el comprador o su agente para liquidar el pedido al instante.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyPayBoxLink}
                className="w-full justify-center gap-2 font-mono text-xs"
              >
                {copiedPaybox ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Link de cobro PayBox copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-accent" />
                    <span>Copiar Link PayBox (x402)</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

