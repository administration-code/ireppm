"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";

// Staff: the start-of-day list. Short plain lines (one page), with Copy as Text for an assistant or email.
export default function TodayPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    (async () => {
      const { data: s } = await getBrowserClient().auth.getSession();
      const res = await fetch("/api/admin/today?summary=1", { headers: { Authorization: `Bearer ${s?.session?.access_token || ""}` } }).catch(() => null);
      const json = res ? await res.json().catch(() => ({})) : {};
      if (!res?.ok) return setError(json.error || "We couldn't load today's list.");
      setData(json);
    })();
  }, [reloadKey]);

  async function act(a, line) {
    if (a.type === "notice_not_needed" && !window.confirm(`Clear this notice? It won't be served, and it comes off this list and Chuck's Notices to Serve.\n\n${line}`)) return;
    if (a.type === "banking_set_up" && !window.confirm(`Done in PayProp? This records the date, takes it off this list and emails them that it's set up.\n\n${line}`)) return;
    setBusy(a.id);
    const { data: s } = await getBrowserClient().auth.getSession();
    const res = await fetch("/api/admin/today", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s?.session?.access_token || ""}` },
      body: JSON.stringify({ action: a.type, id: a.id }),
    }).catch(() => null);
    const json = res ? await res.json().catch(() => ({})) : {};
    setBusy("");
    if (!res?.ok) return setError(json.error || "That didn't save. Try again.");
    setData((d) => ({
      ...d,
      sections: d.sections.map((sec) => ({
        ...sec,
        lines: sec.lines.filter((l, i) => sec.actions?.[i]?.id !== a.id),
        actions: Object.fromEntries(
          Object.entries(sec.actions || {})
            .filter(([, v]) => v.id !== a.id)
            .map(([, v], j) => [j, v])
        ),
      })),
    }));
  }

  async function copy() {
    const text = [data.summary ? `${data.summary}\n` : "", data.text].join("\n").trim();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copying didn't work in this browser. Select the text and copy it instead.");
    }
  }

  if (error) return <div className="warnbox">{error}</div>;
  if (!data) return <p className="small">Building today&apos;s list…</p>;

  return (
    <div className="stack today" style={{ gap: 14, maxWidth: 820 }}>
      <div className="req-top">
        <h1 className="admin-title" style={{ fontSize: "1.8rem" }}>
          {data.head.replace("IRep Today: ", "Today, ")}
        </h1>
        <button type="button" className="btn ghost sm" onClick={copy}>
          {copied ? "Copied" : "Copy as Text"}
        </button>
      </div>
      {data.summary ? <p className="today-summary">{data.summary}</p> : null}
      {data.sections.map((s) => (
        <section key={s.title} className="today-sec">
          <h2>
            {s.href ? <a href={s.href}>{s.title}</a> : s.title}
          </h2>
          {s.lines.length ? (
            <ul>
              {s.lines.map((l, i) => (
                <li key={i} className={s.urgent?.[i] ? "today-urgent" : undefined}>
                  {l}
                  {s.actions?.[i] ? (
                    <>
                      {" "}
                      <button type="button" className="link-btn small" onClick={() => act(s.actions[i], l)} disabled={busy === s.actions[i].id}>
                        {s.actions[i].label || "Not Needed"}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="small">None.</p>
          )}
        </section>
      ))}
      <p className="small">Also emailed to administration@ireppm.ca on weekday mornings.</p>
    </div>
  );
}
