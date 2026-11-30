/**
 * E2E: form validation (equivalence classes and boundary values).
 * IDs VAL-01 … VAL-12.
 */
import { test, expect, daysFromNow, schema, eq, SUPER_ADMIN } from "../support/fixtures";
import { StudentSignupPage, AdminDashboard, AdminSignupPage, localInput } from "../support/pages";

test.describe("Student sign-up form", () => {
  test("VAL-01 submitting an empty form shows an error for every required field and sends nothing", async ({ page }) => {
    const signup = new StudentSignupPage(page);
    await signup.goto();
    let sent = false;
    page.on("request", (r) => r.url().includes("/api/auth/student/signup") && (sent = true));
    await signup.submit().click();
    await expect(page.getByText("Full name is required")).toBeVisible();
    await expect(page.getByText("Valid contact number required")).toBeVisible();
    await expect(page.getByText("Valid college email required")).toBeVisible();
    await expect(page.getByText("ID number is required")).toBeVisible();
    expect(sent).toBe(false);
  });

  test("VAL-02 contact number boundary: 9 characters rejected, 10 accepted", async ({ page }) => {
    const signup = new StudentSignupPage(page);
    await signup.goto();
    await signup.contact().fill("987654321");
    await signup.submit().click();
    await expect(page.getByText("Valid contact number required")).toBeVisible();
    await signup.contact().fill("9876543210");
    await signup.submit().click();
    await expect(page.getByText("Valid contact number required")).toHaveCount(0);
  });

  test("VAL-03 a contact number must contain digits only", async ({ page }) => {
    const signup = new StudentSignupPage(page);
    await signup.goto();
    await signup.contact().fill("abcdefghij");
    await signup.submit().click();
    await expect(page.getByText("Valid contact number required")).toBeVisible();
  });

  test("VAL-04 the student must choose a college; none is pre-selected", async ({ page }) => {
    const signup = new StudentSignupPage(page);
    await signup.goto();
    // A pre-selected college means a student who skips the field is silently
    // registered at the first college in the list.
    await expect(signup.college()).toHaveValue("");
    await signup.fill({ name: "No College", contact: "9876543210", email: "nc@college.test", idNumber: "X12345" });
    await signup.submit().click();
    await expect(page.getByText("Please select a college")).toBeVisible();
  });

  test("VAL-05 malformed email and short name are rejected", async ({ page }) => {
    const signup = new StudentSignupPage(page);
    await signup.goto();
    // Name boundary: 1 character is too short
    await signup.fullName().fill("A");
    await signup.email().fill("asha@college.test");
    await signup.submit().click();
    await expect(page.getByText("Full name is required")).toBeVisible();
    // Malformed email: blocked by the browser's own email check or by the form
    await signup.fullName().fill("Asha");
    await signup.email().fill("asha@");
    await signup.submit().click();
    const browserBlocked = await signup.email().evaluate((el: HTMLInputElement) => !el.checkValidity());
    if (!browserBlocked) await expect(page.getByText("Valid college email required")).toBeVisible();
    await expect(page.getByText("Full name is required")).toHaveCount(0);
  });

  test("VAL-06 the OTP must be exactly 6 digits", async ({ page, factory }) => {
    const signup = new StudentSignupPage(page);
    const college = await factory.college();
    await signup.goto();
    await page.reload();
    await signup.fill({ name: "Otp Tester", contact: "9876543210", college: college.name, email: `otp${Date.now()}@college.test`, idNumber: "OTP001" });
    await signup.submit().click();
    await expect(signup.otp()).toBeVisible();
    await signup.otp().fill("12345");
    await signup.verify().click();
    await expect(page.getByText("OTP must be exactly 6 digits")).toBeVisible();
  });
});

test.describe("Event form", () => {
  async function openCreate(page: import("@playwright/test").Page) {
    const dash = new AdminDashboard(page);
    await dash.goto();
    await page.getByRole("button", { name: "Create Event" }).first().click();
    await expect(dash.dialog().getByRole("heading", { name: "Create New Event" })).toBeVisible();
    return dash;
  }

  test("VAL-07 title boundary: 2 characters rejected, 3 accepted", async ({ page, factory, login }) => {
    await login(await factory.admin());
    const dash = await openCreate(page);
    await dash.fillEventForm({ title: "AB" });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(page.getByText("Title must be at least 3 characters")).toBeVisible();
    await dash.fillEventForm({ title: "ABC" });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(page.getByText("Title must be at least 3 characters")).toHaveCount(0);
  });

  test("VAL-08 description boundary: 9 characters rejected, 10 accepted", async ({ page, factory, login }) => {
    await login(await factory.admin());
    const dash = await openCreate(page);
    await dash.fillEventForm({ description: "123456789" });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(page.getByText("Description must be at least 10 characters")).toBeVisible();
    await dash.fillEventForm({ description: "1234567890" });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(page.getByText("Description must be at least 10 characters")).toHaveCount(0);
  });

  test("VAL-09 the form refuses a registration deadline after the event date", async ({ page, factory, login, db }) => {
    const admin = await factory.admin();
    await login(admin);
    const dash = await openCreate(page);
    const title = `Deadline Check ${Date.now()}`;
    await dash.fillEventForm({
      title,
      category: "Technical",
      venue: "Hall B",
      description: "Deadline must not be after the event.",
      date: localInput(daysFromNow(5)),
      deadline: localInput(daysFromNow(8)),
    });
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(dash.dialog().getByText(/deadline/i).filter({ hasNotText: "Reg. Deadline" })).toBeVisible();
    expect(await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.title, title))).toHaveLength(0);
  });

  test("VAL-10 required event fields show messages when left empty", async ({ page, factory, login }) => {
    await login(await factory.admin());
    const dash = await openCreate(page);
    await dash.dialog().getByRole("button", { name: "Create Event" }).click();
    await expect(page.getByText("Venue is required")).toBeVisible();
    await expect(page.getByText("Event date is required")).toBeVisible();
    await expect(page.getByText("Deadline is required")).toBeVisible();
  });
});

test.describe("Other forms", () => {
  test("VAL-11 admin application and super admin login validate their inputs", async ({ page }) => {
    const signup = new AdminSignupPage(page);
    await signup.goto();
    await signup.collegeName().fill("AB");
    await signup.submit().click();
    await expect(page.getByText("College name is required")).toBeVisible();

    await page.goto("/superadmin/login");
    await page.getByRole("button", { name: "Authenticate" }).click();
    await expect(page.getByText("Password is required")).toBeVisible();
    await page.getByPlaceholder("admin@system.local").fill(SUPER_ADMIN.email);
    await page.getByRole("button", { name: "Authenticate" }).click();
    await expect(page.getByText("Please enter a valid email")).toHaveCount(0);
  });

  test("VAL-12 every form field has a label that is linked to it (accessible name)", async ({ page }) => {
    await page.goto("/student/signup");
    for (const name of ["Full Name", "Contact Number", "College", "College Email", "College ID Number"]) {
      await expect(page.getByLabel(name, { exact: true }), `field "${name}"`).toBeVisible();
    }
  });
});
