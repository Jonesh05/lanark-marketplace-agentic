"use client"

import * as React from "react"
import { Upload } from "lucide-react"
import { StoreBrandLogo } from "@/components/store/store-brand-logo"
import { StoreImage } from "@/components/store/store-image"

export function StoreLogoField({
  storeName,
  initialValue = "",
  label = "Logo del Comercio",
  fieldName = "logo_url",
  kind = "logo",
  placeholder = "https://tu-cdn.com/logo.png",
}: {
  storeName: string
  initialValue?: string | null
  label?: string
  fieldName?: "logo_url" | "banner_url"
  kind?: "logo" | "banner"
  placeholder?: string
}) {
  const [value, setValue] = React.useState(initialValue ?? "")
  const [showUrlInput, setShowUrlInput] = React.useState(false)
  const [uploading, setUploading] = React.useState(false)
  const [uploadError, setUploadError] = React.useState<string | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)

  async function handleFileSelect(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return

    setUploadError(null)
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setUploadError("Solo imágenes PNG, JPG o WebP (máx. 2 MB).")
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setUploadError("La imagen supera 2 MB. Comprímela antes de subirla.")
      return
    }

    setUploading(true)
    try {
      const formData = new FormData()
      formData.append("kind", kind)
      formData.append("file", file)

      const res = await fetch("/api/store/upload", {
        method: "POST",
        credentials: "same-origin",
        body: formData,
      })
      const json = (await res.json()) as {
        ok?: boolean
        url?: string
        error?: string
      }
      if (!res.ok || !json.ok || !json.url) {
        setUploadError(json.error ?? "No pudimos subir la imagen.")
        return
      }
      setValue(json.url)
    } catch {
      setUploadError("Error de conexión al subir la imagen.")
    } finally {
      setUploading(false)
    }
  }

  const guidance =
    kind === "logo"
      ? "Formato cuadrado recomendado (1:1, mín. 256×256 px · máx. 2 MB)"
      : "Formato horizontal (16:5 · máx. 2 MB)"

  return (
    <div className="flex flex-col gap-2.5 sm:col-span-2">
      <label className="font-mono text-xs text-foreground">{label}</label>
      <div className="flex flex-wrap items-start gap-4">
        {kind === "logo" ? (
          <StoreBrandLogo
            name={storeName || "LANARK"}
            logoUrl={value || null}
            size="lg"
          />
        ) : (
          <div className="relative h-20 w-36 shrink-0 overflow-hidden rounded-xl bg-muted/30 ring-1 ring-border/60">
            <StoreImage
              src={value || null}
              alt={`Portada de ${storeName || "la tienda"}`}
              fallback={
                <div className="flex h-full w-full items-center justify-center px-2 text-center font-mono text-[10px] text-muted-foreground">
                  Sin portada
                </div>
              }
              className="h-full w-full object-cover"
            />
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleFileSelect}
              className="sr-only"
              tabIndex={-1}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-foreground px-3.5 py-2 text-xs font-semibold text-background transition-colors hover:bg-foreground/90 disabled:opacity-50"
            >
              <Upload aria-hidden className="h-3.5 w-3.5" />
              {uploading
                ? "Subiendo…"
                : kind === "logo"
                  ? "Subir logo"
                  : "Subir portada"}
            </button>

            {value.trim().length > 0 && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => setValue("")}
                className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                Quitar
              </button>
            )}
          </div>

          <p className="text-xs text-muted-foreground">{guidance}</p>

          <button
            type="button"
            onClick={() => setShowUrlInput((prev) => !prev)}
            className="self-start text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            {showUrlInput ? "Ocultar enlace de imagen" : "o pegar enlace de imagen"}
          </button>

          {showUrlInput ? (
            <input
              type="text"
              name={fieldName}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={placeholder}
              className="w-full rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-accent"
            />
          ) : (
            <input type="hidden" name={fieldName} value={value} />
          )}

          {uploadError && (
            <p className="text-xs text-destructive">{uploadError}</p>
          )}
        </div>
      </div>
    </div>
  )
}
