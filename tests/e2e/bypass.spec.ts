/**
 * E2E: bypass testing.
 *
 * The browser enforces rules through form validation, disabled buttons and
 * hidden controls. Bypass tests deliberately get past those client-side checks
 * (by editing the DOM, rewriting the outgoing request with page.route, or
 * calling the API from the page) and check that the SERVER still enforces the
 * rule. IDs BYP-01 … BYP-11.
 */
import { test, expect, toast, unique, schema, eq, and, daysFromNow } from "../support/fixtures";
import { StudentSignupPage, AdminDashboard, AdminLoginPage, localInput } from "../support/pages";

/** Rewrite the JSON body of the next matching request. */
async function tamperJson(page: import("@playwright/test").Page, url: string | RegExp, change: (body: any) => any) {
  await page.route(url, async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    await route.continue({ postData: JSON.stringify(change(body)) });
  });
}

test.describe("Sign-up requests", () => {
  test("BYP-01 an invalid email injected after client validation is rejected by the server", async ({ page, factory }) => {
    const college = await factory.college();
    const signup = new StudentSignupPage(page);
    await signup.goto();
    await signup.fill({ name: "Bypass Email", contact: "9876543210", college: college.name, email: `${unique("ok")}@college.test`, idNumber: "BYP001" });
    const injected = `not-an-email-${unique("x")}`;
    await tamperJson(page, "**/api/auth/student/signup", (b) => ({ ...b, collegeEmail: injected }));
    await signup.submit().click();
    await expect(toast(page, "Registration failed")).toBeVisible();
    expect(await factory.userByEmail(injected)).toBeUndefined();
  });

  test("BYP-02 extra fields (role, status, emailVerified) injected into sign-up are ignored", async ({ page, factory }) => {
    const college = await factory.college();
    const signup = new StudentSignupPage(page);
    const email = `${unique("role")}@college.test`;
    await signup.goto();
    await signup.fill({ name: "Wannabe Admin", contact: "9876543210", college: college.name, email, idNumber: "BYP002" });
    await tamperJson(page, "**/api/auth/student/signup", (b) => ({ ...b, role: "super_admin", status: "active", emailVerified: true }));
    await signup.submit().click();
    await expect(signup.otp()).toBeVisible();
    const user = await factory.userByEmail(email);
    expect(user).toMatchObject({ role: "student", emailVerified: false });
  });

  test("BYP-03 a college id swapped to a suspended college is rejected", async ({ page, factory }) => {
    const active = await factory.college();
    const suspended = await factory.college(undefined, "suspended");
    const signup = new StudentSignupPage(page);
    const email = `${unique("swap")}@college.test`;
    await signup.goto();
    await signup.fill({ name: "College Swap", contact: "9876543210", college: active.name, email, idNumber: "BYP003" });
    await tamperJson(page, "**/api/auth/student/signup", (b) => ({ ...b, collegeId: suspended.id }));
    await signup.submit().click();
    await expect(toast(page, /unapproved college/i)).toBeVisible();
    expect(await factory.userByEmail(email)).toBeUndefined();
  });

  test("BYP-04 a pending admin cannot reach the dashboard by redirecting the OTP check to the student route", async ({ page, factory }) => {
    const pending = await factory.admin({ status: "pending_approval" });
    await page.route("**/api/auth/admin/verify-otp", (route) =>
      route.continue({ url: route.request().url().replace("/admin/verify-otp", "/student/verify-otp") }),
    );
    await new AdminLoginPage(page).enterEmailAndOtp(factory, pending.email);
    await page.goto("/admin/dashboard");
    await expect(page.getByRole("heading", { name: "Admin Dashboard" })).toHaveCount(0);
    expect((await factory.userByEmail(pending.email)).status).toBe("pending_approval");
  });
});

test.describe("Event requests", () => {
  test("BYP-05 a deadline after the event date, injected into the create request, is rejected", async ({ page, factory, login, db }) => {
    const admin = await factory.admin();
    await login(admin);
    const dash = new AdminDashboard(page);
    await dash.goto();
    await page.getByRole("button", { name: "Create Event" }).first().click();
    const title = `Tampered Deadline ${unique("t")}`;
    await dash.fillEventForm({
      title,
      category: "Technical",
      venue: "Hall C",
      description: "Valid in the form, tampered on the wire.",
      date: localInput(daysFromNow(6)),
      deadline: localInput(daysFromNow(3)),
    });
    await page.route("**/api/events", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      // Multipart body: replace the deadline value
      const body = route.request().postDataBuffer()!.toString("latin1");
      const late = new Date(Date.now() + 9 * 86400000).toISOString();
      const tampered = body.replace(/(name="registrationDeadline"\r\n\r\n)[^\r]*/, `$1${late}`);
      await route.continue({ postData: Buffer.from(tampered, "latin1") });
    });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(toast(page, "Error")).toBeVisible();
    expect(await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.title, title))).toHaveLength(0);
  });

  test("BYP-06 a college id injected into the create request does not move the event to another college", async ({ page, factory, login, db }) => {
    const admin = await factory.admin();
    const victim = await factory.college();
    await login(admin);
    const dash = new AdminDashboard(page);
    await dash.goto();
    await page.getByRole("button", { name: "Create Event" }).first().click();
    const title = `Injected College ${unique("t")}`;
    await dash.fillEventForm({ title, category: "Technical", venue: "Hall D", description: "College id injected into multipart.", date: localInput(daysFromNow(6)), deadline: localInput(daysFromNow(3)) });
    await page.route("**/api/events", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const body = route.request().postDataBuffer()!.toString("latin1");
      const boundary = /^--([^\r]+)/.exec(body)![1];
      const extra = `--${boundary}\r\nContent-Disposition: form-data; name="collegeId"\r\n\r\n${victim.id}\r\n`;
      await route.continue({ postData: Buffer.from(extra + body, "latin1") });
    });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(toast(page, "Event created successfully!")).toBeVisible();
    const [row] = await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.title, title));
    expect(row.collegeId).toBe(admin.collegeId);
  });
});

