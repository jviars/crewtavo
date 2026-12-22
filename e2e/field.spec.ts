/**
 * The crew on their phones: work a visit from My day, and keep equipment hours and maintenance
 * current from the same screen.
 */
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_SECRET, SUPABASE_URL } from "./support/env";
import { dateIn, expect, expectAccessible, makeJob, must, PHONE, test, unique, zonedIso, type Company } from "./support/fixtures";

// One after another: these share the demo employee, who has one clock. Side by side, one test's
// clock-in would be newer than another's taps waiting with no signal, and the newer clock wins.
test.describe.configure({ mode: "default" });

/** A visit at 4 PM today, assigned to the demo employee. */
async function employeeVisitToday(data: Company) {
  const job = await makeJob(data, "Field");
  const today = dateIn(data.timezone);
  const visit = must(
    await data.db
      .from("visits")
      .insert({ company_id: data.id, job_id: job.id, property_id: job.client.propertyId, title: unique("Visit"), crew_id: job.crewId, scheduled_on: today, starts_at: zonedIso(today, "16:00", data.timezone), ends_at: zonedIso(today, "17:00", data.timezone) })
      .select("id, title")
      .single(),
    "visit",
  );
  must(await data.db.from("visit_assignees").insert({ company_id: data.id, visit_id: visit.id, user_id: await data.userId("employee") }).select("visit_id"), "assignee");
  return { job, visit };
}

test("a crew member works a visit from My day on a phone", async ({ as, data }) => {
  const { job, visit } = await employeeVisitToday(data);

  const page = await as("employee", PHONE);
  await page.goto("/field");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const card = page.getByRole("article").filter({ hasText: visit.title });
  await expect(card).toBeVisible();
  await expect(card).toContainText(job.client.name);
  await expectAccessible(page, "My day (phone)");

  // On the way, then started, from the card itself.
  await card.getByRole("button", { name: "On my way" }).click();
  await expect(card).toContainText("On the way");
  await card.getByRole("button", { name: "Start" }).click();
  await expect(card).toContainText("In progress");

  // Completed from the visit's own screen.
  await card.getByRole("link", { name: new RegExp(visit.title) }).click();
  await expect(page.getByRole("heading", { level: 1, name: visit.title })).toBeVisible();
  await expectAccessible(page, "a visit on a phone");
  // Tapped, not clicked: a mouse left where the button was would sit on the message with Undo, which waits while it's pointed at.
  const complete = page.getByRole("button", { name: "Complete visit" });
  await complete.tap();
  // With required checklist items left, that tap showed the first one; tapped again, it offers to go without.
  if (await page.getByText(/required left/).isVisible().catch(() => false)) {
    await complete.tap();
    await page.getByRole("button", { name: "Complete anyway" }).tap();
  }
  await expect(page.getByText(/^Completed/).first()).toBeVisible();
  // Undo puts it back as it was, and the server never heard of it.
  await page.getByRole("button", { name: "Undo" }).tap();
  await expect(complete).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(must(await data.db.from("visits").select("status").eq("id", visit.id).single(), "visit").status).toBe("in_progress");

  // Completed again and left alone, it's sent when the message with Undo goes.
  await complete.tap();
  const anyway = page.getByRole("button", { name: "Complete anyway" });
  await expect(anyway.or(page.getByRole("button", { name: "Undo" }))).toBeVisible();
  if (await anyway.isVisible()) await anyway.tap();
  await expect(page.getByText("Visit completed")).toBeVisible();
  await expect.poll(async () => must(await data.db.from("visits").select("status").eq("id", visit.id).single(), "visit").status, { timeout: 15_000 }).toBe("completed");

  const done = must(await data.db.from("visits").select("status, completed_at").eq("id", visit.id).single(), "completed visit");
  expect(done.status).toBe("completed");
  expect(done.completed_at).toBeTruthy();
  // Starting and completing clocked the crew member in and out.
  const time = must(await data.db.from("time_entries").select("started_at, ended_at").eq("visit_id", visit.id).eq("user_id", await data.userId("employee")), "time entries");
  expect(time).toHaveLength(1);
  expect(time[0]!.ended_at).toBeTruthy();
});

