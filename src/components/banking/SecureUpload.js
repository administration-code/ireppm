"use client";

import { useState } from "react";
import { getBrowserClient } from "@/lib/supabase";

const EXT_TYPE = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", webp: "image/webp" };
const typeOf = (f) => (f.type && f.type !== "application/octet-stream" ? f.type : EXT_TYPE[String(f.name).split(".").pop().toLowerCase()] || "");

export async function portalCall(url, method, body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const out = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok) throw new Error(out.error || "That didn't go through. Check your connection and try again.");
  return out;
}

// Upload one banking file straight to private storage, then record it. Banking files never go by email.
export default function SecureUpload({ endpoint, extra = {}, label, onDone }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    setError("");
    if (!file) return setError("Choose the file first.");
    const type = typeOf(file);
    if (!/^(application\/pdf|image\/(jpeg|png|heic|webp))$/.test(type)) return setError("Use a PDF or a photo (JPG, PNG, HEIC or WEBP).");
    if (file.size > 10 * 1024 * 1024) return setError("Files can be up to 10 MB.");
    setBusy(true);
    try {
      const meta = { ...extra, file_name: file.name, type, size: file.size };
      const prep = await portalCall(endpoint, "POST", { action: "prepare", ...meta });
      const put = await fetch(prep.upload_url, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "false" }, body: file });
      if (!put.ok) throw new Error("The file didn't upload. Try again.");
      await portalCall(endpoint, "POST", { action: "save", ...meta, path: prep.path });
      setFile(null);
      onDone?.();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="field">
        <label>
          {label}
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.heic,.webp,application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={busy} />
        </label>
      </div>
      {error ? (
        <p className="small" role="alert" style={{ color: "var(--red, #B41710)", margin: 0 }}>
          {error}
        </p>
      ) : null}
      <div>
        <button type="button" className="btn primary sm" onClick={send} disabled={busy || !file}>
          {busy ? "Uploading Securely…" : "Upload Securely"}
        </button>
      </div>
    </div>
  );
}
