/**
 * A Spanish-speaking crew member's day on a phone, against the Spanish test servers (the `spanish`
 * project in playwright.config.ts): sign in on the real sign-in page in Spanish, then work a visit from
 * My day as field.spec.ts does, with axe on each screen. The crew member is made for this run
 * (e2e/support/spanish.ts), never one of the demo people the English runs share.
 */
import { dateIn, expect, expectAccessible, makeJob, must, PHONE, test, unique, zonedIso } from "./support/fixtures";
import { makeSpanishCrew } from "./support/spanish";

test("a Spanish-speaking crew member signs in and works a visit from My day on a phone", async ({ browser, data }) => {
  const crew = await makeSpanishCrew(data, "day");
  const job = await makeJob(data, "Dia");
  const today = dateIn(data.timezone);
  const visit = must(
    await data.db
      .from("visits")
      .insert({ company_id: data.id, job_id: job.id, property_id: job.client.propertyId, title: unique("Visita"), crew_id: job.crewId, scheduled_on: today, starts_at: zonedIso(today, "16:00", data.timezone), ends_at: zonedIso(today, "17:00", data.timezone) })
      .select("id, title")
      .single(),
    "visit",
  );
  must(await data.db.from("visit_assignees").insert({ company_id: data.id, visit_id: visit.id, user_id: crew.userId }).select("visit_id"), "assignee");

  const context = await browser.newContext({ ...PHONE, locale: "es-US", timezoneId: "America/New_York" });
  const page = await context.newPage();

  // The sign-in page opens in English for whoever is next; its language switch picks Español, and the
  // account's own language (saved on their profile) is what the app follows from then on.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByRole("navigation", { name: "Language" }).getByRole("button", { name: /Español/ }).click();
  await expect(page.getByRole("heading", { name: "Iniciar sesión" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expectAccessible(page, "la pantalla de inicio de sesión (teléfono)");
  await page.getByLabel("Correo").fill(crew.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(crew.password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();

  // The crew lands on My day, in Spanish.
  await expect(page.getByRole("heading", { level: 1, name: "Mi día" })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/field$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  const card = page.getByRole("article").filter({ hasText: visit.title });
  await expect(card).toBeVisible();
  await expect(card).toContainText(job.client.name);
  await expectAccessible(page, "Mi día (teléfono)");

  // En camino, then empezada, from the card itself.
  await card.getByRole("button", { name: "En camino" }).click();
  await expect(card).toContainText("En camino");
  await card.getByRole("button", { name: "Empezar visita" }).click();
  await expect(card).toContainText("En curso");

  // Terminada, from the visit's own screen.
  await card.getByRole("link", { name: new RegExp(visit.title) }).click();
  await expect(page.getByRole("heading", { level: 1, name: visit.title })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expectAccessible(page, "una visita (teléfono)");
  const complete = page.getByRole("button", { name: "Terminar visita" });
  // A tap, not a click: a mouse left where the button was would sit on the message with Deshacer, which waits while it's pointed at.
  await complete.tap();
  // With required checklist items left, that tap showed the first one; tapped again, it offers to go without.
  if (await page.getByRole("button", { name: "Terminar de todos modos" }).isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "Terminar de todos modos" }).tap();
  }
  await expect(page.getByText("Visita terminada")).toBeVisible();
  // It's sent when the message with Deshacer goes.
  await expect.poll(async () => must(await data.db.from("visits").select("status").eq("id", visit.id).single(), "visit").status, { timeout: 15_000 }).toBe("completed");

  const done = must(await data.db.from("visits").select("status, completed_at").eq("id", visit.id).single(), "completed visit");
  expect(done.status).toBe("completed");
  expect(done.completed_at).toBeTruthy();
  const time = must(await data.db.from("time_entries").select("started_at, ended_at").eq("visit_id", visit.id).eq("user_id", crew.userId), "time entries");
  expect(time).toHaveLength(1);
  expect(time[0]!.ended_at).toBeTruthy();
  await context.close();
});
