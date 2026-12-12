import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { LoginPanel } from "@/components/auth/login-panel"

function sanitizeNextPath(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null
  const value = raw.trim()
  if (!value.startsWith("/") || value.startsWith("//")) return null
  if (value.includes("\\") || /[\u0000-\u001f]/.test(value)) return null
  try {
    const url = new URL(value, "https://lanark.local")
    if (url.origin !== "https://lanark.local") return null
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; role?: string }>
}) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (user) redirect("/dashboard")

  const sp = await searchParams
  const initialRole =
    sp.role === "shopkeeper" ? "shopkeeper" : ("client" as const)
  const nextPath = sanitizeNextPath(sp.next)

  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center overflow-hidden bg-background">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-grid opacity-30 [mask-image:radial-gradient(ellipse_at_center,oklch(0_0_0_/_0.4),transparent_70%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/2 h-[42rem] w-[42rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent/10 blur-3xl"
      />

      <div className="relative z-10 mx-auto flex w-full max-w-md flex-col gap-8 px-6 py-12">
        <Link
          href="/"
          className="flex items-center gap-2 self-start text-xs uppercase tracking-[0.2em] text-muted-foreground transition hover:text-foreground"
        >
          <span className="h-1 w-6 bg-accent" />
          Lanark
        </Link>

        <div className="flex flex-col gap-3">
          <h1 className="font-serif text-5xl leading-[0.95] tracking-tight text-balance">
            Entra a tu
            <br />
            <span className="italic text-accent">mercado.</span>
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Guarda tus productos, compra a los comercios o administra tu tienda.
            Tu asistente te ayuda a encontrar productos y seguir tus pedidos.
          </p>
        </div>

        <LoginPanel initialRole={initialRole} nextPath={nextPath} />

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Firmar el mensaje confirma que la billetera te pertenece.
          Iniciar sesión no autoriza ningún pago.
        </p>
      </div>
    </main>
  )
}
