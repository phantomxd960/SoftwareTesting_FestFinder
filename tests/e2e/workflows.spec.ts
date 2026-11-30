/**
 * E2E: critical workflows across roles, adding and editing records, with the
 * resulting database state checked after each UI action. IDs E2E-01 … E2E-18.
 */
import { test, expect, toast, unique, schema, eq, and, daysFromNow, SUPER_ADMIN, SEED_EVENTS } from "../support/fixtures";
import { AdminDashboard, AdminLoginPage, AdminSignupPage, SuperAdminLoginPage, localInput, waitForOtp } from "../support/pages";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("E2E-01 onboarding: admin applies → super admin approves → admin creates an event → students see it", async ({ page, browser, factory, db, baseURL }) => {
  test.slow();
  const email = `${unique("onb")}@college.test`;
  const college = `St. Joseph's College ${unique("sj")}`;

  // 1. College admin applies
  const signup = new AdminSignupPage(page);
  await signup.goto();
  await signup.fullName().fill("Joseph Mathew");
  await signup.email().fill(email);
  await signup.collegeName().fill(college);
  await signup.contact().fill("9845098450");
  await signup.submit().click();
  await expect(signup.otp()).toBeVisible();
  await signup.otp().fill(await waitForOtp(factory, email));
  await signup.verify().click();
  await expect(page).toHaveURL(/\/admin\/pending$/);

  // 2. Super admin approves (separate browser context = separate person)
  const saContext = await browser.newContext();
  await saContext.route(/phone\.email\//, (r) => r.abort());
  const sa = await saContext.newPage();
  await new SuperAdminLoginPage(sa).login(SUPER_ADMIN.email, SUPER_ADMIN.password);
  const request = sa.locator("div.rounded-xl").filter({ has: sa.getByRole("heading", { name: college }) });
  await request.getByRole("button", { name: "Approve" }).click();
  await expect(sa.getByRole("heading", { name: college })).toHaveCount(0);
  await saContext.close();
  expect((await factory.userByEmail(email)).status).toBe("active");

  // 3. Admin logs in and creates an event
  await new AdminLoginPage(page).enterEmailAndOtp(factory, email);
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  const dash = new AdminDashboard(page);
  await page.getByRole("button", { name: "Create Event" }).first().click();
  const title = `Kaleidoscope ${unique("k")}`;
  await dash.fillEventForm({
    title,
    category: "Cultural",
    venue: "Main Quadrangle",
    description: "Annual cultural festival with music and dance.",
    date: localInput(daysFromNow(12)),
    deadline: localInput(daysFromNow(8)),
    max: "150",
  });
  await dash.dialog().getByRole("button", { name: "Create Event" }).click();
  await expect(toast(page, "Event created successfully!")).toBeVisible();
  await expect(dash.card(title)).toBeVisible();
  const [row] = await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.title, title));
  expect(row).toMatchObject({ category: "Cultural", venue: "Main Quadrangle", maxParticipants: 150 });

  // 4. A student sees the new event
  const stContext = await browser.newContext();
  const stPage = await stContext.newPage();
  const student = await factory.student();
  const token = await factory.session(student.id);
  await stContext.addCookies([{ name: "session", value: token, url: baseURL! }]);
  await stPage.goto("/student/dashboard");
  await expect(stPage.getByRole("heading", { name: title })).toBeVisible();
  await stContext.close();
});

