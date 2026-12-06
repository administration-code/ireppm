import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { escapeHtml } from "@/lib/staff-alerts";

// Complaints sent from the tenant portal or Chuck's Agent Portal (migration 0122).
// Both go through the website with the service key; the portals can't read the complaints table.

export const PORTAL_CATEGORIES = {
  noise: "Noise",
  harassment: "Harassment or threats",
  safety: "Safety",
  cleanliness: "Cleanliness",
  guests: "Guests",
  parking: "Parking",
  smoking: "Smoking",
  pets: "Pets",
  damage: "Damage",
  other: "Other",
};
export const SUBJECT_KINDS = ["tenant", "neighbour", "landlord", "staff", "other"];
// Threats, violence and safety are urgent; so is anything the person says makes them feel unsafe.
export const isUrgent = (category, unsafe) => unsafe === true || category === "harassment" || category === "safety";
export const clip = (v, n) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

const FROM = "IRep Property Management <alerts@ireppm.ca>";

// The current tenancy living in a unit (for "who it's about").
export async function currentTenancy(sb, unitId) {
  if (!unitId) return null;
  const { data } = await sb
    .from("tenancies")
    .select("id")
    .eq("unit_id", unitId)
    .in("status", ["active", "notice"])
    .order("start_date", { ascending: false })
    .limit(1);
  return data?.[0]?.id || null;
}

// Photos the person uploaded to their own folder in maintenance-photos.
export function ownPhotos(list, userId) {
  return (Array.isArray(list) ? list : [])
    .filter((p) => typeof p?.path === "string" && p.path.startsWith(`${userId}/`) && !p.path.includes(".."))
    .slice(0, 15)
    .map((p) => ({ bucket: "maintenance-photos", path: p.path, name: clip(p.name, 120) || "photo", type: clip(p.type, 60) || "" }));
}

// Emails staff (STAFF_ALERT_EMAIL) that a complaint came in. Urgent ones say so in the subject.
export async function complaintAlert({ id, urgent, where, category, from, about, description, via }) {
  const to = (process.env.STAFF_ALERT_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!mailConfigured() || !to.length) return;
  const link = `https://ireppm.ca/admin/complaints/${id}`;
  const lines = [
    `${via === "agent_portal" ? "Chuck logged" : "A tenant sent"} a complaint through the ${via === "agent_portal" ? "Agent Portal" : "tenant portal"}.`,
    `Where: ${where || "not given"}`,
    `From: ${from || "not given"}`,
    `About: ${about || "not given"}`,
    `Category: ${PORTAL_CATEGORIES[category] || category}${urgent ? " (URGENT)" : ""}`,
    description ? `What they said: ${description.length > 1500 ? `${description.slice(0, 1497)}…` : description}` : "",
  ].filter(Boolean);
  try {
    const { error } = await mailer().emails.send({
      from: FROM,
      to,
      subject: `${urgent ? "URGENT complaint" : "New complaint"}: ${where || "a property"}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#161616">${lines
        .map((l) => `<p style="margin:0 0 10px">${escapeHtml(l)}</p>`)
        .join("")}<p style="margin:16px 0 0"><a href="${link}" style="color:#B41710">Open the complaint</a></p></div>`,
      text: `${lines.join("\n\n")}\n\n${link}`,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error("[complaints] staff alert failed:", err?.message || err);
  }
}
