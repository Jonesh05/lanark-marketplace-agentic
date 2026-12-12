"use client"

import { useState } from "react"
import { HumanGate } from "@/components/auth/human-gate"
import { WalletSignIn } from "@/components/auth/wallet-sign-in"
import type { Role } from "@/lib/types"
import { cn } from "@/lib/utils"

export function LoginPanel({
  initialRole,
  nextPath = null,
}: {
  initialRole: Role
  nextPath?: string | null
}) {
  const [role, setRole] = useState<Role>(initialRole)
  const [humanReady, setHumanReady] = useState(false)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          Paso 1 — elige tu perfil
        </span>
        <div
          role="radiogroup"
          aria-label="Ingresar como"
          className="grid grid-cols-2 gap-2 rounded-xl border border-border/60 bg-card/40 p-1"
        >
          {(
            [
              { v: "client", label: "Voy a comprar" },
              { v: "shopkeeper", label: "Soy comercio" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.v}
              type="button"
              role="radio"
              aria-checked={role === opt.v}
              onClick={() => setRole(opt.v)}
              className={cn(
                "rounded-lg px-3 py-2 text-xs font-medium transition",
                role === opt.v
                  ? "bg-foreground text-background shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          Paso 2 — verificación humana
        </span>
        <HumanGate
          requireKyc={false}
          compact
          onVerified={(st) => {
            if (st.humanChecked) setHumanReady(true)
          }}
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          Paso 3 — ingresa con tu correo o Google
        </span>
        <div
          className={cn(
            "transition-opacity",
            !humanReady && "pointer-events-none opacity-55",
          )}
        >
          <WalletSignIn role={role} nextPath={nextPath} />
        </div>
        {!humanReady && (
          <p className="text-[11px] text-amber-300/90">
            Completa la verificación humana rápida arriba para evitar cuentas
            automatizadas y habilitar el ingreso.
          </p>
        )}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Ingresa con tu correo electrónico o cuenta de Google. Tu perfil queda
          guardado de forma segura desde el primer ingreso para proteger tus
          compras o tu tienda.
        </p>
      </div>
    </div>
  )
}
