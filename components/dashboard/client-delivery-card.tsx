"use client"

import React, { useEffect, useState, useTransition } from "react"
import { toast } from "sonner"
import {
  MapPin,
  ChevronDown,
  ChevronUp,
  Loader2,
  CheckCircle2,
  KeyRound,
  ExternalLink,
  Copy,
  Check,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  saveDeliveryVaultProfile,
  getClientReceptionCode,
  type ClientReceptionReceipt,
} from "@/app/actions/vault"
import type { DeliverySlotKind } from "@/lib/vault/funded-pin"
import type { Profile } from "@/lib/types"
import { paymentBadge } from "@/lib/orders/status-presenter"

export type ClientProfileWithDelivery = Profile & {
  delivery_address?: string | null
  delivery_address_hash?: string | null
  delivery_contact_hash?: string | null
}

export interface ClientDeliveryOrderSummary {
  id: string
  purchase_ref?: string | null
  status: string
  fulfillment_status?: string | null
  tx_hash?: string | null
  deposit_tx_hash?: string | null
  release_tx_hash?: string | null
  escrow_address?: string | null
  payment_rail?: string | null
}

export interface ClientDeliveryCardProps {
  profile: ClientProfileWithDelivery | null
  orderId?: string
  orders?: ClientDeliveryOrderSummary[]
}

const DELIVERY_SLOT_OPTIONS: ReadonlyArray<{
  value: DeliverySlotKind
  label: string
}> = [
  { value: "EXPRESS 30-45 MIN", label: "Express 30–45 min" },
  { value: "FRANJA AM 8-12", label: "Mañana 8–12" },
  { value: "FRANJA PM 2-6", label: "Tarde 2–6" },
]

function formatDeliverySlot(slot?: string | null): DeliverySlotKind {
  if (slot === "FRANJA AM" || slot === "FRANJA AM 8-12") return "FRANJA AM 8-12"
  if (slot === "FRANJA PM" || slot === "FRANJA PM 2-6") return "FRANJA PM 2-6"
  return "EXPRESS 30-45 MIN"
}

function formatSlotLabel(slot?: string | null): string {
  const normalized = formatDeliverySlot(slot)
  if (normalized === "FRANJA AM 8-12") return "Mañana 8–12"
  if (normalized === "FRANJA PM 2-6") return "Tarde 2–6"
  return "Express 30–45 min"
}

function formatMaskedPhone(rawPhone: string | null | undefined): string | null {
  if (!rawPhone || !rawPhone.trim()) return null
  const cleaned = rawPhone.trim().replace(/[\s\-()]/g, "")
  if (cleaned.length <= 6) return cleaned
  const prefix = cleaned.startsWith("+") ? cleaned.slice(0, 3) : "+57"
  const suffix = cleaned.slice(-2)
  return `${prefix} *** ** ${suffix}`
}

function shortHex(value: string | null | undefined): string {
  if (!value) return "—"
  if (value.length <= 12) return value
  return `${value.slice(0, 6)}…${value.slice(-4)}`
}

