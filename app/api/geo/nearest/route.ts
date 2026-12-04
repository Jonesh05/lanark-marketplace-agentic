import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import {
  getLocationAdapter,
  toMunicipalitySummaries,
} from "@/infrastructure/adapters/location"
import { COLOMBIA_BOUNDING_BOX, hasAtMostDecimals } from "@/lib/location/geo-math"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// "Usar mi ubicación": the BROWSER rounds its position to 2 decimals (about
// 1 km) and posts it here; we answer with the nearest municipality.
//
// PRIVACY (shopper coordinates):
//  - never logged: this handler has no console/Sentry calls on purpose;
//  - never stored: nothing is written anywhere and the response is no-store;
//  - never more precise than 2 decimals: more precise input is rejected, so a
//    buggy client cannot make the server hold an exact position.

const NO_STORE = { "Cache-Control": "no-store" }
const PRECISION_MESSAGE = "coordinate must be rounded to 2 decimals"

const Body = z
  .object({
    latitude: z
      .number()
      .min(COLOMBIA_BOUNDING_BOX.south)
      .max(COLOMBIA_BOUNDING_BOX.north)
      .refine((value) => hasAtMostDecimals(value, 2), { message: PRECISION_MESSAGE }),
    longitude: z
      .number()
      .min(COLOMBIA_BOUNDING_BOX.west)
      .max(COLOMBIA_BOUNDING_BOX.east)
      .refine((value) => hasAtMostDecimals(value, 2), { message: PRECISION_MESSAGE }),
  })
  .strict()

function reject(error: string, message: string, status: number) {
  return NextResponse.json({ ok: false, error, message }, { status, headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  let payload: unknown
  try {
    payload = await request.json()
  } catch (err) {
    if (err instanceof Error) {
      return reject("invalid_body", "El cuerpo debe ser JSON.", 400)
    }
    throw err
  }

  const parsed = Body.safeParse(payload)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (issue?.code === "too_small" || issue?.code === "too_big") {
      return reject(
        "outside_coverage",
        "La ubicación está fuera de Colombia. Elige tu municipio en la lista.",
        422,
      )
    }
    if (issue?.message === PRECISION_MESSAGE) {
      return reject("too_precise", "Las coordenadas deben venir redondeadas a 2 decimales.", 400)
    }
    return reject("invalid_coordinates", "Coordenadas no válidas.", 400)
  }

  const port = getLocationAdapter()
  const nearest = await port.nearestMunicipality(parsed.data)
  if (!nearest) {
    return reject("not_found", "No encontramos un municipio cercano.", 404)
  }
  const [municipality] = await toMunicipalitySummaries(port, [nearest.municipality])
  return NextResponse.json(
    {
      ok: true,
      municipality,
      // One decimal is plenty for "about N km away" and adds nothing precise.
      distanceKm: Math.round(nearest.distanceKm * 10) / 10,
    },
    { headers: NO_STORE },
  )
}
