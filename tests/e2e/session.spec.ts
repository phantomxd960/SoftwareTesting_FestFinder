/**
 * E2E: session-data testing.
 *
 * FestFinder keeps the login in an HttpOnly `session` cookie whose value is a
 * random token stored in the `sessions` table. These tests manipulate that
 * client-side session data (forged, expired, removed, swapped cookies and
 * faked /auth/me responses) and check how the app and the server react.
 * IDs SES-01 … SES-08.
 */
import { test, expect, schema, eq, daysFromNow, SUPER_ADMIN, cookie } from "../support/fixtures";
import { StudentLoginPage, waitForOtp } from "../support/pages";

test("SES-01 a forged session cookie is treated as logged out", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "session", value: "f".repeat(64), url: baseURL! }]);
  await page.goto("/student/dashboard");
  await expect(page.getByText(/Unauthorized access/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Student Portal" })).toBeVisible();
});

test("SES-02 the session cookie is HttpOnly: page scripts cannot read it", async ({ page, factory, context }) => {
  const student = await factory.student();
  await new StudentLoginPage(page).login(factory, student.email);
  const cookies = await context.cookies();
  const session = cookies.find((c) => c.name === "session");
  expect(session?.httpOnly).toBe(true);
  expect(await page.evaluate(() => document.cookie)).not.toContain("session=");
});

test("SES-03 an expired session is rejected", async ({ page, factory, context, baseURL }) => {
  const student = await factory.student();
  const token = await factory.session(student.id, daysFromNow(-1));
  await context.addCookies([{ name: "session", value: token, url: baseURL! }]);
  await page.goto("/student/dashboard");
  await expect(page.getByText(/Unauthorized access/)).toBeVisible();
});

test("SES-04 a session revoked on the server logs the user out on the next page load", async ({ page, factory, login, db }) => {
  const student = await factory.student();
  const token = await login(student);
  await page.goto("/student/dashboard");
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  await db.delete(schema.sessionsTable).where(eq(schema.sessionsTable.token, token));
  await page.reload();
  await expect(page.getByText(/Unauthorized access/)).toBeVisible();
});

test("SES-05 logging out in one tab logs the other tab out on its next request", async ({ page, factory, login, context }) => {
  const student = await factory.student();
  await login(student);
  const college = await factory.college();
  const event = await factory.event(college.id);
  await page.goto(`/events/${event.id}`);
  await expect(page.getByRole("button", { name: "Register Now" })).toBeEnabled();

  const other = await context.newPage();
  await other.goto("/student/dashboard");
  await other.getByTitle("Logout").click();
  await expect(other).toHaveURL(/\/$/);

  await page.getByRole("button", { name: "Register Now" }).click();
  await expect(page.locator("li[data-state=open]").filter({ hasText: "Registration Failed" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "Login to Register" })).toBeVisible();
});

test("SES-06 a student's valid session cannot open the admin or super admin dashboards", async ({ page, factory, login }) => {
  await login(await factory.student());
  await page.goto("/admin/dashboard");
  await expect(page.getByText("Unauthorized access")).toBeVisible();
  await page.goto("/superadmin/dashboard");
  await expect(page.getByText(/Unauthorized access/)).toBeVisible();
});

test("SES-07 a faked /auth/me response claiming super admin shows no platform data", async ({ page, factory, login }) => {
  const student = await factory.student();
  await login(student);
  // Client-side session data is rewritten so the UI believes the user is the super admin.
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ json: { id: student.id, email: student.email, name: "Fake Admin", role: "super_admin", status: "active" } }),
  );
  const refused: number[] = [];
  page.on("response", (r) => r.url().includes("/api/superadmin/") && refused.push(r.status()));
  await page.goto("/superadmin/dashboard");
  await expect(page.getByRole("heading", { name: "Master Console" })).toBeVisible();
  await expect(page.getByText("No pending admin requests.")).toBeVisible();
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  expect(refused.every((s) => s === 403)).toBe(true);
});

test("SES-08 a college admin suspended while logged in loses access to the dashboard", async ({ page, factory, login, request }) => {
  const admin = await factory.admin();
  const event = await factory.event(admin.collegeId, { title: `Suspension Check ${Date.now()}` });
  await factory.registration(event.id, (await factory.student()).id);
  await login(admin);
  await page.goto("/admin/dashboard");
  await expect(page.getByRole("heading", { name: "Admin Dashboard" })).toBeVisible();

  const sa = await factory.userByEmail(SUPER_ADMIN.email);
  const st = await factory.session(sa.id);
  expect((await request.put(`/api/superadmin/admins/${admin.id}/suspend`, { headers: cookie(st) })).status()).toBe(200);

  // Wait until the page has re-checked the session, then look at what it shows
  await Promise.all([page.waitForResponse("**/api/auth/me"), page.reload()]);
  await expect(page.getByText(/suspended|log in|unauthorized/i).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Admin Dashboard" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Registrations" })).toHaveCount(0);
});

test("SES-09 after an OTP login the browser keeps the session cookie (plain-HTTP deployment)", async ({ page, factory, context }) => {
  // The app is served over http://localhost here, as in a local or LAN demo.
  const student = await factory.student();
  const login = new StudentLoginPage(page);
  await login.goto();
  const before = await factory.otp(student.email);
  await login.requestOtp(student.email);
  await expect(login.otp()).toBeVisible();
  await login.otp().fill(await waitForOtp(factory, student.email, before));
  const [verify] = await Promise.all([page.waitForResponse("**/api/auth/student/verify-otp"), login.verify().click()]);
  expect(verify.status()).toBe(200);
  await expect.poll(async () => (await context.cookies()).some((c) => c.name === "session")).toBe(true);
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
});
