import { NextResponse, type NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { createRouteHandlerClient } from '@/lib/supabase/route'
import { productUnitPriceWeiStr } from '@/lib/pricing'
import { evaluateCartQuantity, MAX_CART_LINE_QUANTITY } from '@/domain/value-objects/cart-quantity'
import { resolveEffectiveProductPricing } from '@/domain/value-objects/promotional-pricing'

export const runtime = 'nodejs'

// Persistent wholesale cart backed by carts + cart_items (price snapshot at
// add-time; prices are final, no negotiation). The response shape stays
// {ok, items|item} so existing UI (CardQuantityControl, shopping-list.tsx) works.

const BodyAdd = z.object({
  product_id: z.string().uuid(),
  quantity: z.number().int().min(1).max(MAX_CART_LINE_QUANTITY),
})
const BodyUpdate = z.object({
  id: z.string().uuid(),
  quantity: z.number().int().min(0).max(MAX_CART_LINE_QUANTITY),
})
const BodyDelete = z.object({ id: z.string().uuid() })

const GENERIC = 'No pudimos actualizar tu carrito. Intenta de nuevo.'

interface ProductRow {
  id: string
  price_cents: number
  compare_at_price_cents?: number | null
  discount_percentage?: number | null
  promo_ends_at?: string | null
  currency: string
  price_USDM?: number | string | null
  price_cusd?: number | string | null
  stock: number
  active: boolean
  shopkeeper_id: string | null
}

async function findOpenCartId(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ id?: string; error?: string }> {
  const { data: existing, error: selErr } = await supabase
    .from('carts')
    .select('id')
    .eq('user_id', userId)
    .eq('status', 'open')
    .maybeSingle<{ id: string }>()
  if (selErr) return { error: selErr.message }
  return existing?.id ? { id: existing.id } : {}
}

async function openCartId(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ id?: string; error?: string }> {
  const existing = await findOpenCartId(supabase, userId)
  if (existing.error || existing.id) return existing

  const { data: created, error: insErr } = await supabase
    .from('carts')
    .insert({ user_id: userId, status: 'open' })
    .select('id')
    .single<{ id: string }>()
  if (insErr) return { error: insErr.message }
  return { id: created.id }
}

export async function GET() {
  try {
    const { supabase, createResponse } = await createRouteHandlerClient()
    const { data: userRes, error: authError } = await supabase.auth.getUser()
    const user = userRes.user
    if (authError || !user)
      return createResponse({ ok: true, authenticated: false, items: [] })

    const cart = await findOpenCartId(supabase, user.id)
    if (cart.error) return createResponse({ ok: false, error: GENERIC }, { status: 500 })
    if (!cart.id) return createResponse({ ok: true, authenticated: true, items: [] })

    const { data, error } = await supabase
      .from('cart_items')
      .select(
        '*, products(title, image_url, thumbnail_url, price_cents, currency, stock, active, store_id, shopkeeper_id)',
      )
      .eq('cart_id', cart.id)
      .order('created_at', { ascending: false })

    if (error) return createResponse({ ok: false, error: GENERIC }, { status: 500 })
    return createResponse({ ok: true, authenticated: true, items: data ?? [] })
  } catch {
    return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const parsed = BodyAdd.safeParse(await req.json())
    if (!parsed.success)
      return NextResponse.json({ ok: false, error: 'Producto no válido.' }, { status: 400 })
    const { product_id, quantity } = parsed.data

    const { supabase } = await createRouteHandlerClient()
    const { data: userRes, error: authError } = await supabase.auth.getUser()
    const user = userRes.user
    if (authError || !user)
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle<{ role: string | null }>()
    if (profileError)
      return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    if (profile?.role !== 'client')
      return NextResponse.json({ ok: false, error: 'Solo las cuentas de comprador pueden agregar productos al carrito.' }, { status: 403 })

    // Read the product with select('*') so it works whether the live DB column
    // is named price_USDM or price_cusd.
    const { data: product, error: pErr } = await supabase
      .from('products')
      .select('*')
      .eq('id', product_id)
      .maybeSingle<ProductRow>()
    if (pErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    if (!product || !product.active)
      return NextResponse.json({ ok: false, error: 'Este producto no está disponible.' }, { status: 404 })
    if (product.shopkeeper_id === user.id)
      return NextResponse.json({ ok: false, error: 'No puedes comprar tus propios productos.' }, { status: 403 })
    if (
      !Number.isSafeInteger(product.price_cents) ||
      product.price_cents <= 0 ||
      (product.currency !== 'COP' && product.currency !== 'USD')
    )
      return NextResponse.json({ ok: false, error: 'Este producto no tiene un precio válido.' }, { status: 409 })
    if (product.stock < quantity)
      return NextResponse.json(
        {
          ok: false,
          code: 'insufficient_stock',
          availableStock: Math.max(0, Math.floor(product.stock)),
          error:
            product.stock <= 0
              ? 'Este producto está agotado.'
              : `Solo hay ${product.stock} ${product.stock === 1 ? 'unidad disponible' : 'unidades disponibles'}.`,
        },
        { status: 409 },
      )

    const rawPriceUSDM = product.price_USDM ?? product.price_cusd ?? null
    const effective = resolveEffectiveProductPricing({
      priceCents: product.price_cents,
      compareAtPriceCents: product.compare_at_price_cents,
      discountPercentage: product.discount_percentage,
      promoEndsAt: product.promo_ends_at,
      priceUSDM: rawPriceUSDM,
    })
    let unitWei = '0'
    try {
      unitWei = productUnitPriceWeiStr(
        effective.priceCents,
        product.currency,
        effective.priceUSDM,
      )
    } catch {
      unitWei = '0'
    }
    if (unitWei === '0') {
      return NextResponse.json(
        { ok: false, error: 'Este producto no tiene un precio de liquidación válido.' },
        { status: 409 },
      )
    }

    // All authorization and price checks must finish before creating a cart.
    const cart = await openCartId(supabase, user.id)
    if (cart.error || !cart.id)
      return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })

    // If the item is already in the cart, increase the quantity; otherwise add.
    const { data: existing } = await supabase
      .from('cart_items')
      .select('id, quantity')
      .eq('cart_id', cart.id)
      .eq('product_id', product_id)
      .maybeSingle<{ id: string; quantity: number }>()

    if (existing?.id) {
      const decision = evaluateCartQuantity({
        requested: existing.quantity + quantity,
        availableStock: product.stock,
        mode: 'clamp',
      })
      if (decision.kind !== 'set') {
        return NextResponse.json(
          {
            ok: false,
            code: 'insufficient_stock',
            availableStock: decision.kind === 'rejected' ? decision.availableStock : 0,
            error: 'No hay suficiente stock.',
          },
          { status: 409 },
        )
      }
      const nextQty = decision.quantity
      const nowIso = new Date().toISOString()
      const { data, error } = await supabase
        .from('cart_items')
        .update({
          quantity: nextQty,
          unit_price_cents: effective.priceCents,
          unit_price_USDM_wei: unitWei,
          updated_at: nowIso,
        })
        .eq('id', existing.id)
        .select()
        .single()
      if (error) {
        if (error.message.includes('unit_price_USDM_wei')) {
          const { data: fallbackData, error: fallbackErr } = await supabase
            .from('cart_items')
            .update({
              quantity: nextQty,
              unit_price_cents: effective.priceCents,
              unit_price_cusd_wei: unitWei,
              updated_at: nowIso,
            })
            .eq('id', existing.id)
            .select()
            .single()
          if (fallbackErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
          return NextResponse.json({
            ok: true,
            item: fallbackData,
            availableStock: decision.availableStock,
            clamped: decision.clamped,
          })
        }
        return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
      }
      return NextResponse.json({
        ok: true,
        item: data,
        availableStock: decision.availableStock,
        clamped: decision.clamped,
      })
    }

    const baseInsert = {
      cart_id: cart.id,
      product_id,
      shopkeeper_id: product.shopkeeper_id,
      quantity,
      unit_price_cents: effective.priceCents,
      currency: product.currency,
    }

    const { data, error } = await supabase
      .from('cart_items')
      .insert({
        ...baseInsert,
        unit_price_USDM_wei: unitWei,
      })
      .select()
      .single()
    if (error) {
      if (error.message.includes('unit_price_USDM_wei')) {
        const { data: fallbackData, error: fallbackErr } = await supabase
          .from('cart_items')
          .insert({
            ...baseInsert,
            unit_price_cusd_wei: unitWei,
          })
          .select()
          .single()
        if (fallbackErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
        return NextResponse.json({ ok: true, item: fallbackData })
      }
      return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    }
      return NextResponse.json({
        ok: true,
        item: data,
        availableStock: product.stock,
      })
  } catch {
    return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
  }
}

export async function PUT(req: NextRequest) {
  try {
    const parsed = BodyUpdate.safeParse(await req.json())
    if (!parsed.success)
      return NextResponse.json({ ok: false, error: 'Cantidad no válida.' }, { status: 400 })
    const { id, quantity } = parsed.data

    const { supabase } = await createRouteHandlerClient()
    const { data: userRes, error: authError } = await supabase.auth.getUser()
    const user = userRes.user
    if (authError || !user)
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

    if (quantity === 0) {
      const { error: delErr } = await supabase.from('cart_items').delete().eq('id', id)
      if (delErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
      return NextResponse.json({ ok: true, removed: true })
    }

    // Fetch existing cart line (RLS scopes to caller's cart) to validate against live product stock.
    const { data: currentItem, error: itemErr } = await supabase
      .from('cart_items')
      .select('id, product_id')
      .eq('id', id)
      .maybeSingle<{ id: string; product_id: string }>()
    if (itemErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    if (!currentItem) {
      return NextResponse.json({ ok: false, error: 'Producto no encontrado en tu carrito.' }, { status: 404 })
    }

    const { data: product, error: prodErr } = await supabase
      .from('products')
      .select('*')
      .eq('id', currentItem.product_id)
      .maybeSingle<ProductRow>()
    if (prodErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    if (!product || !product.active) {
      return NextResponse.json(
        {
          ok: false,
          code: 'product_unavailable',
          availableStock: 0,
          error: 'Este producto ya no está disponible.',
        },
        { status: 409 },
      )
    }

    const decision = evaluateCartQuantity({
      requested: quantity,
      availableStock: product.stock,
      mode: 'strict',
    })
    if (decision.kind === 'rejected') {
      const msg =
        decision.reason === 'out_of_stock'
          ? 'Este producto está agotado.'
          : `Solo hay ${decision.availableStock} ${decision.availableStock === 1 ? 'unidad disponible' : 'unidades disponibles'}.`
      return NextResponse.json(
        {
          ok: false,
          code: 'insufficient_stock',
          availableStock: decision.availableStock,
          error: msg,
        },
        { status: 409 },
      )
    }

    const rawPriceUSDM = product.price_USDM ?? product.price_cusd ?? null
    const effective = resolveEffectiveProductPricing({
      priceCents: product.price_cents,
      compareAtPriceCents: product.compare_at_price_cents,
      discountPercentage: product.discount_percentage,
      promoEndsAt: product.promo_ends_at,
      priceUSDM: rawPriceUSDM,
    })
    let unitWei = '0'
    try {
      unitWei = productUnitPriceWeiStr(effective.priceCents, product.currency, effective.priceUSDM)
    } catch {
      unitWei = '0'
    }
    if (unitWei === '0') {
      return NextResponse.json(
        { ok: false, error: 'Este producto no tiene un precio de liquidación válido.' },
        { status: 409 },
      )
    }

    const nowIso = new Date().toISOString()
    const { data, error } = await supabase
      .from('cart_items')
      .update({
        quantity: decision.kind === 'set' ? decision.quantity : quantity,
        unit_price_cents: effective.priceCents,
        unit_price_USDM_wei: unitWei,
        updated_at: nowIso,
      })
      .eq('id', id)
      .select()
      .single()
    if (error) {
      if (error.message.includes('unit_price_USDM_wei')) {
        const { data: fallbackData, error: fallbackErr } = await supabase
          .from('cart_items')
          .update({
            quantity: decision.kind === 'set' ? decision.quantity : quantity,
            unit_price_cents: effective.priceCents,
            unit_price_cusd_wei: unitWei,
            updated_at: nowIso,
          })
          .eq('id', id)
          .select()
          .single()
        if (fallbackErr) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
        return NextResponse.json({
          ok: true,
          item: fallbackData,
          availableStock: product.stock,
        })
      }
      return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    }
    return NextResponse.json({ ok: true, item: data, availableStock: product.stock })
  } catch {
    return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const parsed = BodyDelete.safeParse(await req.json())
    if (!parsed.success)
      return NextResponse.json({ ok: false, error: 'Solicitud no válida.' }, { status: 400 })
    const { id } = parsed.data

    const { supabase } = await createRouteHandlerClient()
    const { data: userRes } = await supabase.auth.getUser()
    const user = userRes.user
    if (!user)
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

    const { error } = await supabase.from('cart_items').delete().eq('id', id)
    if (error) return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ ok: false, error: GENERIC }, { status: 500 })
  }
}
