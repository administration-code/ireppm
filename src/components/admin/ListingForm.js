"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";
import { listingTitle } from "@/lib/format";
import {
  PHOTO_BUCKET,
  PROPERTY_TYPES,
  SAVED_MESSAGE,
  STATUS_LABEL,
  VIDEO_BUCKET,
  photoPathFromUrl,
  slugify,
  videoPathFromUrl,
} from "@/lib/admin-listings";
import PhotoManager from "./PhotoManager";
import VideoManager from "./VideoManager";
import FeaturesEditor from "./FeaturesEditor";
import AddressInput from "@/components/AddressInput";
import {
  LAUNDRY_OPTIONS,
  PARKING_OPTIONS,
  UTILITIES,
  laundryText,
  parkingText,
  utilitiesText,
} from "@/lib/listing-details";

const text = (v) => (v === null || v === undefined ? "" : String(v));

function toForm(l) {
  return {
    address: text(l?.address),
    unit: text(l?.unit),
    neighbourhood: text(l?.neighbourhood),
    city: l ? text(l.city) : "Windsor",
    property_type: l?.property_type || "Apartment",
    beds: l ? text(l.beds) : "1",
    baths: l ? text(l.baths) : "1",
    sqft: text(l?.sqft),
    rent: text(l?.rent),
    available_on: text(l?.available_on),
    utilities: text(l?.utilities),
    parking: text(l?.parking),
    laundry: text(l?.laundry),
    utilities_included: l?.utilities_included || [],
    parking_option: text(l?.parking_option),
    parking_spots: text(l?.parking_spots),
    parking_instructions: text(l?.parking_instructions),
    laundry_option: text(l?.laundry_option),
    description: text(l?.description),
    features: l?.features || [],
    photos: l?.photos || [],
    videos: Array.isArray(l?.videos) ? l.videos : [],
  };
}

const orNull = (v) => (v.trim() ? v.trim() : null);

function validate(f) {
  if (!f.address.trim()) return "Add the street address.";
  if (!/^\d+$/.test(f.rent.trim()) || Number(f.rent) <= 0) return "Enter the monthly rent in whole dollars, like 1850.";
  for (const [key, label] of [
    ["beds", "Bedrooms"],
    ["baths", "Bathrooms"],
  ]) {
    const n = Number(f[key]);
    if (f[key].trim() === "" || !Number.isFinite(n) || n < 0 || n > 99) return `${label} must be a number from 0 to 99.`;
  }
  if (f.sqft.trim() && (!/^\d+$/.test(f.sqft.trim()) || Number(f.sqft) <= 0))
    return "Square feet must be a whole number, or leave it blank.";
  if (f.parking_spots.trim() && (!/^\d+$/.test(f.parking_spots.trim()) || Number(f.parking_spots) > 50))
    return "Parking spots must be a whole number from 0 to 50.";
  return "";
}

function toRow(f, status) {
  return {
    address: f.address.trim(),
    unit: orNull(f.unit),
    neighbourhood: orNull(f.neighbourhood),
    city: f.city.trim() || "Windsor",
    property_type: f.property_type,
    beds: Math.round(Number(f.beds) * 10) / 10,
    baths: Math.round(Number(f.baths) * 10) / 10,
    sqft: f.sqft.trim() ? parseInt(f.sqft, 10) : null,
    rent: parseInt(f.rent, 10),
    available_on: f.available_on || null,
    // The public page shows these words; the structured choices are kept for editing.
    utilities: f.utilities_included.length ? utilitiesText(f.utilities_included) : orNull(f.utilities),
    parking: f.parking_option ? parkingText(f.parking_option, f.parking_spots) : orNull(f.parking),
    laundry: f.laundry_option ? laundryText(f.laundry_option) : orNull(f.laundry),
    utilities_included: f.utilities_included,
    parking_option: f.parking_option || null,
    parking_spots: ["included", "assigned"].includes(f.parking_option) && f.parking_spots.trim() ? parseInt(f.parking_spots, 10) : null,
    parking_instructions: ["included", "assigned"].includes(f.parking_option) ? orNull(f.parking_instructions) : null,
    laundry_option: f.laundry_option || null,
    description: orNull(f.description),
    features: f.features,
    photos: f.photos,
    videos: f.videos,
    status,
  };
}

