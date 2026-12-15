import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { renderEmail, renderText } from "@/lib/staff-alerts";
import { pushTo } from "@/lib/push";
import { SITE } from "@/lib/site";

// Tasks staff hand to Chuck (or another partner who signs in to the agent portal).
// He sees them in his portal with the tenants' names and numbers, marks them done with a note,
// and the office is told. Needs migration 0099 (staff_tasks.partner_id).

const FROM = "IRep Property Management <alerts@ireppm.ca>";
const first = (n) => String(n || "").split(" ")[0] || "there";

// "123 Main St, Upper" for a task linked to a property, unit or tenancy.
async function taskPlace(sb, task) {
  let unitId = task.unit_id;
  if (!unitId && task.tenancy_id) unitId = (await sb.from("tenancies").select("unit_id").eq("id", task.tenancy_id).maybeSingle()).data?.unit_id;
  const unit = unitId ? (await sb.from("units").select("label, property_id").eq("id", unitId).maybeSingle()).data : null;
  const propId = task.property_id || unit?.property_id;
  const address = propId ? (await sb.from("properties").select("address").eq("id", propId).maybeSingle()).data?.address : "";
  return [address, unit?.label && !/^whole/i.test(unit.label) ? unit.label : ""].filter(Boolean).join(", ");
}

export async function assignToPartner(sb, taskId, partnerId, staffId) {
  const { data: partner } = await sb.from("partners").select("id, name, email, active").eq("id", partnerId).maybeSingle();
  if (!partner?.active) return { error: "That partner isn't active." };
  const { data: task, error } = await sb
    .from("staff_tasks")
    .update({ partner_id: partner.id, assigned_to: null, assigned_by: staffId, assigned_at: new Date().toISOString(), partner_done_at: null, partner_note: null })
    .eq("id", taskId)
    .select("id, title, detail, due_date, property_id, unit_id, tenancy_id")
    .single();
  if (error) return { error: /partner_id/.test(error.message) ? "Run migration 0099 first." : error.message };
  const place = await taskPlace(sb, task);
  await pushTo(sb, { partnerId: partner.id }, { title: "New task from the office", body: [task.title, place].filter(Boolean).join(" · "), url: "/agent/tasks", tag: `task-${task.id}` });
  if (partner.email && mailConfigured()) {
    const link = { href: `${SITE.url}/agent/tasks`, label: "Open My Tasks" };
    const due = task.due_date ? new Date(`${task.due_date}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" }) : "";
    const rows = [["Task", task.title], ...(place ? [["Property", place]] : []), ...(task.detail ? [["Details", task.detail]] : []), ...(due ? [["Due", due]] : [])];
    await mailer()
      .emails.send({
        from: FROM,
        to: [partner.email],
        replyTo: SITE.email,
        subject: `New task: ${task.title}`.slice(0, 150),
        html: renderEmail({ heading: "New Task", intro: `Hi ${first(partner.name)}, the office added a task for you. In your portal you can send the office an update, or tap Done when it's finished.`, rows, link }),
        text: renderText({ heading: "New Task", rows, link }),
      })
      .catch((err) => console.error("[partner-tasks] email failed:", err?.message || err));
  }
  return { ok: true };
}

// A partner's open tasks, with the place and the tenants to talk to.
export async function partnerTasks(sb, partnerId) {
  const { data, error } = await sb
    .from("staff_tasks")
    .select("id, title, detail, due_date, created_at, tenancy_id, unit_id, property_id, data")
    .eq("partner_id", partnerId)
    .in("status", ["open", "waiting"])
    .order("due_date", { ascending: true, nullsFirst: false })
    .order("created_at");
  if (error) return [];
  const rows = data || [];
  const tenancyIds = [...new Set(rows.map((r) => r.tenancy_id).filter(Boolean))];
  const unitIds = [...new Set(rows.map((r) => r.unit_id).filter(Boolean))];
  const propIds = [...new Set(rows.map((r) => r.property_id).filter(Boolean))];
  const [{ data: people }, { data: tens }, { data: units }, { data: props }] = await Promise.all([
    tenancyIds.length ? sb.from("tenancy_tenants").select("tenancy_id, full_name, phone, is_primary").in("tenancy_id", tenancyIds) : { data: [] },
    tenancyIds.length ? sb.from("tenancies").select("id, unit_id").in("id", tenancyIds) : { data: [] },
    sb.from("units").select("id, label, property_id").in("id", [...unitIds, "00000000-0000-0000-0000-000000000000"]),
    sb.from("properties").select("id, address").in("id", [...propIds, "00000000-0000-0000-0000-000000000000"]),
  ]);
  const unitOf = new Map((units || []).map((u) => [u.id, u]));
  const tenUnit = new Map((tens || []).map((t) => [t.id, t.unit_id]));
  const missingUnits = [...new Set((tens || []).map((t) => t.unit_id).filter((id) => id && !unitOf.has(id)))];
  if (missingUnits.length) {
    const { data: more } = await sb.from("units").select("id, label, property_id").in("id", missingUnits);
    (more || []).forEach((u) => unitOf.set(u.id, u));
  }
  const propOf = new Map((props || []).map((p) => [p.id, p.address]));
  const missingProps = [...new Set([...unitOf.values()].map((u) => u.property_id).filter((id) => id && !propOf.has(id)))];
  if (missingProps.length) {
    const { data: more } = await sb.from("properties").select("id, address").in("id", missingProps);
    (more || []).forEach((p) => propOf.set(p.id, p.address));
  }
  return rows.map((r) => {
    const unit = unitOf.get(r.unit_id || tenUnit.get(r.tenancy_id));
    const address = propOf.get(r.property_id || unit?.property_id) || "";
    return {
      id: r.id,
      title: r.title,
      detail: r.detail,
      due_date: r.due_date,
      replies: (r.data?.replies || []).map((x) => ({ at: x.at, text: x.text })),
      place: [address, unit?.label].filter(Boolean).join(", "),
      people: (people || [])
        .filter((p) => p.tenancy_id === r.tenancy_id)
        .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
        .map((p) => ({ name: p.full_name, phone: p.phone || null })),
    };
  });
}

