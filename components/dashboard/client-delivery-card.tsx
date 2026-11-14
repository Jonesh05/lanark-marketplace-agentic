"use client"

import React, { useEffect, useState, useTransition } from "react"
import { toast } from "sonner"
import {
  MapPin,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Phone,
  Loader2,
  CheckCircle2,
  KeyRound,
  ExternalLink,
  Copy,
  Check,
  Clock,
  BellRing,
  Receipt,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  saveDeliveryVaultProfile,
  getClientReceptionCode,
  type ClientReceptionReceipt,
  type DeliverySlotKind,
} from "@/app/actions/vault"
import type { Profile } from "@/lib/types"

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
}

const DELIVERY_SLOTS: DeliverySlotKind[] = [
  "EXPRESS 30-45 MIN",
  "FRANJA AM 8-12",
  "FRANJA PM 2-6",
]

function formatDeliverySlot(slot?: string | null): DeliverySlotKind {
  if (slot === "FRANJA AM" || slot === "FRANJA AM 8-12") return "FRANJA AM 8-12"
  if (slot === "FRANJA PM" || slot === "FRANJA PM 2-6") return "FRANJA PM 2-6"
  return "EXPRESS 30-45 MIN"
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
}: {
  profile: ClientProfileWithDelivery | null
  orderId?: string
  orders?: ClientDeliveryOrderSummary[]
}) {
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
    ? `Dirección protegida · ${savedAddressLabel}`
    : hasAddress
      ? "Dirección protegida · Dirección guardada ✓"
      : "Sin dirección registrada"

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
    matchedOrder?.release_tx_hash ??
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
        toast.success("Código PIN de 4 dígitos copiado")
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
      toast.success("Datos de entrega guardados de forma segura")
    })
  }

  const effectiveMaskedPhone =
    activeReceipt?.maskedPhone ?? savedPhoneLabel ?? "+57 *** ** 40"
  const effectiveSlot = formatDeliverySlot(activeReceipt?.deliverySlot ?? savedSlot)

  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card/40">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/40 bg-accent/10 text-accent">
            <MapPin className="h-5 w-5" />
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-serif text-base font-medium text-foreground">
                Domicilio, Recibo Confirmado & PIN de Recepción
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-emerald-400">
                <ShieldCheck className="h-2.5 w-2.5" /> Bóveda Privada AES-256
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-accent">
                <Clock className="h-2.5 w-2.5" /> {effectiveSlot}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-muted-foreground">
              <span className={hasAddress ? "text-foreground" : "text-muted-foreground"}>
                {addressSummary}
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Phone className="h-3 w-3 text-accent" />
                {effectiveMaskedPhone}
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <BellRing className="h-3 w-3" />
                {activeReceipt?.notificationStatus ?? "Notificaciones activas a tu número +57"}
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground/80">
              Tu dirección se guarda cifrada y solo se comparte con el comercio cuando tu pedido tiene pago asegurado en Celo.
            </span>
          </div>
        </div>

        <Button
          type="button"
          variant={hasAddress ? "outline" : "default"}
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          className="gap-1.5 font-mono text-xs"
        >
          <span>{expanded ? "Cerrar" : hasAddress ? "Actualizar domicilio" : "Registrar domicilio"}</span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </Button>
      </div>

      {/* Confirmed Order Receipt + 4-Digit Reception PIN Handshake */}
      <div className="border-t border-border/60 bg-muted/5 px-5 py-4">
        {loadingReceipt ? (
          <div className="flex items-center gap-2 py-2 font-mono text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            <span>Sincronizando recibo confirmado y código PIN de recepción…</span>
          </div>
        ) : activeReceipt ? (
          <div className="flex flex-col gap-3.5">
            {receipts.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                  Pedidos activos:
                </span>
                {receipts.map((r) => (
                  <button
                    key={r.orderId}
                    type="button"
                    onClick={() => setSelectedOrderId(r.orderId)}
                    className={
                      "rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition " +
                      (r.orderId === activeReceipt.orderId
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-border/60 bg-card/50 text-muted-foreground hover:text-foreground")
                    }
                  >
                    {r.purchaseRef ?? r.orderId.slice(0, 8)}
                  </button>
                ))}
              </div>
            )}

            <div className="grid gap-4 lg:grid-cols-12">
              {/* Left: Confirmed Order Receipt & Dynamic Celoscan Links */}
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-border/60 bg-card/50 p-4 lg:col-span-7">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Receipt className="h-3.5 w-3.5 text-accent" />
                      <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                        Recibo de Pedido Confirmado
                      </span>
                      <span className="rounded border border-border/60 bg-muted/30 px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                        {activeOrderRef ?? `#${activeReceipt.orderId.slice(0, 8)}`}
                      </span>
                    </div>
                    <span className="font-serif text-base font-medium text-foreground">
                      {activeReceipt.productTitle ?? "Pedido con Garantía On-Chain"}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-accent">
                      {formatDeliverySlot(activeReceipt.deliverySlot)}
                    </span>
                    <span
                      className={
                        "rounded border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest " +
                        (activeReceipt.verified || activeReceipt.fulfillmentStatus === "delivered"
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                          : "border-amber-500/40 bg-amber-500/10 text-amber-400")
                      }
                    >
                      {activeReceipt.verified || activeReceipt.fulfillmentStatus === "delivered"
                        ? "Entregado ✓"
                        : activeReceipt.fulfillmentStatus === "dispatched"
                          ? "En camino"
                          : "Pago asegurado"}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 font-mono text-xs">
                  <div>
                    <span className="text-muted-foreground">Total garantizado: </span>
                    <strong className="text-foreground">{activeReceipt.amountUsdm} USDm</strong>
                    <span className="ml-1 text-muted-foreground">({activeReceipt.amountCopm})</span>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    Aviso SMS/WA: <strong className="text-foreground">{activeReceipt.maskedPhone}</strong>
                  </span>
                </div>

                {/* Dynamic Celoscan TX / Contract links */}
                <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-2.5 font-mono text-[11px]">
                  <span className="text-[10px] uppercase tracking-widest text-muted-foreground">
                    Verificación Celoscan:
                  </span>
                  {activeEscrowAddress ? (
                    <a
                      href={`https://celoscan.io/address/${activeEscrowAddress}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/20 px-2 py-0.5 text-accent hover:border-accent/50 hover:underline"
                    >
                      <span>Contrato {shortHex(activeEscrowAddress)}</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : null}

                  {activeDepositTxHash ? (
                    <a
                      href={`https://celoscan.io/tx/${activeDepositTxHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/20 px-2 py-0.5 text-accent hover:border-accent/50 hover:underline"
                    >
                      <span>TX Depósito {shortHex(activeDepositTxHash)}</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : null}

                  {activeReleaseTxHash && activeReleaseTxHash !== activeDepositTxHash ? (
                    <a
                      href={`https://celoscan.io/tx/${activeReleaseTxHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-400 hover:underline"
                    >
                      <span>TX Liberación {shortHex(activeReleaseTxHash)}</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : null}

                  {!activeEscrowAddress &&
                    !activeDepositTxHash &&
                    !activeReleaseTxHash && (
                      <span className="text-muted-foreground">
                        Hash de transacción en proceso de indexación
                      </span>
                    )}
                </div>
              </div>

              {/* Right: 4-Digit Reception PIN Card */}
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-accent/40 bg-accent/5 p-4 lg:col-span-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-accent">
                    <KeyRound className="h-3.5 w-3.5" />
                    Código de Recepción (PIN)
                  </span>
                  {activeReceipt.verified ? (
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" /> Verificado
                    </span>
                  ) : (
                    <span className="rounded bg-card/80 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                      4 dígitos
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div
                    className="flex items-center gap-2"
                    aria-label="Código PIN de recepción de 4 dígitos"
                  >
                    {activeReceipt.pin.split("").map((digit, idx) => (
                      <span
                        key={idx}
                        className="flex h-11 w-10 items-center justify-center rounded-lg border border-accent/50 bg-card font-mono text-xl font-semibold text-foreground shadow-sm"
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
                    className="h-9 gap-1.5 font-mono text-xs"
                  >
                    {copiedPin ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        <span>Copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-accent" />
                        <span>Copiar PIN</span>
                      </>
                    )}
                  </Button>
                </div>

                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {activeReceipt.verified
                    ? "Tu entrega fue validada con este PIN y el pago en garantía quedó habilitado para liberación al comercio."
                    : "Entrega este código de 4 dígitos únicamente al domiciliario cuando recibas tu pedido en mano."}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-accent" />
              <span>
                Cuando confirmes y asegures el pago de un pedido en Celo, aquí aparecerá tu recibo con enlaces a Celoscan y tu <strong>Código de Recepción (PIN de 4 dígitos)</strong>.
              </span>
            </div>
            <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              Franja preferida: {effectiveSlot}
            </span>
          </div>
        )}
      </div>

      {expanded && (
        <form
          onSubmit={handleSubmit}
          className="border-t border-border/60 bg-muted/10 px-5 py-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vault-recipient" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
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
              <Label htmlFor="vault-phone" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Teléfono celular (WhatsApp / Llamadas)
              </Label>
              <Input
                id="vault-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+57 300 123 4567"
                required
                maxLength={30}
                className="font-mono"
              />
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Franja de entrega preferida
              </Label>
              <div className="grid grid-cols-3 gap-2">
                {DELIVERY_SLOTS.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => setDeliverySlot(slot)}
                    className={
                      "rounded-lg border px-3 py-2 font-mono text-[11px] uppercase tracking-wider transition " +
                      (deliverySlot === slot
                        ? "border-accent bg-accent/15 text-accent font-medium"
                        : "border-border/60 bg-card/50 text-muted-foreground hover:text-foreground")
                    }
                  >
                    {slot}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="vault-street" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Dirección principal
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
              <Label htmlFor="vault-complement" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Apartamento / Interior / Barrio (Opcional)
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
                <Label htmlFor="vault-city" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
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
                <Label htmlFor="vault-dept" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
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
              <Label htmlFor="vault-notes" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Indicaciones para el domiciliario (Opcional)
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
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Cifrado AES-256-GCM · Cero exposición pública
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
                <span>{pending ? "Guardando…" : "Guardar dirección segura"}</span>
              </Button>
            </div>
          </div>
        </form>
      )}
    </section>
  )
}