test("E2E-02 a student registers, the admin approves, the student sees 'approved'", async ({ page, browser, factory, login, db, baseURL }) => {
  test.slow();
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId, { title: `Quiz Night ${unique("q")}`, maxParticipants: 20 });
  const student = await factory.student({ name: "Sneha Reddy" });
  await login(student);

  await page.goto(`/events/${event.id}`);
  await page.getByRole("button", { name: "Register Now" }).click();
  await expect(toast(page, "Registration Submitted")).toBeVisible();
  await expect(page.getByRole("button", { name: "Already Registered" })).toBeDisabled();
  const [reg] = await db
    .select()
    .from(schema.registrationsTable)
    .where(and(eq(schema.registrationsTable.eventId, event.id), eq(schema.registrationsTable.studentId, student.id)));
  expect(reg.status).toBe("pending");

  await page.goto("/student/dashboard");
  await page.getByRole("button", { name: "My Registrations", exact: true }).click();
  const myReg = page.locator("div.rounded-xl").filter({ hasText: event.title });
  await expect(myReg).toContainText("pending");

  // Admin approves in their own browser
  const adminCtx = await browser.newContext();
  const adminPage = await adminCtx.newPage();
  await adminCtx.addCookies([{ name: "session", value: await factory.session(admin.id), url: baseURL! }]);
  const dash = new AdminDashboard(adminPage);
  await dash.goto();
  await dash.card(event.title).getByRole("button", { name: "Registrations" }).click();
  const row = adminPage.getByRole("row", { name: /Sneha Reddy/ });
  await row.getByRole("button").first().click();
  await expect.poll(async () => (await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.id, reg.id)))[0].status).toBe("approved");
  await adminCtx.close();

  await page.reload();
  await page.getByRole("button", { name: "My Registrations", exact: true }).click();
  await expect(page.locator("div.rounded-xl").filter({ hasText: event.title })).toContainText("approved");
});

test("E2E-03 the attendance count on the event page updates right after registering", async ({ page, factory, login }) => {
  const college = await factory.college();
  const event = await factory.event(college.id, { maxParticipants: 10 });
  await login(await factory.student());
  await page.goto(`/events/${event.id}`);
  await expect(page.getByText("0 / 10 Attending")).toBeVisible();
  await page.getByRole("button", { name: "Register Now" }).click();
  await expect(toast(page, "Registration Submitted")).toBeVisible();
  await expect(page.getByText("1 / 10 Attending")).toBeVisible();
});

test("E2E-04 approving a registration updates its status on screen without reloading", async ({ page, factory, login }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId);
  const student = await factory.student({ name: "Imran Sheikh" });
  await factory.registration(event.id, student.id);
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await dash.card(event.title).getByRole("button", { name: "Registrations" }).click();
  const row = page.getByRole("row", { name: /Imran Sheikh/ });
  await expect(row).toContainText("pending");
  await row.getByRole("button").first().click();
  await expect(row).toContainText("approved");
});

test("E2E-05 opening 'Edit' and saving without changes keeps the event date and time", async ({ page, factory, login, db }) => {
  const admin = await factory.admin();
  const start = daysFromNow(14);
  start.setUTCHours(12, 30, 0, 0); // 6:00 pm in India
  const deadline = daysFromNow(10);
  deadline.setUTCHours(12, 30, 0, 0);
  const event = await factory.event(admin.collegeId, { eventDate: start, registrationDeadline: deadline });
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await dash.card(event.title).getByRole("button", { name: "Edit" }).click();
  await dash.dialog().getByRole("button", { name: "Save Changes" }).click();
  await expect(toast(page, "Event updated successfully!")).toBeVisible();
  const [row] = await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id));
  expect(row.eventDate.toISOString()).toBe(start.toISOString());
  expect(row.registrationDeadline.toISOString()).toBe(deadline.toISOString());
});

test("E2E-06 an admin edits an event; the database and the public page show the change", async ({ page, factory, login, db }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId);
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await dash.card(event.title).getByRole("button", { name: "Edit" }).click();
  const newTitle = `Renamed ${unique("r")}`;
  await dash.fillEventForm({ title: newTitle, venue: "New Seminar Hall", max: "75" });
  await dash.dialog().getByRole("button", { name: "Save Changes" }).click();
  await expect(toast(page, "Event updated successfully!")).toBeVisible();
  await expect(dash.card(newTitle)).toBeVisible();
  const [row] = await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id));
  expect(row).toMatchObject({ title: newTitle, venue: "New Seminar Hall", maxParticipants: 75 });
  await page.goto(`/events/${event.id}`);
  await expect(page.getByRole("heading", { name: newTitle })).toBeVisible();
  await expect(page.getByText("New Seminar Hall")).toBeVisible();
});

test("E2E-07 an admin deletes an event after confirming; it disappears everywhere", async ({ page, factory, login, db }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId);
  await factory.registration(event.id, (await factory.student()).id);
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  page.once("dialog", (d) => d.accept());
  await dash.card(event.title).getByRole("button").last().click();
  await expect(toast(page, "Event deleted")).toBeVisible();
  await expect(dash.card(event.title)).toHaveCount(0);
  expect(await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id))).toHaveLength(0);
  expect(await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id))).toHaveLength(0);
});

