"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import RichText from "@/components/RichText";
import { RESOURCE_BLOCKS } from "@/lib/resources-content";

async function call(method, body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/admin/site-content", {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const out = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok) throw new Error(out.error || "That didn't save. Try again.");
  return out;
}

// Staff: edit the text on the public Resources page (and what the portals link to).
export default function ResourcesEditor() {
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    call("GET").then((o) => setSaved(o.blocks || {}), (e) => setError(e.message));
  }, []);
  return (
    <div className="stack" style={{ gap: 20, maxWidth: 860 }}>
      <div className="admin-head">
        <div>
          <p className="eyebrow">Staff · Settings</p>
          <h1 className="admin-title">Resources Page</h1>
          <p className="small">
            The text on <a href="/resources">ireppm.ca/resources</a>. Blank line = new paragraph, start a line with &quot;- &quot; for a bullet, wrap words in
            **double asterisks** for bold. Changes show on the site within a minute.
          </p>
        </div>
      </div>
      {error ? <div className="warnbox">{error}</div> : null}
      {saved === null && !error ? <p className="small">Loading…</p> : null}
      {saved
        ? RESOURCE_BLOCKS.map((b) => <Block key={b.key} block={b} row={saved[b.key]} />)
        : null}
    </div>
  );
}

function Block({ block, row }) {
  const [text, setText] = useState(row?.body || block.text);
  const [state, setState] = useState({ busy: false, msg: "", by: row?.updated_by_name || "", at: row?.updated_at || "" });
  const [show, setShow] = useState(false);
  async function save(body) {
    setState((s) => ({ ...s, busy: true, msg: "" }));
    try {
      await call("POST", { key: block.key, body });
      if (!body) setText(block.text);
      setState({ busy: false, msg: body ? "Saved." : "Back to the default.", by: body ? "you" : "", at: body ? new Date().toISOString() : "" });
    } catch (err) {
      setState((s) => ({ ...s, busy: false, msg: err.message }));
    }
  }
  return (
    <section className="boxed stack">
      <div className="req-top">
        <h2 className="sub-title" style={{ margin: 0 }}>
          {block.title}
        </h2>
        <span className="small">For {block.audience.toLowerCase()}</span>
      </div>
      <textarea rows={Math.min(14, Math.max(5, text.split("\n").length + 1))} value={text} onChange={(e) => setText(e.target.value)} aria-label={block.title} />
      <div className="req-actions">
        <button type="button" className="btn primary sm" disabled={state.busy} onClick={() => save(text)}>
          Save
        </button>
        <button type="button" className="btn ghost sm" onClick={() => setShow((v) => !v)}>
          {show ? "Hide Preview" : "Preview"}
        </button>
        {row || state.by ? (
          <button type="button" className="btn ghost sm" disabled={state.busy} onClick={() => window.confirm("Go back to the original text for this block?") && save("")}>
            Reset to Default
          </button>
        ) : null}
        <span className="small">
          {state.msg}
          {state.by && !state.msg ? ` Last edited by ${state.by}${state.at ? `, ${new Date(state.at).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}` : ""}.` : ""}
        </span>
      </div>
      {show ? (
        <div className="prose" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <RichText text={text} />
        </div>
      ) : null}
    </section>
  );
}