export async function partnerTaskDone(sb, partner, taskId, note) {
  const text = String(note || "").trim().slice(0, 1000);
  const now = new Date().toISOString();
  const { data: task, error } = await sb
    .from("staff_tasks")
    .update({ status: "done", done_at: now, partner_done_at: now, partner_note: text || null })
    .eq("id", taskId)
    .eq("partner_id", partner.id)
    .in("status", ["open", "waiting"])
    .select("id, title, assigned_by")
    .maybeSingle();
  if (error || !task) return { error: "That task can't be updated." };
  if (mailConfigured()) {
    const rows = [["Task", task.title], ["Done by", partner.name], ...(text ? [["Note", text]] : [])];
    const link = { href: `${SITE.url}/admin/tasks`, label: "Open Tasks" };
    let to = [SITE.email];
    if (task.assigned_by) {
      const { data: p } = await sb.from("profiles").select("email").eq("id", task.assigned_by).maybeSingle();
      if (p?.email) to = [p.email];
    }
    await mailer()
      .emails.send({
        from: FROM,
        to,
        subject: `${first(partner.name)} finished: ${task.title}`.slice(0, 150),
        html: renderEmail({ heading: "Task Done", intro: `${partner.name} marked this task done in the agent portal.`, rows, link }),
        text: renderText({ heading: "Task Done", rows, link }),
      })
      .catch(() => null);
  }
  return { ok: true };
}

// Chuck sends the office an update without closing the task. Saved on the task (data.replies) and emailed.
export async function partnerTaskReply(sb, partner, taskId, note) {
  const text = String(note || "").trim().slice(0, 1000);
  if (!text) return { error: "Write your update." };
  const { data: task } = await sb.from("staff_tasks").select("id, title, data, assigned_by, partner_id, status").eq("id", taskId).maybeSingle();
  if (!task || task.partner_id !== partner.id || !["open", "waiting"].includes(task.status)) return { error: "That task can't be updated." };
  const data = { ...(task.data || {}), replies: [...(task.data?.replies || []), { at: new Date().toISOString(), by: first(partner.name), text }] };
  const { error } = await sb.from("staff_tasks").update({ data }).eq("id", task.id);
  if (error) return { error: "That didn't save. Try again." };
  if (mailConfigured()) {
    const rows = [["Task", task.title], ["From", partner.name], ["Update", text]];
    const link = { href: `${SITE.url}/admin/tasks`, label: "Open Tasks" };
    let to = [SITE.email];
    if (task.assigned_by) {
      const { data: p } = await sb.from("profiles").select("email").eq("id", task.assigned_by).maybeSingle();
      if (p?.email) to = [p.email];
    }
    await mailer()
      .emails.send({
        from: FROM,
        to,
        subject: `${first(partner.name)}'s update: ${task.title}`.slice(0, 150),
        html: renderEmail({ heading: "Task Update", intro: `${partner.name} sent an update from the agent portal. The task is still open.`, rows, link }),
        text: renderText({ heading: "Task Update", rows, link }),
      })
      .catch(() => null);
  }
  return { ok: true };
}

// Staff edited a task that's in a partner's portal: one "task updated" notification and email (no new task).
export async function partnerTaskUpdated(sb, taskId) {
  const { data: task } = await sb.from("staff_tasks").select("id, title, detail, due_date, partner_id, property_id, unit_id, tenancy_id, status").eq("id", taskId).maybeSingle();
  if (!task?.partner_id || !["open", "waiting"].includes(task.status)) return { skipped: true };
  const { data: partner } = await sb.from("partners").select("id, name, email, active").eq("id", task.partner_id).maybeSingle();
  if (!partner?.active) return { skipped: true };
  const place = await taskPlace(sb, task);
  await pushTo(sb, { partnerId: partner.id }, { title: "Task updated", body: [task.title, place, task.due_date ? `by ${task.due_date}` : ""].filter(Boolean).join(" · "), url: "/agent/tasks", tag: `task-${task.id}` });
  if (partner.email && mailConfigured()) {
    const due = task.due_date ? new Date(`${task.due_date}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" }) : "";
    const rows = [["Task", task.title], ...(place ? [["Property", place]] : []), ...(task.detail ? [["Details", task.detail]] : []), ...(due ? [["Due", due]] : [])];
    const link = { href: `${SITE.url}/agent/tasks`, label: "Open My Tasks" };
    await mailer()
      .emails.send({
        from: FROM,
        to: [partner.email],
        replyTo: SITE.email,
        subject: `Task updated: ${task.title}`.slice(0, 150),
        html: renderEmail({ heading: "Task Updated", intro: `Hi ${first(partner.name)}, the office changed this task. Here's the latest.`, rows, link }),
        text: renderText({ heading: "Task Updated", rows, link }),
      })
      .catch(() => null);
  }
  return { ok: true };
}
