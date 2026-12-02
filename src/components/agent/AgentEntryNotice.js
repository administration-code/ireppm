"use client";

import { useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";

const TZ = "America/Toronto";
const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
const hourLabel = (h) => `${h === 12 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`;
const pad = (n) => String(n).padStart(2, "0");
const STARTS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
const LENGTHS = [1, 2, 3, 4];
const fmtWindow = (start, end) => {
  const s = new Date(start);
  const day = s.toLocaleDateString("en-CA", { timeZone: TZ, weekday: "long", month: "long", day: "numeric" });
  const t = (d) => new Date(d).toLocaleTimeString("en-CA", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(":00", "");
  return `${day}, ${t(start)} to ${t(end || new Date(s.getTime() + 7200000))}`;
};

// Toronto wall time → epoch ms (good enough for the 24-hour check in the picker; the server re-checks).
function torontoMs(date, hour) {
  const guess = Date.UTC(...date.split("-").map((n, i) => Number(n) - (i === 1 ? 1 : 0)), hour + 5);
  const h = Number(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date(guess)));
  return guess + (hour - h) * 3600000;
}

async function call(method, body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/agent/maintenance/entry", {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res) return { error: "Couldn't reach the server. Check your connection and try again." };
  return res.json().catch(() => ({ error: "Something went wrong. Try again." }));
}

// On each of Chuck's open jobs: give the tenants 24-hour written notice of entry (RTA s. 27).
export default function AgentEntryNotice({ job, status, onChanged }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [start, setStart] = useState(null);
  const [len, setLen] = useState(2);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [result, setResult] = useState(null);

  if (/Whole property/.test(job.place || "") || job.status === "completed" || job.status === "cancelled") return null;
  if (job.urgency === "emergency")
    return <p className="small" style={{ margin: "6px 0" }}>Emergency: you can go in without 24-hour notice. Let the tenant know you&apos;re coming if you can.</p>;
  if (status?._off) return null;

  const now = Date.now();
  const days = [];
  for (let i = 1; i <= 21; i++) days.push(ymd(new Date(now + i * 86400000)));
  const ok = (d, h) => torontoMs(d, h) - now >= 24 * 3600000;
  const s = status || {};
  const tenants = s.tenants || [];
  const noEmail = tenants.filter((t) => !t.hasEmail);
  const scheduled = Boolean(s.start);
  const served = Boolean(s.served_at);

  async function send() {
    if (!date || start === null) return setMsg("Tap a day and a start time.");
    if (start + len > 20) return setMsg("The visit has to finish by 8 pm.");
    setBusy(true);
    setMsg("");
    const out = await call("POST", { action: "send", id: job.id, date, start: `${pad(start)}:00`, end: `${pad(start + len)}:00` });
    setBusy(false);
    if (out.error) return setMsg(out.error);
    setResult(out);
    setOpen(false);
    onChanged?.();
  }
  async function posted() {
    setBusy(true);
    const out = await call("POST", { action: "posted", id: job.id });
    setBusy(false);
    if (out.error) return setMsg(out.error);
    onChanged?.();
  }
  async function cancel() {
    if (!window.confirm("Cancel this visit? The tenants who were emailed will be told it's cancelled.")) return;
    setBusy(true);
    const out = await call("POST", { action: "cancel", id: job.id });
    setBusy(false);
    if (out.error) return setMsg(out.error);
    setResult(null);
    onChanged?.();
  }

  return (
    <div className="stack" style={{ gap: 6, margin: "8px 0", padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 4 }}>
      {scheduled ? (
        <>
          <span>
            <b>Visit:</b> {fmtWindow(s.start, s.end)}
          </span>
          <span className="small">
            {s.to?.length ? `Notice emailed to ${s.to.length} tenant${s.to.length === 1 ? "" : "s"}.` : ""}
            {s.method === "posted" || s.method === "email_and_posted" ? " Printed notice posted." : ""}
            {served ? " ✓ Notice given." : ""}
          </span>
          {noEmail.length && !(s.method === "posted" || s.method === "email_and_posted") ? (
            <div className="warnbox stack" style={{ gap: 6 }}>
              <span>
                {noEmail.map((t) => t.name || "A tenant").join(", ")} {noEmail.length === 1 ? "has" : "have"} no email on file. Print the notice and post it on their door
                (or hand it to them) at least 24 hours before the visit, then tap I Posted It.
              </span>
              <div className="req-actions" style={{ flexWrap: "wrap" }}>
                <Link className="btn ghost sm" style={{ minHeight: 44 }} href={`/agent/entry-notice?id=${job.id}`} target="_blank">
                  Print the Notice
                </Link>
                <button type="button" className="btn primary sm" style={{ minHeight: 44 }} onClick={posted} disabled={busy}>
                  I Posted It
                </button>
              </div>
            </div>
          ) : null}
          <div className="req-actions" style={{ flexWrap: "wrap" }}>
            <button type="button" className="btn ghost sm" style={{ minHeight: 44 }} onClick={() => setOpen((v) => !v)} disabled={busy}>
              Change the Time
            </button>
            <button type="button" className="link-btn small" onClick={cancel} disabled={busy}>
              Cancel the Visit
            </button>
          </div>
        </>
      ) : !open ? (
        <div className="req-actions" style={{ flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className={`btn ${job.permission_to_enter ? "ghost" : "primary"} sm`} style={{ minHeight: 44 }} onClick={() => setOpen(true)}>
            {job.permission_to_enter ? "Send Notice Anyway" : "Give 24-Hour Notice"}
          </button>
          {job.permission_to_enter ? <span className="small">The tenant said you can go in, so notice is optional.</span> : null}
        </div>
      ) : null}

      {open ? (
        <div className="stack" style={{ gap: 8 }}>
          <span className="small">Which day?</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {days.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={date === d}
                className={`btn ${date === d ? "primary" : "ghost"} sm`}
                style={{ minHeight: 44 }}
                onClick={() => {
                  setDate(d);
                  if (start !== null && !ok(d, start)) setStart(null);
                }}
              >
                {dayLabel(d)}
              </button>
            ))}
          </div>
          {date ? (
            <>
              <span className="small">Arriving from</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {STARTS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    aria-pressed={start === h}
                    className={`btn ${start === h ? "primary" : "ghost"} sm`}
                    style={{ minHeight: 44 }}
                    disabled={!ok(date, h)}
                    title={ok(date, h) ? "" : "Less than 24 hours away"}
                    onClick={() => setStart(h)}
                  >
                    {hourLabel(h)}
                  </button>
                ))}
              </div>
              <span className="small">Window</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {LENGTHS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={len === n}
                    className={`btn ${len === n ? "primary" : "ghost"} sm`}
                    style={{ minHeight: 44 }}
                    disabled={start !== null && start + n > 20}
                    onClick={() => setLen(n)}
                  >
                    {n} hour{n === 1 ? "" : "s"}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {date && start !== null ? (
            <p className="small" style={{ margin: 0 }}>
              Tenants will be told: {dayLabel(date)}, between {hourLabel(start)} and {hourLabel(start + len)}, for &ldquo;{job.title}&rdquo;.
            </p>
          ) : null}
          <div className="req-actions">
            <button type="button" className="btn primary" style={{ minHeight: 48 }} onClick={send} disabled={busy || !date || start === null}>
              {busy ? "Sending…" : scheduled ? "Send the New Time" : "Send the Notice"}
            </button>
            <button type="button" className="link-btn small" onClick={() => setOpen(false)}>
              Never mind
            </button>
          </div>
        </div>
      ) : null}

      {result ? (
        <span className="small" role="status">
          ✓ Sent for {result.when}.{result.emailed?.length ? ` Emailed ${result.emailed.join(", ")}.` : ""}
          {result.failed?.length ? ` Didn't go to ${result.failed.join(", ")}: tell Rosie.` : ""}
        </span>
      ) : null}
      {msg ? <span className="small err">{msg}</span> : null}
    </div>
  );
}