test("E2E-08 cancelling the delete confirmation keeps the event", async ({ page, factory, login, db }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId);
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  page.once("dialog", (d) => d.dismiss());
  await dash.card(event.title).getByRole("button").last().click();
  await expect(dash.card(event.title)).toBeVisible();
  expect(await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id))).toHaveLength(1);
});

test("E2E-09 a student bookmarks an event and finds it under 'Saved Events'", async ({ page, factory, login, db }) => {
  const college = await factory.college();
  const event = await factory.event(college.id, { title: `Bookmark Me ${unique("b")}` });
  const student = await factory.student();
  await login(student);
  await page.goto(`/events/${event.id}`);
  await page.locator("button:has(svg.lucide-heart)").click();
  await expect.poll(async () => (await db.select().from(schema.bookmarksTable).where(eq(schema.bookmarksTable.userId, student.id))).length).toBe(1);
  await page.goto("/student/dashboard");
  await page.getByRole("button", { name: "Saved Events", exact: true }).click();
  await expect(page.getByRole("heading", { name: event.title })).toBeVisible();

  await page.goto(`/events/${event.id}`);
  await page.locator("button:has(svg.lucide-heart)").click();
  await expect.poll(async () => (await db.select().from(schema.bookmarksTable).where(eq(schema.bookmarksTable.userId, student.id))).length).toBe(0);
});

test("E2E-10 a student who attended reviews the event and the review appears immediately", async ({ page, factory, login, db }) => {
  const college = await factory.college();
  const event = await factory.event(college.id, { eventDate: daysFromNow(-3), registrationDeadline: daysFromNow(-5) });
  const student = await factory.student({ name: "Harini Subramanian" });
  await factory.registration(event.id, student.id, "approved");
  await login(student);
  await page.goto(`/events/${event.id}`);
  const form = page.locator("div.rounded-xl").filter({ hasText: "Leave your feedback" });
  await form.getByRole("button").nth(3).click(); // 4 stars
  await form.locator("textarea").fill("Well organised and fun!");
  await form.getByRole("button", { name: "Submit Review" }).click();
  await expect(toast(page, "Review Submitted")).toBeVisible();
  await expect(page.getByText('"Well organised and fun!"')).toBeVisible();
  const [row] = await db.select().from(schema.reviewsTable).where(eq(schema.reviewsTable.eventId, event.id));
  expect(row).toMatchObject({ studentId: student.id, rating: 4, review: "Well organised and fun!" });
});

test("E2E-11 search and the upcoming/completed filter narrow the event list", async ({ page, factory, login }) => {
  await login(await factory.student());
  await page.goto("/student/dashboard");
  await page.getByPlaceholder("Search events or colleges...").fill("hackathon");
  await expect(page.getByRole("heading", { level: 3 })).toHaveText([SEED_EVENTS.hackathon]);
  await page.getByPlaceholder("Search events or colleges...").fill("");
  await page.locator("select").nth(1).selectOption("completed");
  await expect(page.getByRole("heading", { name: SEED_EVENTS.pitch })).toBeVisible();
  await expect(page.getByRole("heading", { name: SEED_EVENTS.infinite })).toHaveCount(0);
});

test("E2E-19 searching for a college name lists that college's events", async ({ page, factory, login }) => {
  await login(await factory.student());
  await page.goto("/student/dashboard");
  // The box says "Search events or colleges..."
  await page.getByPlaceholder("Search events or colleges...").fill("NIT Karnataka");
  await expect(page.getByRole("heading", { name: SEED_EVENTS.incident })).toBeVisible();
  await expect(page.getByRole("heading", { name: SEED_EVENTS.infinite })).toHaveCount(0);
});

test("E2E-12 the category filter starts at 'All Categories' and filters correctly", async ({ page, factory, login }) => {
  await login(await factory.student());
  await page.goto("/student/dashboard");
  const category = page.locator("select").first();
  await expect(category.locator("option:checked")).toHaveText("All Categories");
  await category.selectOption("Sports");
  await expect(page.getByRole("heading", { name: SEED_EVENTS.sportsMeet })).toBeVisible();
  await expect(page.getByRole("heading", { name: SEED_EVENTS.infinite })).toHaveCount(0);
});