export default function ListingForm({ listing, saved, prefill, unitId }) {
  const router = useRouter();
  const isNew = !listing;
  const [form, setForm] = useState(() => (listing ? toForm(listing) : { ...toForm(null), ...prefill }));
  const [status, setStatus] = useState(listing?.status || "draft");
  const [hold, setHold] = useState(() => ({ at: listing?.on_hold_at || null, note: listing?.on_hold_note || "" }));
  const [holdNote, setHoldNote] = useState("");
  const [askHold, setAskHold] = useState(false);
  const [saving, setSaving] = useState("");
  const [uploading, setUploading] = useState(false);
  const [msg, setMsg] = useState(saved && SAVED_MESSAGE[saved] ? SAVED_MESSAGE[saved] : "");
  const [error, setError] = useState("");
  const savedPhotos = useRef(new Set(listing?.photos || []));
  const savedVideos = useRef(new Set((listing?.videos || []).map((v) => v.url)));
  const sessionVideos = useRef(new Set());
  const sessionUploads = useRef(new Set());
  const [folder] = useState(() => listing?.id || `new-${crypto.randomUUID()}`);

  const update = (key) => (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setMsg("");
  };
  const setField = (key, value) => {
    setForm((f) => ({ ...f, [key]: typeof value === "function" ? value(f[key]) : value }));
    setMsg("");
  };

  async function removeUnusedPhotos(finalPhotos) {
    const keep = new Set(finalPhotos);
    const unused = [...savedPhotos.current, ...sessionUploads.current].filter((url) => !keep.has(url));
    const paths = unused.map(photoPathFromUrl).filter(Boolean);
    if (paths.length) await getBrowserClient().storage.from(PHOTO_BUCKET).remove(paths);
    savedPhotos.current = keep;
    sessionUploads.current = new Set();
  }

  async function removeUnusedVideos(finalVideos) {
    const keep = new Set(finalVideos.map((v) => v.url));
    const unused = [...savedVideos.current, ...sessionVideos.current].filter((url) => !keep.has(url));
    const paths = unused.map(videoPathFromUrl).filter(Boolean);
    if (paths.length) await getBrowserClient().storage.from(VIDEO_BUCKET).remove(paths);
    savedVideos.current = keep;
    sessionVideos.current = new Set();
  }

  async function save(nextStatus) {
    setError("");
    setMsg("");
    const problem = validate(form);
    if (problem) return setError(problem);
    if (uploading) return setError("Wait for the photos or video to finish uploading, then save.");

    const sb = getBrowserClient();
    const row = toRow(form, nextStatus);
    // Leaving "available" (draft or leased) ends any Applicant Pending hold, so a later Publish shows it again.
    if (!isNew && hold.at && nextStatus !== "available") {
      const { data: cur } = await sb.from("listings").select("hold_prev_visibility").eq("id", listing.id).maybeSingle();
      Object.assign(row, { on_hold_at: null, on_hold_note: null, visibility: cur?.hold_prev_visibility || "public", hold_prev_visibility: null });
    }
    setSaving(nextStatus);

    let result;
    if (isNew) {
      const base = slugify([row.address, row.unit].filter(Boolean).join(" ")) || "listing";
      result = await sb.from("listings").insert({ ...row, slug: base }).select("id").single();
      if (result.error?.code === "23505") {
        const slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
        result = await sb.from("listings").insert({ ...row, slug }).select("id").single();
      }
    } else {
      result = await sb.from("listings").update(row).eq("id", listing.id).select("id").single();
    }

    if (result.error) {
      setSaving("");
      return setError("We couldn't save this listing. Check the fields and try again.");
    }

    await removeUnusedPhotos(row.photos);
    await removeUnusedVideos(row.videos);

    if (isNew) {
      if (unitId) await sb.from("units").update({ listing_id: result.data.id }).eq("id", unitId);
      router.replace(`/admin/listings/${result.data.id}?saved=${nextStatus}`);
      return;
    }
    setSaving("");
    setStatus(nextStatus);
    if (row.on_hold_at === null) setHold({ at: null, note: "" });
    setMsg(SAVED_MESSAGE[nextStatus]);
  }

  // "Applicant Pending" (same as Chuck's agent portal): off ireppm.ca and no new showing requests, but still
  // published so "Back On" restores it as it was.
  async function setPending(on) {
    setError("");
    setMsg("");
    setSaving(on ? "hold" : "unhold");
    const sb = getBrowserClient();
    const { data: cur } = await sb.from("listings").select("visibility, hold_prev_visibility, on_hold_at").eq("id", listing.id).maybeSingle();
    const note = holdNote.trim().slice(0, 300);
    const changes = on
      ? { on_hold_at: new Date().toISOString(), on_hold_note: note || null, hold_prev_visibility: cur?.on_hold_at ? cur.hold_prev_visibility : cur?.visibility || "public", visibility: "link" }
      : { on_hold_at: null, on_hold_note: null, visibility: cur?.hold_prev_visibility || "public", hold_prev_visibility: null };
    const { error: err } = await sb.from("listings").update(changes).eq("id", listing.id);
    setSaving("");
    if (err) return setError("That didn't save. Try again.");
    setHold({ at: changes.on_hold_at, note: changes.on_hold_note || "" });
    setAskHold(false);
    setHoldNote("");
    setMsg(on ? "Applicant Pending: off ireppm.ca and not taking showing requests." : "Back on: the listing is on ireppm.ca again.");
  }

  const title = isNew ? "New listing" : listingTitle(listing);
  const busy = Boolean(saving);

  return (
    <form className="admin-form" onSubmit={(e) => e.preventDefault()} noValidate>
      <div>
        <Link className="back" href="/admin/listings">
          ← All listings
        </Link>
        <div className="admin-head">
          <div style={{ display: "grid", gap: 8, minWidth: 0 }}>
            <span className="eyebrow">{isNew ? "Staff · Create" : "Staff · Edit"}</span>
            <h1 className="admin-title">{title}</h1>
          </div>
          <div className="row">
            <span className={`pill st-${status}`}>{STATUS_LABEL[status] || status}</span>
            {!isNew && status === "available" ? (
              <Link className="btn ghost sm" href={`/properties/${listing.slug}`} target="_blank">
                View on Site
              </Link>
            ) : null}
          </div>
        </div>
      </div>

      <section className="boxed stack" aria-labelledby="sec-location">
        <h2 id="sec-location" className="sec-title">
          Location
        </h2>
        <div className="row2">
          <div className="field">
            <label htmlFor="f-address">Street address</label>
            <AddressInput
              id="f-address"
              value={form.address}
              onChange={(v) => setForm((f) => ({ ...f, address: v }))}
              onSelect={(a) => setForm((f) => ({ ...f, address: a.line || f.address, city: a.city || f.city, unit: f.unit || a.unit }))}
              placeholder="1234 Ouellette Ave"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="f-unit">Unit (optional)</label>
            <input id="f-unit" value={form.unit} onChange={update("unit")} placeholder="Unit 2" />
          </div>
        </div>
        <div className="row2">
          <div className="field">
            <label htmlFor="f-neighbourhood">Neighbourhood</label>
            <input id="f-neighbourhood" value={form.neighbourhood} onChange={update("neighbourhood")} placeholder="Walkerville" />
          </div>
          <div className="field">
            <label htmlFor="f-city">City</label>
            <input id="f-city" value={form.city} onChange={update("city")} />
          </div>
        </div>
        {isNew ? (
          <p className="small">
            Web address:{" "}
            <span className="num">/properties/{slugify([form.address, form.unit].filter(Boolean).join(" ")) || "…"}</span>
          </p>
        ) : null}
      </section>

      <section className="boxed stack" aria-labelledby="sec-details">
        <h2 id="sec-details" className="sec-title">
          The Rental
        </h2>
        <div className="row4">
          <div className="field">
            <label htmlFor="f-type">Property type</label>
            <select id="f-type" value={form.property_type} onChange={update("property_type")}>
              {PROPERTY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-beds">Bedrooms</label>
            <input id="f-beds" type="number" inputMode="decimal" min="0" max="99" step="0.5" value={form.beds} onChange={update("beds")} />
          </div>
          <div className="field">
            <label htmlFor="f-baths">Bathrooms</label>
            <input id="f-baths" type="number" inputMode="decimal" min="0" max="99" step="0.5" value={form.baths} onChange={update("baths")} />
          </div>
          <div className="field">
            <label htmlFor="f-sqft">Square feet (optional)</label>
            <input id="f-sqft" type="number" inputMode="numeric" min="1" step="1" value={form.sqft} onChange={update("sqft")} />
          </div>
        </div>
        <div className="row2">
          <div className="field">
            <label htmlFor="f-rent">Monthly rent (CAD, whole dollars)</label>
            <input id="f-rent" type="number" inputMode="numeric" min="1" step="1" value={form.rent} onChange={update("rent")} placeholder="1850" required />
          </div>
          <div className="field">
            <label htmlFor="f-available">Available from</label>
            <input id="f-available" type="date" value={form.available_on} onChange={update("available_on")} />
            <span className="small">Leave empty if it&apos;s available now.</span>
          </div>
        </div>
        <fieldset className="field">
          <legend>Utilities Included in the Rent</legend>
          <div className="row" style={{ flexWrap: "wrap", gap: "6px 18px" }}>
            <label className="check">
              <input
                type="checkbox"
                checked={form.utilities_included.includes("none")}
                onChange={(e) => setField("utilities_included", e.target.checked ? ["none"] : [])}
              />
              None included (plus utilities)
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={["Heat", "Hydro", "Water"].every((u) => form.utilities_included.includes(u))}
                onChange={(e) =>
                  setField("utilities_included", (cur) =>
                    e.target.checked
                      ? [...new Set([...cur.filter((u) => u !== "none"), "Heat", "Hydro", "Water"])]
                      : cur.filter((u) => !["Heat", "Hydro", "Water"].includes(u))
                  )
                }
              />
              All inclusive
            </label>
            {UTILITIES.map((u) => (
              <label key={u} className="check">
                <input
                  type="checkbox"
                  checked={form.utilities_included.includes(u)}
                  onChange={(e) =>
                    setField("utilities_included", (cur) =>
                      e.target.checked ? [...cur.filter((x) => x !== "none"), u] : cur.filter((x) => x !== u)
                    )
                  }
                />
                {u}
              </label>
            ))}
          </div>
          <span className="small">
            {form.utilities_included.length ? `Shown as: ${utilitiesText(form.utilities_included)}` : form.utilities ? `Currently shown as: ${form.utilities}` : "Tick what the rent covers."}
          </span>
        </fieldset>
        <div className="row3">
          <div className="field">
            <label htmlFor="f-parking">Parking</label>
            <select id="f-parking" value={form.parking_option} onChange={update("parking_option")}>
              <option value="">Not set</option>
              {Object.entries(PARKING_OPTIONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          {["included", "assigned"].includes(form.parking_option) ? (
            <div className="field">
              <label htmlFor="f-spots">How many spots</label>
              <input id="f-spots" type="number" inputMode="numeric" min="0" max="50" step="1" value={form.parking_spots} onChange={update("parking_spots")} />
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="f-laundry">Laundry</label>
            <select id="f-laundry" value={form.laundry_option} onChange={update("laundry_option")}>
              <option value="">Not set</option>
              {Object.entries(LAUNDRY_OPTIONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>
        {["included", "assigned"].includes(form.parking_option) ? (
          <div className="field">
            <label htmlFor="f-park-notes">Parking instructions (for the tenant; not shown on the listing)</label>
            <textarea id="f-park-notes" rows={2} value={form.parking_instructions} onChange={update("parking_instructions")} placeholder="e.g. Left side of the driveway, spot 2. No parking on the lawn." />
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="f-description">Description</label>
          <textarea id="f-description" rows={6} value={form.description} onChange={update("description")} />
        </div>
      </section>

      <section className="boxed stack" aria-labelledby="sec-features">
        <h2 id="sec-features" className="sec-title">
          Features
        </h2>
        <FeaturesEditor features={form.features} onChange={(next) => setField("features", next)} />
      </section>

      <section className="boxed stack" aria-labelledby="sec-photos">
        <h2 id="sec-photos" className="sec-title">
          Photos
        </h2>
        <PhotoManager
          folder={folder}
          photos={form.photos}
          onChange={(next) => setField("photos", next)}
          onUploaded={(url) => sessionUploads.current.add(url)}
          onBusyChange={setUploading}
        />
      </section>

      <section className="boxed stack" aria-labelledby="sec-videos">
        <h2 id="sec-videos" className="sec-title">
          Video Walkthroughs
        </h2>
        <VideoManager
          folder={folder}
          videos={form.videos}
          onChange={(next) => setField("videos", next)}
          onUploaded={(url) => sessionVideos.current.add(url)}
          onBusyChange={setUploading}
        />
      </section>

      <div className="save-bar" role="region" aria-label="Save listing">
        {!isNew && status === "available" && hold.at ? (
          <p className="small" style={{ margin: 0 }}>
            <span className="pill ts-upcoming">Applicant Pending</span> since {new Date(hold.at).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}: off
            ireppm.ca, no new showing requests.{hold.note ? ` Note: ${hold.note}` : ""}
          </p>
        ) : null}
        {askHold && !hold.at ? (
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input aria-label="Note (optional)" placeholder="Note (optional), e.g. lease out for signature" value={holdNote} onChange={(e) => setHoldNote(e.target.value)} style={{ minWidth: 260 }} />
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => setPending(true)}>
              {saving === "hold" ? "Saving…" : "Take Off the Website"}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setAskHold(false)}>
              Cancel
            </button>
          </div>
        ) : null}
        <div aria-live="polite" className="save-msg">
          {error ? <div className="warnbox">{error}</div> : msg ? <div className="okbox">{msg}</div> : null}
        </div>
        <div className="row save-actions">
          {!isNew && status === "available" ? (
            hold.at ? (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => setPending(false)}>
                {saving === "unhold" ? "Saving…" : "Back On (Application Fell Through)"}
              </button>
            ) : (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => setAskHold((v) => !v)} aria-expanded={askHold}>
                Applicant Pending
              </button>
            )
          ) : null}
          <button type="button" className="btn ghost" disabled={busy || uploading} onClick={() => save("draft")}>
            {saving === "draft" ? "Saving…" : "Save as draft"}
          </button>
          {!isNew ? (
            <button type="button" className="btn ghost" disabled={busy || uploading} onClick={() => save("leased")}>
              {saving === "leased" ? "Saving…" : "Mark as leased"}
            </button>
          ) : null}
          <button type="button" className="btn primary" disabled={busy || uploading} onClick={() => save("available")}>
            {saving === "available" ? "Publishing…" : "Publish"}
          </button>
        </div>
      </div>
    </form>
  );
}
