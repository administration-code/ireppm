// Upcoming tenancies become active on their start date (Toronto time). The unit then shows as
// occupied (database trigger).
// If the unit still has the outgoing tenancy: one on notice whose move-out date has passed is ended
// automatically (that's what was planned) and reported; an active one (no move-out recorded) blocks the
// move-in and shows on the Today page for staff to sort out. Ending a tenancy by hand also starts the
// next one straight away (database trigger, 0115).
export async function activateMoveIns(sb) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const { data, error } = await sb.from("tenancies").select("id, unit_id, start_date").eq("status", "upcoming").lte("start_date", today);
  if (error) throw new Error(error.message);
  const activated = [];
  const skipped = [];
  const ended = [];
  for (const t of data || []) {
    const { data: busy } = await sb.from("tenancies").select("id, status, move_out_date, end_date").eq("unit_id", t.unit_id).in("status", ["active", "notice"]).neq("id", t.id);
    const blocking = [];
    for (const b of busy || []) {
      const out = b.move_out_date || (b.status === "notice" ? b.end_date : null);
      if (b.status === "notice" && out && out < today && out < t.start_date) {
        const { error: endErr } = await sb.from("tenancies").update({ status: "ended", move_out_date: out }).eq("id", b.id).eq("status", "notice");
        if (endErr) blocking.push(b.id);
        else ended.push(b.id);
      } else blocking.push(b.id);
    }
    if (blocking.length) {
      skipped.push(t.id);
      continue;
    }
    const { data: now } = await sb.from("tenancies").select("status").eq("id", t.id).maybeSingle();
    if (now?.status === "active") {
      activated.push(t.id); // started by the trigger when the old one ended
      continue;
    }
    const { error: upErr } = await sb.from("tenancies").update({ status: "active" }).eq("id", t.id).eq("status", "upcoming");
    if (upErr) skipped.push(t.id);
    else activated.push(t.id);
  }
  return { activated: activated.length, skipped: skipped.length, endedOutgoing: ended.length };
}
