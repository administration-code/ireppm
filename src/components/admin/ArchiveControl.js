"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";

// Archive / Reinstate a landlord (with their properties) or a single property (0114).
export default function ArchiveControl({ kind, id, name }) {
  const [st, setSt] = useState(null); // { archived, at, ready }
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      const sb = getBrowserClient();
      const { data, error } =
        kind === "owner"
          ? await sb.from("owners").select("archived_at").eq("id", id).maybeSingle()
          : await sb.from("properties").select("archived, archived_at").eq("id", id).maybeSingle();
      if (error) return setSt({ ready: false });
      setSt({ ready: true, archived: kind === "owner" ? Boolean(data?.archived_at) : Boolean(data?.archived), at: data?.archived_at || null });
    })();
  }, [kind, id]);

  if (!st) return null;
  if (!st.ready) return <p className="small">Run migration 0114 to archive {kind === "owner" ? "landlords" : "properties"}.</p>;

  async function go(archive) {
    const what = kind === "owner" ? `${name || "this landlord"} and all their properties` : name || "this property";
    const ask = archive
      ? `Archive ${what}? They'll be hidden from the working lists and won't get any emails from the portal (tenants there too). Nothing is deleted, and you can reinstate from the Archived page.`
      : `Reinstate ${what}? They'll be back in the lists and will get emails again.`;
    if (!window.confirm(ask)) return;
    setBusy(true);
    const { data } = await getBrowserClient().auth.getSession();
    const res = await fetch("/api/admin/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
      body: JSON.stringify({ kind, id, archive }),
    }).catch(() => null);
    const out = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return setMsg(out.error || "That didn't save. Try again.");
    window.location.reload();
  }

  return st.archived ? (
    <div className="warnbox stack" style={{ gap: 6 }}>
      <span>
        <b>Archived</b>
        {st.at ? ` on ${shortDate(String(st.at).slice(0, 10))}` : ""}. Hidden from the working lists, and no portal emails go out
        {kind === "owner" ? " to this landlord or the tenants at their properties" : " to the tenants here"}.
      </span>
      <div className="req-actions">
        <button type="button" className="btn ghost sm" onClick={() => go(false)} disabled={busy}>
          Reinstate
        </button>
      </div>
      {msg ? <span className="small err">{msg}</span> : null}
    </div>
  ) : (
    <div className="req-actions" style={{ alignItems: "center" }}>
      <button type="button" className="link-btn small danger" onClick={() => go(true)} disabled={busy}>
        {kind === "owner" ? "Archive Landlord" : "Archive Property"}
      </button>
      {msg ? <span className="small err">{msg}</span> : null}
    </div>
  );
}
