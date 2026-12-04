"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"
import { LocationPickerShell } from "@/components/location/location-picker-shell"
import { MunicipalityPicker } from "@/components/location/municipality-picker"
import type { MunicipalitySummary } from "@/lib/location/types"

/**
 * Store location inputs for the merchant profile / onboarding forms.
 *
 * Renders two grid cells (country, city) and submits these form fields:
 *  - `country`
 *  - Colombia: `department_code`, `municipality_code` (DANE DIVIPOLA) and
 *    `city` (the official display name). The server re-validates the codes.
 *  - Mexico / Peru (no official dataset wired yet): `city` from the existing
 *    short list, or `custom_city` free text, exactly as before.
 *
 * Nothing is pre-filled that the merchant did not choose.
 */

export interface StoreLocationFieldsProps {
  defaultCountry: string
  /** Municipality already on file for the store, if it resolves to one. */
  defaultMunicipality: MunicipalitySummary | null
  /** City text on file (may be legacy free text). Empty when none. */
  defaultCity: string
  /** Short lists for the countries without an official dataset. */
  staticCities: ReadonlyArray<{ country: string; city: string }>
}

const DATASET_COUNTRY = "CO"
const FIELD_CLASS =
  "rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
const LABEL_CLASS = "font-mono text-xs text-foreground"
const REQUIRED_MESSAGE = "Selecciona el departamento y el municipio de tu comercio."

export function StoreLocationFields({
  defaultCountry,
  defaultMunicipality,
  defaultCity,
  staticCities,
}: StoreLocationFieldsProps): React.JSX.Element {
  const [country, setCountry] = React.useState<string>(defaultCountry)
  const [municipality, setMunicipality] = React.useState<MunicipalitySummary | null>(
    defaultMunicipality,
  )
  const [isPickerOpen, setIsPickerOpen] = React.useState<boolean>(false)
  const guardRef = React.useRef<HTMLInputElement | null>(null)

  // The guard input makes the browser block submit until a municipality is
  // chosen; clear its custom message as soon as one is.
  React.useEffect(() => {
    guardRef.current?.setCustomValidity("")
  }, [municipality, country])

  const countryCities = staticCities.filter((item) => item.country === country)
  const storedCityForCountry = country === defaultCountry ? defaultCity : ""
  const isPresetCity = countryCities.some(
    (item) => item.city.toLowerCase() === storedCityForCountry.toLowerCase(),
  )
  // Legacy text that did not resolve to an official municipality.
  const unresolvedLegacyCity =
    country === DATASET_COUNTRY &&
    defaultCountry === DATASET_COUNTRY &&
    defaultMunicipality === null &&
    defaultCity.length > 0
      ? defaultCity
      : null

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="store-country" className={LABEL_CLASS}>
          País *
        </label>
        <select
          id="store-country"
          name="country"
          required
          value={country}
          onChange={(event) => setCountry(event.target.value)}
          className={FIELD_CLASS}
        >
          <option value="CO">Colombia</option>
          <option value="MX">México</option>
          <option value="PE">Perú</option>
        </select>
      </div>

      {country === DATASET_COUNTRY ? (
        <div className="relative flex flex-col gap-1.5">
          <span id="store-municipality-label" className={LABEL_CLASS}>
            Departamento y municipio *
          </span>
          <LocationPickerShell
            open={isPickerOpen}
            onOpenChange={setIsPickerOpen}
            title="Ubicación del comercio"
            description="Elige el departamento y el municipio donde atiende tu comercio."
            trigger={
              <button
                type="button"
                aria-labelledby="store-municipality-label"
                className={`${FIELD_CLASS} flex w-full items-center justify-between gap-2 text-left`}
              >
                {municipality ? (
                  <span className="min-w-0 truncate">
                    {municipality.departmentName !== municipality.name
                      ? `${municipality.name}, ${municipality.departmentName}`
                      : municipality.name}
                  </span>
                ) : (
                  <span className="min-w-0 truncate text-muted-foreground">
                    Selecciona departamento y municipio
                  </span>
                )}
                <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            }
          >
            <MunicipalityPicker
              selectedCode={municipality?.code ?? null}
              searchPlaceholder="Busca el municipio de tu comercio"
              onSelect={(choice) => {
                setMunicipality(choice)
                setIsPickerOpen(false)
              }}
            />
          </LocationPickerShell>

          <input type="hidden" name="department_code" value={municipality?.departmentCode ?? ""} />
          <input type="hidden" name="municipality_code" value={municipality?.code ?? ""} />
          <input type="hidden" name="city" value={municipality?.name ?? ""} />
          {/* Not submitted (no name): only makes the browser require a choice. */}
          <input
            ref={guardRef}
            tabIndex={-1}
            aria-hidden="true"
            required
            value={municipality?.code ?? ""}
            onChange={() => undefined}
            onInvalid={(event) => event.currentTarget.setCustomValidity(REQUIRED_MESSAGE)}
            className="pointer-events-none absolute bottom-0 left-3 h-px w-px opacity-0"
          />

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {unresolvedLegacyCity
              ? `Antes registraste "${unresolvedLegacyCity}". Elige el municipio oficial para que los compradores cercanos te encuentren.`
              : "Lista oficial de municipios de Colombia (DANE)."}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="store-city" className={LABEL_CLASS}>
            Ciudad / Municipio *
          </label>
          <select
            id="store-city"
            key={country}
            name="city"
            defaultValue={storedCityForCountry}
            className={FIELD_CLASS}
          >
            <option value="">Selecciona una ciudad</option>
            {!isPresetCity && storedCityForCountry.length > 0 && (
              <option value={storedCityForCountry}>{storedCityForCountry}</option>
            )}
            {countryCities.map((item) => (
              <option key={`${item.country}-${item.city}`} value={item.city}>
                {item.city}
              </option>
            ))}
          </select>
          <input
            type="text"
            name="custom_city"
            maxLength={80}
            placeholder="¿Otra ciudad o municipio? Escríbela aquí (opcional)"
            className="mt-1 rounded-lg border border-border/60 bg-background/70 px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>
      )}
    </>
  )
}