export function ClientDeliveryCard({
  profile,
  orderId,
  orders,
}: ClientDeliveryCardProps) {
  const [expanded, setExpanded] = useState(false)
  const [pending, startTransition] = useTransition()
  const [loadingReceipt, setLoadingReceipt] = useState(true)
  const [receipts, setReceipts] = useState<ClientReceptionReceipt[]>([])
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(
    orderId ?? orders?.[0]?.id ?? null,
  )
  const [copiedPin, setCopiedPin] = useState(false)

  const [savedAddressLabel, setSavedAddressLabel] = useState<string | null>(
    profile?.delivery_address ?? null,
  )
  const [savedPhoneLabel, setSavedPhoneLabel] = useState<string | null>(
    formatMaskedPhone(profile?.phone),
  )
  const [savedSlot, setSavedSlot] = useState<DeliverySlotKind>("EXPRESS 30-45 MIN")

  const [recipientName, setRecipientName] = useState(profile?.display_name ?? "")
  const [streetAddress, setStreetAddress] = useState("")
  const [complement, setComplement] = useState("")
  const [city, setCity] = useState("Bogotá")
  const [department, setDepartment] = useState("Cundinamarca")
  const [phone, setPhone] = useState(profile?.phone ?? "")
  const [deliveryNotes, setDeliveryNotes] = useState("")
  const [deliverySlot, setDeliverySlot] = useState<DeliverySlotKind>("EXPRESS 30-45 MIN")

  const hasAddress = Boolean(savedAddressLabel || profile?.delivery_address_hash)
  const addressSummary = savedAddressLabel
    ? savedAddressLabel
    : hasAddress
      ? "Dirección guardada"
      : "Sin dirección registrada"

  useEffect(() => {
    if (orderId) {
      setSelectedOrderId(orderId)
    }
  }, [orderId])

  useEffect(() => {
    let cancelled = false
    async function loadReceptionData() {
      setLoadingReceipt(true)
      try {
        const res = await getClientReceptionCode(orderId ? { orderId } : undefined)
        if (cancelled) return
        if (res.ok && res.receipts && res.receipts.length > 0) {
          setReceipts(res.receipts)
          const first = res.receipts[0]
          if (first) {
            setSelectedOrderId((prev) => prev ?? first.orderId)
            setSavedSlot(first.deliverySlot)
          }
        }
      } finally {
        if (!cancelled) {
          setLoadingReceipt(false)
        }
      }
    }
    void loadReceptionData()
    return () => {
      cancelled = true
    }
  }, [orderId])

  const activeReceipt =
    receipts.find((r) => r.orderId === selectedOrderId) ?? receipts[0] ?? null
  const matchedOrder =
    orders?.find((o) => o.id === (activeReceipt?.orderId ?? selectedOrderId)) ??
    orders?.[0] ??
    null
  const activeEscrowAddress =
    activeReceipt?.escrowAddress ?? matchedOrder?.escrow_address ?? null
  const activeDepositTxHash =
    activeReceipt?.depositTxHash ??
    activeReceipt?.txHash ??
    matchedOrder?.deposit_tx_hash ??
    matchedOrder?.tx_hash ??
    null
  const activeReleaseTxHash =
    activeReceipt?.releaseTxHash ?? matchedOrder?.release_tx_hash ?? null
  const activeOrderRef =
    activeReceipt?.purchaseRef ??
    matchedOrder?.purchase_ref ??
    (activeReceipt ? `#${activeReceipt.orderId.slice(0, 8)}` : null)

  function handleCopyPin(pinValue: string) {
    if (typeof window === "undefined" || !pinValue) return
    navigator.clipboard
      .writeText(pinValue)
      .then(() => {
        setCopiedPin(true)
        toast.success("PIN copiado")
        setTimeout(() => setCopiedPin(false), 2500)
      })
      .catch(() => {
        toast.error("No se pudo copiar el PIN")
      })
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    startTransition(async () => {
      const res = await saveDeliveryVaultProfile({
        recipientName: recipientName.trim(),
        streetAddress: streetAddress.trim(),
        complement: complement.trim(),
        city: city.trim(),
        department: department.trim(),
        phone: phone.trim(),
        deliveryNotes: deliveryNotes.trim(),
        deliverySlot,
        orderId: activeReceipt?.orderId,
      })

      if (!res.ok) {
        toast.error(res.error ?? "No se pudieron guardar los datos de entrega")
        return
      }

      setSavedAddressLabel(res.masked.address)
      setSavedPhoneLabel(res.masked.phone)
      setSavedSlot(res.deliverySlot)
      setReceipts((prev) =>
        prev.map((item) => ({
          ...item,
          deliverySlot: res.deliverySlot,
          maskedPhone: res.masked.phone,
        })),
      )
      setExpanded(false)
      toast.success("Datos de entrega guardados")
    })
  }

  const effectiveMaskedPhone = activeReceipt?.maskedPhone ?? savedPhoneLabel ?? null
  const effectiveSlotLabel = formatSlotLabel(activeReceipt?.deliverySlot ?? savedSlot)
  const receiptContact = activeReceipt?.maskedPhone ?? activeReceipt?.maskedEmail ?? null
  const isDelivered = Boolean(
    activeReceipt &&
      (activeReceipt.verified || activeReceipt.fulfillmentStatus === "delivered"),
  )
  const isGatewayRail = matchedOrder?.payment_rail === "pse_colombia"
  const activePaymentLabel = activeReceipt
    ? paymentBadge(activeReceipt.orderStatus, matchedOrder?.payment_rail).label
    : null

  return (
    <section className="overflow-hidden rounded-xl border border-border/70 bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="inline-flex items-center gap-2 font-medium text-foreground">
            <MapPin className="h-4 w-4 shrink-0 text-muted-foreground" />
            Entrega
          </span>
          <span aria-hidden="true" className="text-muted-foreground/50">
            ·
          </span>
          <span className={hasAddress ? "text-foreground/90" : "text-muted-foreground"}>
            {addressSummary}
          </span>
          {effectiveMaskedPhone && (
            <>
              <span aria-hidden="true" className="text-muted-foreground/50">
                ·
              </span>
              <span className="tabular-nums text-muted-foreground">
                {effectiveMaskedPhone}
              </span>
            </>
          )}
          <span aria-hidden="true" className="text-muted-foreground/50">
            ·
          </span>
          <span className="text-muted-foreground">{effectiveSlotLabel}</span>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          className="shrink-0 gap-1.5 text-xs"
        >
          <span>{expanded ? "Cerrar" : hasAddress ? "Editar" : "Agregar dirección"}</span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          )}
        </Button>
      </div>

      {(loadingReceipt || activeReceipt) && (
        <div className="border-t border-border/70 px-4 py-4 sm:px-5">
          {loadingReceipt ? (
            <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              <span>Cargando recibo…</span>
            </div>
          ) : activeReceipt ? (
            <div className="flex flex-col gap-3.5">
              {receipts.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    Pedidos:
                  </span>
                  {receipts.map((r) => (
                    <button
                      key={r.orderId}
                      type="button"
                      onClick={() => setSelectedOrderId(r.orderId)}
                      className={
                        "rounded-md border px-2 py-0.5 font-mono text-xs tabular-nums transition-colors " +
                        (r.orderId === activeReceipt.orderId
                          ? "border-foreground/30 bg-muted/60 text-foreground"
                          : "border-border/70 bg-transparent text-muted-foreground hover:text-foreground")
                      }
                    >
                      {r.purchaseRef ?? r.orderId.slice(0, 8)}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-12">
                <div className="flex flex-col justify-between gap-3 rounded-lg border border-border/70 bg-muted/15 p-4 lg:col-span-7">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-medium text-foreground">
                        {activeReceipt.productTitle ?? "Pedido confirmado"}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-muted-foreground">
                        {activeOrderRef ?? `#${activeReceipt.orderId.slice(0, 8)}`}
                      </span>
                    </div>

                    <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground">
                      {activePaymentLabel}
                      {isDelivered ? (
                        <>
                          {" · "}
                          <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                          Entregado
                        </>
                      ) : activeReceipt.fulfillmentStatus === "dispatched" ? (
                        " · En camino"
                      ) : null}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border/60 pt-3 text-xs">
                    <div className="flex flex-wrap items-baseline gap-1.5 tabular-nums">
                      <span className="text-muted-foreground">Total</span>
                      <span className="font-medium text-foreground">
                        {activeReceipt.amountUsdm} USDm
                      </span>
                      <span className="text-muted-foreground">
                        ({activeReceipt.amountCopm})
                      </span>
                    </div>
                    {receiptContact && (
                      <span className="tabular-nums text-muted-foreground">
                        Avisos: <span className="text-foreground">{receiptContact}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs">
                    <span className="text-muted-foreground">{isGatewayRail ? "Comprobante" : "Celoscan"}</span>
                    {activeEscrowAddress ? (
                      <a
                        href={`https://celoscan.io/address/${activeEscrowAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/50 px-2 py-0.5 font-mono text-[11px] text-foreground/90 transition-colors hover:border-foreground/30 hover:text-foreground"
                      >
                        <span>Contrato {shortHex(activeEscrowAddress)}</span>
                        <ExternalLink className="h-3 w-3 text-muted-foreground" />
                      </a>
                    ) : null}

                    {activeDepositTxHash ? (
                      <a
                        href={`https://celoscan.io/tx/${activeDepositTxHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/50 px-2 py-0.5 font-mono text-[11px] text-foreground/90 transition-colors hover:border-foreground/30 hover:text-foreground"
                      >
                        <span>TX Depósito {shortHex(activeDepositTxHash)}</span>
                        <ExternalLink className="h-3 w-3 text-muted-foreground" />
                      </a>
                    ) : null}

                    {activeReleaseTxHash && activeReleaseTxHash !== activeDepositTxHash ? (
                      <a
                        href={`https://celoscan.io/tx/${activeReleaseTxHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/50 px-2 py-0.5 font-mono text-[11px] text-foreground/90 transition-colors hover:border-foreground/30 hover:text-foreground"
                      >
                        <span>TX Liberación {shortHex(activeReleaseTxHash)}</span>
                        <ExternalLink className="h-3 w-3 text-muted-foreground" />
                      </a>
                    ) : null}

                    {isGatewayRail ? (
                      <span className="text-muted-foreground">
                        Pago confirmado por PSE · ePayco (sin transacción on-chain)
                      </span>
                    ) : !activeEscrowAddress &&
                      !activeDepositTxHash &&
                      !activeReleaseTxHash && (
                        <span className="text-muted-foreground">Confirmando en red…</span>
                      )}
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 p-4 lg:col-span-5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <KeyRound className="h-3.5 w-3.5" />
                      PIN de recepción
                    </span>
                    {activeReceipt.verified && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Verificado
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <div
                      className="flex items-center gap-1.5"
                      aria-label="PIN de recepción de 4 dígitos"
                    >
                      {activeReceipt.pin.split("").map((digit, idx) => (
                        <span
                          key={idx}
                          className="flex h-10 w-9 items-center justify-center rounded-md border border-border bg-background font-mono text-lg font-semibold tabular-nums text-foreground"
                        >
                          {digit}
                        </span>
                      ))}
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleCopyPin(activeReceipt.pin)}
                      className="gap-1.5 text-xs"
                    >
                      {copiedPin ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span>Copiado</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>Copiar PIN</span>
                        </>
                      )}
                    </Button>
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {activeReceipt.verified
                      ? "Entrega confirmada con este PIN."
                      : "Entrega este PIN al recibir tu pedido."}
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {expanded && (
        <form
          onSubmit={handleSubmit}
          className="border-t border-border/70 bg-muted/10 px-4 py-4 sm:px-5"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="vault-recipient"
                className="text-xs font-medium text-muted-foreground"
              >
                Nombre de quien recibe
              </Label>
              <Input
                id="vault-recipient"
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="Ej. Sofía Ramírez"
                required
                maxLength={120}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="vault-phone"
                className="text-xs font-medium text-muted-foreground"
              >
                Celular
              </Label>
              <Input
                id="vault-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+57 300 123 4567"
                required
                maxLength={30}
                className="tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label className="text-xs font-medium text-muted-foreground">
                Franja de entrega
              </Label>
              <div className="grid grid-cols-1 gap-1.5 rounded-lg border border-border/70 bg-background/60 p-1 sm:grid-cols-3">
                {DELIVERY_SLOT_OPTIONS.map((option) => {
                  const active = deliverySlot === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDeliverySlot(option.value)}
                      className={
                        "rounded-md px-3 py-1.5 text-xs transition-colors " +
                        (active
                          ? "bg-foreground font-medium text-background shadow-xs"
                          : "text-muted-foreground hover:bg-muted/40 hover:text-foreground")
                      }
                    >
                      {option.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label
                htmlFor="vault-street"
                className="text-xs font-medium text-muted-foreground"
              >
                Dirección
              </Label>
              <Input
                id="vault-street"
                value={streetAddress}
                onChange={(e) => setStreetAddress(e.target.value)}
                placeholder="Ej. Carrera 13 # 58-42"
                required
                maxLength={250}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="vault-complement"
                className="text-xs font-medium text-muted-foreground"
              >
                Apto / Barrio (opcional)
              </Label>
              <Input
                id="vault-complement"
                value={complement}
                onChange={(e) => setComplement(e.target.value)}
                placeholder="Apto 502 · Chapinero"
                maxLength={120}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor="vault-city"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Ciudad
                </Label>
                <Input
                  id="vault-city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Bogotá"
                  required
                  maxLength={100}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor="vault-dept"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Departamento
                </Label>
                <Input
                  id="vault-dept"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  placeholder="Cundinamarca"
                  required
                  maxLength={100}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label
                htmlFor="vault-notes"
                className="text-xs font-medium text-muted-foreground"
              >
                Indicaciones (opcional)
              </Label>
              <Textarea
                id="vault-notes"
                rows={2}
                value={deliveryNotes}
                onChange={(e) => setDeliveryNotes(e.target.value)}
                placeholder="Ej. Dejar en portería o timbrar en el 502"
                maxLength={600}
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">
              Tus datos solo se comparten al confirmar el pago.
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setExpanded(false)}
                disabled={pending}
              >
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={pending} className="gap-1.5">
                {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                <span>{pending ? "Guardando…" : "Guardar"}</span>
              </Button>
            </div>
          </div>
        </form>
      )}
    </section>
  )
}
