"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import {
  commitCatalogImportUseCase,
  previewCatalogImportUseCase,
} from "@/application/catalog/import-catalog"
import type { CatalogCommitResult, CatalogPreviewResult } from "@/lib/catalog-import/types"

/**
 * Dry run: says, for every row, whether it would create a product, update
 * one of the caller's products, or be refused. Writes nothing.
 */
export async function previewCatalogImport(rows: unknown): Promise<CatalogPreviewResult> {
  return previewCatalogImportUseCase({
    getSupabase: createClient,
    rows,
  })
}

/**
 * Writes every row in one upsert statement, so the import saves all of them
 * or none. Refuses the whole request when any row fails validation.
 */
export async function commitCatalogImport(rows: unknown): Promise<CatalogCommitResult> {
  return commitCatalogImportUseCase({
    getSupabase: createClient,
    rows,
    onCommitted: () => {
      revalidatePath("/")
      revalidatePath("/dashboard")
    },
  })
}
