import "server-only";
import { SITE } from "@/lib/site";

// Vacancies a partner (Chuck) starts from the Agent Portal (0085). Only units at properties where the partner
// does showings. Server only: uses the admin client.

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = ["Apartment", "House", "Townhouse", "Room"];
export const UTILITY_CHOICES = {
  all: { label: "All utilities included", value: ["Heat", "Hydro", "Water"], text: "All utilities included" },
  water: { label: "Water included, tenant pays hydro and gas", value: ["Water"], text: "Water included; tenant pays hydro and gas" },
  none: { label: "Tenant pays all utilities", value: ["none"], text: "Tenant pays all utilities" },
};
const slugify = (t) =>
  String(t || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
const longDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric" });

async function showingProperties(sb, partnerId) {
  const { data } = await sb.from("property_agents").select("property_id").eq("partner_id", partnerId).eq("role", "showings");
  return [...new Set((data || []).map((r) => r.property_id))];
}

export function postText(l) {
  const where = [l.address, l.unit].filter(Boolean).join(", ");
  const kind = l.property_type === "Room" ? "Room for rent" : `${l.beds} bed, ${l.baths} bath ${String(l.property_type).toLowerCase()} for rent`;
  return [
    `${kind} at ${where}, ${l.city || "Windsor"}`,
    `$${Number(l.rent).toLocaleString("en-CA")}/month${l.utilities ? ` · ${l.utilities}` : ""}`,
    l.available_on ? `Available ${longDate(l.available_on)}` : "Available now",
    l.description ? `\n${l.description}` : "",
    `\nApply online: ${SITE.url}/properties/${l.slug}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// Units Chuck can start a vacancy for, and his open vacancies.
export async function vacancyBoard(sb, partnerId) {
  const ids = await showingProperties(sb, partnerId);
  if (!ids.length) return { units: [], vacancies: [] };
  const { data: props } = await sb
    .from("properties")
    .select("id, address, city, archived, units(id, label, listing_id, status, tenancies(id, status, move_out_date, end_date, tenancy_tenants(full_name, is_primary)))")
    .in("id", ids)
    .eq("archived", false)
    .order("address");
  const units = [];
  const listingIds = [];
  for (const p of props || []) {
    for (const u of p.units || []) {
      if (u.label === "Whole property" || /^Other \(/.test(u.label || "")) continue;
      const current = (u.tenancies || []).find((t) => ["active", "notice"].includes(t.status));
      units.push({
        id: u.id,
        place: [p.address, u.label].filter(Boolean).join(", "),
        state: !current ? "vacant" : current.status === "notice" ? `moving out ${current.move_out_date || current.end_date || ""}`.trim() : "rented",
        listing_id: u.listing_id,
        unit_status: u.status || null,
        tenancy_id: current?.id || null,
        tenants: current ? [...(current.tenancy_tenants || [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary)).map((t) => t.full_name) : [],
        move_out: current?.move_out_date || null,
      });
      if (u.listing_id) listingIds.push(u.listing_id);
    }
  }
  let vacancies = [];
  if (listingIds.length) {
    const COLS = "id, slug, address, unit, city, property_type, beds, baths, rent, available_on, utilities, description, status, visibility, created_at, photos";
    let { data: ls, error: lsErr } = await sb.from("listings").select(`${COLS}, on_hold_at, on_hold_note`).in("id", listingIds).eq("status", "available");
    // Before migration 0105 there's no hold.
    if (lsErr) ({ data: ls } = await sb.from("listings").select(COLS).in("id", listingIds).eq("status", "available"));
    const live = ls || [];
    const { data: logged } = live.length
      ? await sb.from("vacancy_showings").select("listing_id, shown_on").in("listing_id", live.map((l) => l.id))
      : { data: [] };
    const [{ data: apps }, { data: shows }] = await Promise.all([
      live.length ? sb.from("applications").select("listing_id, status").in("listing_id", live.map((l) => l.id)) : { data: [] },
      live.length ? sb.from("showing_requests").select("listing_id, status").in("listing_id", live.map((l) => l.id)) : { data: [] },
    ]);
    vacancies = live.map((l) => ({
      ...l,
      unit_id: units.find((u) => u.listing_id === l.id)?.id || null,
      link: `${SITE.url}/properties/${l.slug}`,
      post: postText(l),
      applications: (apps || []).filter((a) => a.listing_id === l.id && !["withdrawn"].includes(a.status)).length,
      showings: (shows || []).filter((s) => s.listing_id === l.id && ["requested", "rescheduled", "confirmed"].includes(s.status)).length,
      shown: (logged || []).filter((s) => s.listing_id === l.id).length,
      lastShown: (logged || []).filter((s) => s.listing_id === l.id).map((s) => s.shown_on).sort().pop() || null,
    }));
  }
  const liveIds = new Set(vacancies.map((v) => v.id));
  return { units: units.map((u) => ({ ...u, hasVacancy: liveIds.has(u.listing_id) })), vacancies };
}

function checkInput(input) {
  const rent = Math.round(Number(input?.rent));
  if (!(rent >= 100 && rent <= 20000)) return { error: "Enter the monthly rent." };
  if (input?.available_on && !ISO.test(String(input.available_on))) return { error: "Choose the date it's available." };
  const type = TYPES.includes(input?.property_type) ? input.property_type : "Apartment";
  const beds = type === "Room" ? 1 : Number(input?.beds);
  const baths = Number(input?.baths);
  if (!(beds >= 0 && beds <= 10)) return { error: "Enter the number of bedrooms." };
  if (!(baths >= 0.5 && baths <= 10)) return { error: "Enter the number of bathrooms." };
  const util = UTILITY_CHOICES[input?.utilities] || null;
  return {
    row: {
      rent,
      available_on: input?.available_on || null,
      property_type: type,
      beds,
      baths,
      utilities: util?.text || null,
      utilities_included: util?.value || [],
      description: String(input?.description || "").trim().slice(0, 1500) || null,
      visibility: input?.visibility === "public" ? "public" : "link",
    },
  };
}

export async function startVacancy(sb, partner, input) {
  const board = await vacancyBoard(sb, partner.id);
  const unit = board.units.find((u) => u.id === input?.unit_id);
  if (!unit) return { error: "Choose the unit." };
  if (unit.hasVacancy) return { error: "That unit already has a vacancy up. Change it below instead." };
  const checked = checkInput(input);
  if (checked.error) return checked;
  const { data: u } = await sb.from("units").select("id, label, property:properties(address, city)").eq("id", unit.id).single();
  const row = {
    ...checked.row,
    address: u.property.address,
    unit: u.label && !/^(main|whole home)$/i.test(u.label) ? u.label : null,
    city: u.property.city || "Windsor",
    status: "available",
    created_by_partner: partner.id,
  };
  const base = slugify([row.address, row.unit].filter(Boolean).join(" ")) || "rental";
  let res = await sb.from("listings").insert({ ...row, slug: base }).select("id, slug").single();
  if (res.error?.code === "23505") res = await sb.from("listings").insert({ ...row, slug: `${base}-${Math.random().toString(36).slice(2, 6)}` }).select("id, slug").single();
  if (res.error) {
    console.error("[vacancies] create failed:", res.error.message);
    return { error: "That didn't save. Try again, or tell Rosie." };
  }
  await sb.from("units").update({ listing_id: res.data.id }).eq("id", unit.id);
  return { ok: true, id: res.data.id, link: `${SITE.url}/properties/${res.data.slug}` };
}

async function ownVacancy(sb, partner, id) {
  const board = await vacancyBoard(sb, partner.id);
  return board.vacancies.find((v) => v.id === id) || null;
}

export async function updateVacancy(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const checked = checkInput(input);
  if (checked.error) return checked;
  const { error } = await sb.from("listings").update(checked.row).eq("id", v.id);
  return error ? { error: "That didn't save. Try again." } : { ok: true };
}

// Take it down: rented, or no longer available. Applications already in stay with IRep.
// "I Showed It": one tap per showing Chuck set up himself. undo removes his last one from today.
export async function logShowing(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  if (input?.undo) {
    const { data: lastOne } = await sb
      .from("vacancy_showings")
      .select("id")
      .eq("listing_id", v.id)
      .eq("partner_id", partner.id)
      .eq("shown_on", today)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastOne) await sb.from("vacancy_showings").delete().eq("id", lastOne.id);
    return { ok: true };
  }
  const { error } = await sb.from("vacancy_showings").insert({ listing_id: v.id, partner_id: partner.id, shown_on: today });
  return error ? { error: "Logging showings isn't switched on yet. Tell Rosie." } : { ok: true };
}

export async function closeVacancy(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const { error } = await sb.from("listings").update({ status: input?.rented ? "leased" : "archived" }).eq("id", v.id);
  return error ? { error: "That didn't save. Try again." } : { ok: true };
}

// Photos for a vacancy: the server hands out one-time upload links (the partner can't write to storage directly),
// then adds the uploaded photos to the listing.
const LISTING_PHOTOS = "listing-photos";
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_PHOTOS = 20;

export async function photoUploadLinks(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const files = (Array.isArray(input?.files) ? input.files : []).slice(0, MAX_PHOTOS - (v.photos || []).length);
  if (!files.length) return { error: `A vacancy can have up to ${MAX_PHOTOS} photos.` };
  const links = [];
  for (const [i, f] of files.entries()) {
    if (!PHOTO_TYPES.includes(f?.type)) return { error: "Photos must be JPEG, PNG or WebP. (iPhone: Settings → Camera → Formats → Most Compatible.)" };
    const safe = String(f.name || "photo").replace(/[^\w.\-]+/g, "_").slice(-60);
    const path = `vacancies/${v.id}/${Date.now()}-${i}-${safe}`;
    const { data, error } = await sb.storage.from(LISTING_PHOTOS).createSignedUploadUrl(path);
    if (error) return { error: "Couldn't start the upload. Try again." };
    links.push({ path, token: data.token });
  }
  return { ok: true, links };
}

export async function addPhotos(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const paths = (Array.isArray(input?.paths) ? input.paths : []).filter((p) => typeof p === "string" && p.startsWith(`vacancies/${v.id}/`));
  const urls = paths.map((p) => sb.storage.from(LISTING_PHOTOS).getPublicUrl(p).data.publicUrl);
  const photos = [...new Set([...(v.photos || []), ...urls])].slice(0, MAX_PHOTOS);
  const { error } = await sb.from("listings").update({ photos }).eq("id", v.id);
  return error ? { error: "Couldn't save the photos." } : { ok: true, photos };
}

export async function removePhoto(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const url = String(input?.url || "");
  const photos = (v.photos || []).filter((u) => u !== url);
  const { error } = await sb.from("listings").update({ photos }).eq("id", v.id);
  const marker = `/storage/v1/object/public/${LISTING_PHOTOS}/`;
  const i = url.indexOf(marker);
  const path = i === -1 ? null : decodeURIComponent(url.slice(i + marker.length).split("?")[0]);
  if (!error && path?.startsWith(`vacancies/${v.id}/`)) await sb.storage.from(LISTING_PHOTOS).remove([path]);
  return error ? { error: "Couldn't remove it." } : { ok: true, photos };
}

// ---------------------------------------------------------------------------
// "Applicant Pending": holds a listing while an application is reviewed. It comes off ireppm.ca and stops
// taking showing requests; "Back On" restores it. Staff are told either way.
export async function holdVacancy(sb, partner, input) {
  const v = await ownVacancy(sb, partner, String(input?.id || ""));
  if (!v) return { error: "That vacancy wasn't found." };
  const on = !input?.off;
  const note = String(input?.note || "").trim().slice(0, 300);
  const changes = on
    ? { on_hold_at: new Date().toISOString(), on_hold_note: note || null, hold_prev_visibility: v.visibility || "public", visibility: "link" }
    : { on_hold_at: null, on_hold_note: null, visibility: v.hold_prev_visibility || "public", hold_prev_visibility: null };
  if (!on) {
    const { data: row } = await sb.from("listings").select("hold_prev_visibility").eq("id", v.id).maybeSingle();
    changes.visibility = row?.hold_prev_visibility || "public";
  }
  const { error } = await sb.from("listings").update(changes).eq("id", v.id);
  if (error) return { error: /on_hold|hold_prev/.test(error.message || "") ? "This isn't switched on yet. Tell Rosie." : "That didn't save. Try again." };
  await staffNote({
    subject: `${on ? "Applicant pending" : "Back on the market"}: ${v.address}${v.unit ? `, ${v.unit}` : ""}`,
    heading: on ? "Applicant Pending" : "Listing Back On",
    intro: on
      ? `${partner.name || "Chuck"} put this vacancy on hold while an application is reviewed. It's off ireppm.ca and not taking showing requests.`
      : `${partner.name || "Chuck"} put this vacancy back on the market.`,
    rows: [["Vacancy", `${v.address}${v.unit ? `, ${v.unit}` : ""}`], ...(note ? [["Note", note]] : [])],
    link: { href: `${SITE.url}/admin/applications`, label: "Open Applications" },
  });
  return { ok: true };
}