test("E2E-13 an admin downloads the registrations of an event as CSV", async ({ page, factory, login }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId);
  const student = await factory.student({ name: "Csv Student" });
  await factory.registration(event.id, student.id, "approved");
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await dash.card(event.title).getByRole("button", { name: "Registrations" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toBe(`event-${event.id}-registrations.csv`);
  const csv = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  expect(csv).toContain(student.email);
  expect(csv).toContain('"approved"');
});

test("E2E-14 the super admin rejects an application and the applicant cannot log in", async ({ page, factory }) => {
  const pending = await factory.admin({ status: "pending_approval" });
  await new SuperAdminLoginPage(page).login(SUPER_ADMIN.email, SUPER_ADMIN.password);
  const card = page.locator("div.rounded-xl").filter({ has: page.getByRole("heading", { name: pending.collegeName }) });
  await card.getByRole("button", { name: "Reject" }).click();
  await expect(card).toHaveCount(0);
  expect((await factory.userByEmail(pending.email)).status).toBe("rejected");
  await page.context().clearCookies();
  await new AdminLoginPage(page).enterEmailAndOtp(factory, pending.email);
  await expect(toast(page, /rejected/i)).toBeVisible();
});

test("E2E-15 the super admin can suspend an active college admin from the console", async ({ page, factory }) => {
  const admin = await factory.admin();
  await new SuperAdminLoginPage(page).login(SUPER_ADMIN.email, SUPER_ADMIN.password);
  await page.getByRole("button", { name: "Active Colleges" }).click();
  const card = page.locator("div.rounded-xl").filter({ has: page.getByRole("heading", { name: admin.collegeName }) });
  page.once("dialog", (d) => d.accept());
  await card.getByRole("button", { name: /Suspend/ }).click();
  await expect.poll(async () => (await factory.userByEmail(admin.email)).status).toBe("suspended");
});

test("E2E-16 'Exit Platform & Erase Data' removes the college's data", async ({ page, factory, login, db }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId);
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await page.getByRole("button", { name: "Exit Platform & Erase Data" }).click();
  await page.getByRole("button", { name: "Confirm and Delete Forever" }).click();
  await expect(toast(page, /erased/i)).toBeVisible();
  await expect.poll(async () => (await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id))).length).toBe(0);
});

test("E2E-17 a college page lists its upcoming and past events", async ({ page, factory }) => {
  const college = await factory.college();
  const upcoming = await factory.event(college.id, { title: `Future ${unique("f")}` });
  const past = await factory.event(college.id, { title: `Past ${unique("p")}`, eventDate: daysFromNow(-5), registrationDeadline: daysFromNow(-7) });
  await page.goto(`/colleges/${college.id}`);
  await expect(page.getByRole("heading", { name: college.name })).toBeVisible();
  await expect(page.getByRole("heading", { name: upcoming.title })).toBeVisible();
  await page.getByRole("button", { name: /Past Events/ }).click();
  await expect(page.getByRole("heading", { name: past.title })).toBeVisible();
});

test("E2E-18 an admin uploads gallery photos for a finished event and they appear on the event page", async ({ page, factory, login, db }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId, { eventDate: daysFromNow(-2), registrationDeadline: daysFromNow(-4) });
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await dash.card(event.title).getByRole("button", { name: "Gallery" }).click();
  await dash.dialog().locator('input[type="file"]').setInputFiles([
    { name: "stage.png", mimeType: "image/png", buffer: png },
    { name: "crowd.png", mimeType: "image/png", buffer: png },
  ]);
  await dash.dialog().getByPlaceholder("Caption for all photos (Optional)").fill("Day one");
  await dash.dialog().getByRole("button", { name: "Add Photos" }).click();
  await expect(toast(page, "Photos added successfully")).toBeVisible();
  expect(await db.select().from(schema.eventPhotosTable).where(eq(schema.eventPhotosTable.eventId, event.id))).toHaveLength(2);
  await page.goto(`/events/${event.id}`);
  await expect(page.getByRole("heading", { name: "Event Gallery" })).toBeVisible();
  await expect(page.getByText("Day one")).toHaveCount(2);
});
