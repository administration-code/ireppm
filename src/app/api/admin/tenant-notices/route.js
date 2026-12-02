import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { createNotice, noticeProgress, noticeRecipients, retryNotice, sendNoticeBatch } from "@/lib/tenant-broadcast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Staff: "Notice to Tenants".
//   POST { action: "preview", scope }                 → recipients + who's left out
//   POST { action: "create", subject, body, scope }   → saves the notice and its recipient list (nothing sent)
//   POST { action: "send", id }                       → sends the next batch; call until done
//   POST { action: "retry", id }                      → re-queues failed copies
//   POST { action: "status", id }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const input = await request.json().catch(() => ({}));
  let out;
  if (input.action === "preview") out = await noticeRecipients(sb, input.scope || {});
  else if (input.action === "create") out = await createNotice(sb, staff, input);
  else if (input.action === "send") out = await sendNoticeBatch(sb, String(input.id || ""));
  else if (input.action === "retry") out = await retryNotice(sb, String(input.id || ""));
  else if (input.action === "status") out = await noticeProgress(sb, String(input.id || ""));
  else out = { error: "Unknown action." };
  return NextResponse.json(out, { status: out?.error ? 400 : 200 });
}