test("a crew member is told once what's saved about where they are, and the date they tap OK is kept", async ({ as, data }) => {
  if (!SUPABASE_URL || !SUPABASE_SECRET) throw new Error("No Supabase server key: fill in .dev.vars (see e2e/README.md).");
  const admin = createClient(SUPABASE_URL, SUPABASE_SECRET, { auth: { persistSession: false, autoRefreshToken: false } });
  const employee = await data.userId("employee");
  const onRecord = async () => (await admin.from("worker_notices").select("notice").eq("company_id", data.id).eq("user_id", employee)).data?.map((r) => r.notice) ?? [];
  // As someone who hasn't seen it (auth.setup.ts records it for the demo team).
  must(await admin.from("worker_notices").delete().eq("company_id", data.id).eq("user_id", employee).select("notice"), "clearing the notice");

  const page = await as("employee", PHONE);
  // Signing in landed them on My day (auth.setup.ts), so the saved sign-in remembers the notice as seen on this phone too.
  await page.goto("/manifest.webmanifest");
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith("crewtavo-location-notice:")) localStorage.removeItem(key); });
  await page.goto("/field");
  const notice = page.getByRole("dialog", { name: "Before Crewtavo uses your location" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("saves where you are when you clock in and when you clock out");
  await expectAccessible(page, "the location notice (phone)");
  expect(await onRecord()).toEqual([]);

  await notice.getByRole("button", { name: "OK, I understand" }).click();
  await expect(notice).toBeHidden();
  await expect.poll(onRecord).toContain("clock_location");
  // Once: not again on this phone, nor on another one.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".skeleton")).toHaveCount(0);
  await expect(notice).toHaveCount(0);
});

test("a visit started on My day shows as started on its own screen while the tap is still sending", async ({ as, data }) => {
  const { visit } = await employeeVisitToday(data);
  const page = await as("employee", PHONE);
  await page.goto("/field");
  const card = page.getByRole("article").filter({ hasText: visit.title });
  await card.getByRole("button", { name: "On my way" }).click();
  await expect(page.getByText("On your way")).toBeVisible();

  // Hold the start on its way to the server, and open the visit meanwhile.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api/visits/${visit.id}`, async (route) => {
    if (route.request().method() === "PATCH") await held;
    await route.continue();
  });
  await card.getByRole("button", { name: "Start" }).click();
  await expect(card).toContainText("In progress");
  await card.getByRole("link", { name: new RegExp(visit.title) }).click();
  await expect(page.getByRole("heading", { level: 1, name: visit.title })).toBeVisible();
  await expect(page.getByRole("button", { name: "Complete visit" })).toBeVisible();

  release();
  await expect(page.getByText("Visit started, your clock is running")).toBeVisible();
  await expect(page.getByRole("button", { name: "Complete visit" })).toBeVisible();
  expect(must(await data.db.from("visits").select("status").eq("id", visit.id).single(), "visit").status).toBe("in_progress");
});

test("with no signal, My day and the visit's own screen agree, and the visit ends up started", async ({ as, data }) => {
  const { visit } = await employeeVisitToday(data);
  const page = await as("employee", PHONE);
  await page.goto("/field");
  const card = page.getByRole("article").filter({ hasText: visit.title });
  // Opened once with signal, so the phone has the visit. (The visit's screen loads on its own, so My
  // day, with its own "On my way" buttons, stays up until it has.)
  await card.getByRole("link", { name: new RegExp(visit.title) }).click();
  await expect(page.getByRole("heading", { level: 1, name: visit.title })).toBeVisible();
  await expect(page.getByRole("button", { name: "On my way" })).toBeVisible();
  await page.getByRole("link", { name: "My day" }).first().click();

  await page.context().setOffline(true);
  await card.getByRole("button", { name: "On my way" }).click();
  await card.getByRole("button", { name: "Start" }).click();
  await expect(card).toContainText("In progress");
  await card.getByRole("link", { name: new RegExp(visit.title) }).click();
  await expect(page.getByRole("button", { name: "Complete visit" })).toBeVisible();

  await page.context().setOffline(false);
  await expect(page.getByText("Visit started, your clock is running")).toBeVisible();
  await expect.poll(async () => must(await data.db.from("visits").select("status").eq("id", visit.id).single(), "visit").status).toBe("in_progress");
});

