import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { RESOURCE_BLOCKS, RESOURCE_KEYS } from "@/lib/resources-content";

// The Resources page's blocks, with staff edits (site_content, 0137) over the defaults.
export async function resourceBlocks() {
  let saved = {};
  try {
    const { data, error } = await getSupabaseAdmin().from("site_content").select("key, body").in("key", RESOURCE_KEYS);
    if (!error) saved = Object.fromEntries((data || []).filter((r) => String(r.body || "").trim()).map((r) => [r.key, r.body]));
  } catch {
    saved = {};
  }
  return Object.fromEntries(RESOURCE_BLOCKS.map((b) => [b.key, { ...b, text: saved[b.key] || b.text, edited: Boolean(saved[b.key]) }]));
}