// "Tenant Moving Out": Chuck reports it; staff confirm (nothing on the tenancy changes until they do).
export async function reportMoveOut(sb, partner, input) {
  const board = await vacancyBoard(sb, partner.id);
  const unit = board.units.find((u) => u.id === input?.unit_id);
  if (!unit) return { error: "Choose the unit." };
  const date = String(input?.move_out_on || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Enter the move-out date." };
  const how = String(input?.how || "").slice(0, 40);
  const notes = String(input?.notes || "").trim().slice(0, 1500);
  const who = unit.tenants.join(" & ") || "The tenant";
  const { data: prop } = await sb.from("units").select("property_id").eq("id", unit.id).maybeSingle();
  const { error } = await sb.from("staff_tasks").insert({
    kind: "other",
    title: `Confirm move-out: ${who}, ${unit.place} (${date})`.slice(0, 200),
    detail: [`${partner.name || "Chuck"} says ${who} ${how ? `told him (${how}) they're` : "is"} moving out on ${date}.`, notes ? `Unit notes: ${notes}` : "", "Check for written notice (N9/N11), then update the tenancy and start the vacancy."].filter(Boolean).join("\n"),
    status: "open",
    due_date: date,
    tenancy_id: unit.tenancy_id,
    unit_id: unit.id,
    property_id: prop?.property_id || null,
    link: `/admin/units/${unit.id}`,
    source: "staff",
  });
  if (error) return { error: "That didn't save. Try again, or tell Rosie." };
  await staffNote({
    subject: `Move-out reported: ${who}, ${unit.place} (${date})`,
    heading: "Tenant Moving Out",
    intro: `${partner.name || "Chuck"} reported a move-out. It's on Tasks to confirm; nothing has changed on the tenancy yet.`,
    rows: [["Unit", unit.place], ["Tenant", who], ["Moving out", date], ...(how ? [["How they told him", how]] : []), ...(notes ? [["Unit notes", notes]] : [])],
    link: { href: `${SITE.url}/admin/units/${unit.id}`, label: "Open the unit" },
  });
  return { ok: true };
}

// "Unit Empty / Ready to Show": marks the unit vacant. If a tenancy is still open on it, staff get a
// task to close it out (Chuck can't end a tenancy).
export async function markUnitEmpty(sb, partner, input) {
  const board = await vacancyBoard(sb, partner.id);
  const unit = board.units.find((u) => u.id === input?.unit_id);
  if (!unit) return { error: "Choose the unit." };
  await sb.from("units").update({ status: "vacant" }).eq("id", unit.id);
  if (unit.tenancy_id) {
    const { data: prop } = await sb.from("units").select("property_id").eq("id", unit.id).maybeSingle();
    await sb.from("staff_tasks").insert({
      kind: "other",
      title: `Unit empty: close out ${unit.tenants.join(" & ") || "the tenancy"}, ${unit.place}`.slice(0, 200),
      detail: `${partner.name || "Chuck"} says ${unit.place} is empty and ready to show, but the tenancy is still open in the portal. End it (move-out date, deposit/last month's rent) when you can.`,
      status: "open",
      tenancy_id: unit.tenancy_id,
      unit_id: unit.id,
      property_id: prop?.property_id || null,
      link: `/admin/units/${unit.id}`,
      source: "staff",
    });
    await staffNote({
      subject: `Unit empty: ${unit.place}`,
      heading: "Unit Empty and Ready to Show",
      intro: `${partner.name || "Chuck"} says this unit is empty and ready to show. The tenancy is still open in the portal: it's on Tasks to close out.`,
      rows: [["Unit", unit.place], ["Tenant on file", unit.tenants.join(" & ") || "—"]],
      link: { href: `${SITE.url}/admin/units/${unit.id}`, label: "Open the unit" },
    });
  }
  return { ok: true, tenancyOpen: Boolean(unit.tenancy_id) };
}

async function staffNote({ subject, heading, intro, rows, link }) {
  const { mailer, mailConfigured } = await import("@/lib/mailer");
  const { renderEmail, renderText } = await import("@/lib/staff-alerts");
  const to = (process.env.STAFF_ALERT_EMAIL || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!mailConfigured() || !to.length) return;
  await mailer()
    .emails.send({ from: "IRep Property Management <alerts@ireppm.ca>", to, subject: subject.slice(0, 150), html: renderEmail({ heading, intro, rows, link }), text: renderText({ heading, rows, link }) })
    .catch(() => null);
}
