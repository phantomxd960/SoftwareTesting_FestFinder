/**
 * E2E: unauthorized access and role-based views. IDs ACC-01 … ACC-06.
 */
import { test, expect } from "../support/fixtures";
import { AdminDashboard } from "../support/pages";

test("ACC-01 a visitor who is not logged in cannot open any dashboard", async ({ page }) => {
  for (const path of ["/student/dashboard", "/admin/dashboard", "/superadmin/dashboard"]) {
    await page.goto(path);
    await expect(page.getByText(/Unauthorized access/), path).toBeVisible();
  }
});

test("ACC-02 a college admin cannot open the super admin console", async ({ page, factory, login }) => {
  await login(await factory.admin());
  await page.goto("/superadmin/dashboard");
  await expect(page.getByText(/Unauthorized access/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Master Console" })).toHaveCount(0);
});

test("ACC-03 a visitor can read an event but must log in to register", async ({ page, factory }) => {
  const college = await factory.college();
  const event = await factory.event(college.id, { title: `Public Event ${Date.now()}` });
  await page.goto(`/events/${event.id}`);
  await expect(page.getByRole("heading", { name: event.title })).toBeVisible();
  await expect(page.getByRole("button", { name: "Register Now" })).toHaveCount(0);
  await page.getByRole("link", { name: "Login to Register" }).click();
  await expect(page).toHaveURL(/\/student\/login$/);
});

test("ACC-04 an admin's dashboard lists only their own college's events", async ({ page, factory, login }) => {
  const admin = await factory.admin();
  const other = await factory.admin();
  const mine = await factory.event(admin.collegeId, { title: `Mine ${Date.now()}` });
  const theirs = await factory.event(other.collegeId, { title: `Theirs ${Date.now()}` });
  await login(admin);
  const dash = new AdminDashboard(page);
  await dash.goto();
  await expect(dash.card(mine.title)).toBeVisible();
  await expect(page.getByText(theirs.title)).toHaveCount(0);
});

test("ACC-05 the admin dashboard does not flash 'Unauthorized access' while the session is being checked", async ({ page, factory, login }) => {
  await login(await factory.admin());
  // Hold the session check back until the test has looked at the page
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await page.route("**/api/auth/me", async (route) => {
    await released;
    await route.continue();
  });
  await page.goto("/admin/dashboard");
  await expect(page.getByRole("navigation")).toBeVisible();
  // The page has rendered while the check is still pending
  expect(await page.getByText("Unauthorized access").count()).toBe(0);
  release();
  await expect(page.getByRole("heading", { name: "Admin Dashboard" })).toBeVisible();
});

test("ACC-06 the navigation bar matches the user's role", async ({ page, factory, login }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Student Portal" })).toBeVisible();
  await expect(page.getByRole("link", { name: "College Admin" })).toBeVisible();

  const admin = await factory.admin();
  await login(admin);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/admin/dashboard");
  await expect(page.getByText("college admin", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Student Portal" })).toHaveCount(0);
});