test("with no signal, a visit nobody opened is on the phone, and a crew member who couldn't do it tells the office", async ({ as, data }) => {
  const { job, visit } = await employeeVisitToday(data);
  must(await data.db.from("property_access").upsert({ company_id: data.id, property_id: job.client.propertyId, gate_code: "4711" }).select("property_id"), "gate code");
  const page = await as("employee", PHONE);
  // My day fetches the visit ahead: its checklist is the last thing asked for.
  const ahead = page.waitForResponse((r) => r.url().includes("/checklist_responses") && r.url().includes(visit.id));
  await page.goto("/field");
  const card = page.getByRole("article").filter({ hasText: visit.title });
  await expect(card).toBeVisible();
  await ahead;
  await page.waitForLoadState("networkidle");

  await page.context().setOffline(true);
  await card.getByRole("link", { name: new RegExp(visit.title) }).click();
  await expect(page.getByRole("heading", { level: 1, name: visit.title })).toBeVisible();
  await expect(page.getByText("4711")).toBeVisible();

  await page.getByRole("button", { name: "On my way" }).click();
  await page.getByRole("button", { name: "Couldn't do it" }).click();
  const sheet = page.getByRole("dialog", { name: "Couldn't do it" });
  await expect(sheet).toBeVisible();
  await expectAccessible(page, "Couldn't do it (phone)");
  await sheet.getByRole("radio", { name: "Locked gate or no access" }).check();
  await sheet.getByLabel("Anything the office should know").fill("Chain on the gate");
  await sheet.getByRole("button", { name: "Tell the office" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Couldn't do it: Locked gate or no access")).toBeVisible();
  await expectAccessible(page, "a visit that couldn't be done (phone)");

  await page.context().setOffline(false);
  const reports = async () => must(await data.db.from("visit_misses").select("reason, note").eq("visit_id", visit.id), "reports");
  await expect.poll(reports, { timeout: 15_000 }).toEqual([{ reason: "no_access", note: "Chain on the gate" }]);
  // It's back on the schedule, not completed, so there's nothing to bill.
  const after = must(await data.db.from("visits").select("status, completed_at").eq("id", visit.id).single(), "visit after");
  expect(after).toEqual({ status: "scheduled", completed_at: null });
});

test("the foreman logs hours and marks maintenance done from My day on a phone", async ({ as, data }) => {
  const crewId = await data.crew("Paving crew");
  const name = unique("Mower");
  const mower = must(await data.db.from("equipment").insert({ company_id: data.id, name, kind: "mower", meter: "hours", meter_reading: 300, crew_id: crewId }).select("id").single(), "equipment");
  const plan = must(
    await data.db.from("equipment_plans").insert({ company_id: data.id, equipment_id: mower.id, name: "Grease the deck spindles", every_meter: 50, baseline_meter: 200, baseline_on: dateIn(data.timezone, -30) }).select("id").single(),
    "maintenance schedule",
  );

  const page = await as("foreman", PHONE);
  await page.goto("/field");
  await expect(page.getByRole("heading", { name: "Your equipment" })).toBeVisible();
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: new RegExp(name) }) });
  await expect(row).toContainText("Overdue");
  await expectAccessible(page, "My day with equipment (phone)");

  // Today's hour meter reading.
  await row.getByRole("button", { name: "Log hours" }).click();
  const reading = page.getByRole("dialog", { name: "Update the reading" });
  await reading.getByLabel("Hour meter").fill("312");
  await expectAccessible(page, "the hour meter dialog");
  await reading.getByRole("button", { name: "Save" }).click();
  await expect(reading).toBeHidden();
  await expect(row).toContainText("312");

  // The overdue maintenance, done.
  await row.getByRole("button", { name: "Mark done" }).click();
  const service = page.getByRole("dialog", { name: "Log maintenance" });
  await expect(service.getByLabel("What was done")).toHaveValue(plan.id);
  await service.getByRole("button", { name: "Mark done" }).click();
  await expect(service).toBeHidden();
  await expect(row).not.toContainText("Overdue");

  const after = must(await data.db.from("equipment").select("meter_reading").eq("id", mower.id).single(), "equipment after");
  expect(Number(after.meter_reading)).toBe(312);
  const schedule = must(await data.db.from("equipment_due").select("state, last_done_meter, next_due_meter").eq("plan_id", plan.id).single(), "schedule after");
  expect(schedule).toMatchObject({ state: "ok", last_done_meter: 312, next_due_meter: 362 });
  const logs = must(await data.db.from("equipment_logs").select("kind, user_id").eq("equipment_id", mower.id).order("created_at"), "equipment history");
  expect(logs.map((l) => l.kind)).toEqual(["reading", "service"]);
  expect(new Set(logs.map((l) => l.user_id))).toEqual(new Set([await data.userId("foreman")]));
});
