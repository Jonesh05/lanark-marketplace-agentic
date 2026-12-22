"use server"

import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import type { Role } from "@/lib/types"

const SelfAssignableRoleSchema = z.enum(["client", "shopkeeper"])

export async function signOut() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect("/")
}

export async function setRole(role: Role) {
  const parsedRole = SelfAssignableRoleSchema.safeParse(role)
  if (!parsedRole.success) {
    return { ok: false as const, error: "Invalid role selection" }
  }
  const safeRole = parsedRole.data

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  // Role-lock: a profile's role is set once (at wallet sign-in / first choice).
  // Do not let an authenticated client silently self-upgrade to shopkeeper by
  // calling this action directly. If a role is already on file, keep it.
  const { data: existing } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()

  if (existing?.role && existing.role !== safeRole) {
    return { ok: false as const, error: "Role change forbidden" }
  }

  await supabase
    .from("profiles")
    .update({ role: safeRole, is_guest: false })
    .eq("id", user.id)

  revalidatePath("/dashboard")
  revalidatePath("/")
  redirect("/dashboard")
}