test.describe("Disabled and hidden controls", () => {
  /**
   * Removing the `disabled` attribute is not enough in a React app: React
   * ignores clicks on elements it rendered as disabled. So the test first shows
   * the button stays inert, then sends the request the button would have sent
   * directly from the page (same cookies, same origin).
   */
  async function bypassDisabledRegister(page: import("@playwright/test").Page, name: string, eventId: number) {
    const button = page.getByRole("button", { name });
    await expect(button).toBeDisabled();
    await button.evaluate((el) => el.removeAttribute("disabled"));
    let sent = false;
    page.on("request", (r) => r.url().endsWith(`/api/events/${eventId}/register`) && (sent = true));
    await button.click();
    await page.waitForTimeout(500);
    expect(sent, "React still blocks the click").toBe(false);
    return page.evaluate(async (id) => {
      const r = await fetch(`/api/events/${id}/register`, { method: "POST" });
      return { status: r.status, body: await r.json() };
    }, eventId);
  }

  test("BYP-07 bypassing the disabled 'Registration Closed' button: the server still refuses", async ({ page, factory, login, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { registrationDeadline: daysFromNow(-1) });
    await login(await factory.student());
    await page.goto(`/events/${event.id}`);
    const res = await bypassDisabledRegister(page, "Registration Closed", event.id);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/deadline/i);
    expect(await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id))).toHaveLength(0);
  });

  test("BYP-08 bypassing the disabled 'Event Full' button: the server still refuses", async ({ page, factory, login, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { maxParticipants: 1 });
    await factory.registration(event.id, (await factory.student()).id);
    await login(await factory.student());
    await page.goto(`/events/${event.id}`);
    const res = await bypassDisabledRegister(page, "Event Full", event.id);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/capacity/i);
    const rows = await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id));
    expect(rows).toHaveLength(1);
  });

  test("BYP-09 a student who did not attend cannot post a review by calling the API from the page", async ({ page, factory, login, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { eventDate: daysFromNow(-2), registrationDeadline: daysFromNow(-4) });
    await login(await factory.student());
    await page.goto(`/events/${event.id}`);
    await expect(page.getByText("You must attend this event to leave a review.")).toBeVisible();
    const status = await page.evaluate(async (id) => {
      const r = await fetch(`/api/events/${id}/reviews`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rating: 5, review: "fake" }) });
      return r.status;
    }, event.id);
    expect(status).toBe(403);
    expect(await db.select().from(schema.reviewsTable).where(eq(schema.reviewsTable.eventId, event.id))).toHaveLength(0);
  });

  test("BYP-10 a rating changed to 9 in the review request is rejected", async ({ page, factory, login, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { eventDate: daysFromNow(-2), registrationDeadline: daysFromNow(-4) });
    const student = await factory.student();
    await factory.registration(event.id, student.id, "approved");
    await login(student);
    await page.goto(`/events/${event.id}`);
    await tamperJson(page, `**/api/events/${event.id}/reviews`, (b) => ({ ...b, rating: 9 }));
    await page.locator("section").filter({ hasText: "Leave your feedback" }).getByRole("button").nth(4).click();
    await page.getByRole("button", { name: "Submit Review" }).click();
    await expect(toast(page, "Failed to submit")).toBeVisible();
    const rows = await db
      .select()
      .from(schema.reviewsTable)
      .where(and(eq(schema.reviewsTable.eventId, event.id), eq(schema.reviewsTable.studentId, student.id)));
    expect(rows).toHaveLength(0);
  });

  test("BYP-11 a student calling admin and super admin endpoints from the browser is refused", async ({ page, factory, login }) => {
    await login(await factory.student());
    await page.goto("/student/dashboard");
    const statuses = await page.evaluate(async () => {
      const calls = [
        fetch("/api/admin/events"),
        fetch("/api/admin/registrations/export"),
        fetch("/api/superadmin/stats"),
        fetch("/api/superadmin/admins/1/approve", { method: "PUT" }),
      ];
      return Promise.all(calls.map((p) => p.then((r) => r.status)));
    });
    expect(statuses).toEqual([403, 403, 403, 403]);
  });
});
