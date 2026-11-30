/**
 * E2E: network failures and slow or broken server responses, injected with
 * page.route() and context.setOffline(). IDs NET-01 … NET-08.
 */
import { test, expect, toast, schema, eq } from "../support/fixtures";
import { StudentLoginPage } from "../support/pages";

test("NET-01 if the event list cannot be loaded the dashboard says so (not 'no events found')", async ({ page, factory, login }) => {
  await login(await factory.student());
  await page.route(/\/api\/events(\?.*)?$/, (route) => route.abort("failed"));
  await page.goto("/student/dashboard");
  await expect(page.getByText(/could not load|failed to load|something went wrong|try again/i)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("No events found matching your criteria.")).toHaveCount(0);
});

test("NET-02 a server error on the event page shows an error instead of an endless spinner", async ({ page, factory }) => {
  const college = await factory.college();
  const event = await factory.event(college.id);
  await page.route(`**/api/events/${event.id}`, (route) => route.fulfill({ status: 500, json: { error: "Internal Server Error" } }));
  await page.goto(`/events/${event.id}`);
  await expect(page.getByText(/could not load|something went wrong|error|try again/i).first()).toBeVisible({ timeout: 15_000 });
});

test("NET-03 a link to an event that does not exist shows 'not found'", async ({ page }) => {
  await page.goto("/events/987654321");
  await expect(page.getByText(/not found/i).first()).toBeVisible({ timeout: 15_000 });
});

test("NET-04 sending the OTP while offline shows a network error and keeps the form", async ({ page, context }) => {
  const login = new StudentLoginPage(page);
  await login.goto();
  await context.setOffline(true);
  await login.requestOtp("someone@college.test");
  await expect(toast(page, "Network error")).toBeVisible();
  await expect(login.email()).toHaveValue("someone@college.test");
  await context.setOffline(false);
});

test("NET-05 a gateway error page (502 HTML) is reported as a server problem, not a network problem", async ({ page }) => {
  await page.route("**/api/auth/student/send-otp", (route) =>
    route.fulfill({ status: 502, contentType: "text/html", body: "<html><body>Bad Gateway</body></html>" }),
  );
  const login = new StudentLoginPage(page);
  await login.goto();
  await login.requestOtp("someone@college.test");
  await expect(page.locator("li[data-state=open]")).toBeVisible();
  await expect(page.locator("li[data-state=open]")).not.toContainText("Network error");
});

test("NET-06 registering while offline fails visibly and saves nothing", async ({ page, factory, login, context, db }) => {
  const college = await factory.college();
  const event = await factory.event(college.id);
  await login(await factory.student());
  await page.goto(`/events/${event.id}`);
  await expect(page.getByRole("button", { name: "Register Now" })).toBeEnabled();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Register Now" }).click();
  await expect(toast(page, "Registration Failed")).toBeVisible();
  await context.setOffline(false);
  expect(await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id))).toHaveLength(0);
  await expect(page.getByRole("button", { name: "Register Now" })).toBeEnabled();
});

test("NET-07 a slow API shows loading placeholders, then the events", async ({ page, factory, login }) => {
  await login(await factory.student());
  await page.route(/\/api\/events(\?.*)?$/, async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue();
  });
  await page.goto("/student/dashboard");
  await expect(page.locator(".animate-pulse").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 3 }).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".animate-pulse")).toHaveCount(0);
});

test("NET-08 the login page still works when the third-party phone.email script cannot load", async ({ page, factory }) => {
  // The fixture already blocks phone.email; make sure the request was attempted and failed.
  const failed: string[] = [];
  page.on("requestfailed", (r) => r.url().includes("phone.email") && failed.push(r.url()));
  const student = await factory.student();
  await new StudentLoginPage(page).login(factory, student.email);
  expect(failed.length).toBeGreaterThan(0);
});
