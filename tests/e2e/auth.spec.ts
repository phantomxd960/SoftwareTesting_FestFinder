/**
 * E2E: registration and authentication for all three roles. IDs AUTH-01 … AUTH-11.
 */
import { test, expect, toast, unique, schema, eq, SUPER_ADMIN, SEED_COLLEGES } from "../support/fixtures";
import { StudentLoginPage, StudentSignupPage, AdminLoginPage, AdminSignupPage, SuperAdminLoginPage, waitForOtp } from "../support/pages";

test.describe("Student", () => {
  test("AUTH-01 a student signs up, verifies the emailed OTP and lands on the dashboard", async ({ page, factory }) => {
    test.slow();
    const signup = new StudentSignupPage(page);
    const email = `${unique("new")}@iiitb.test`;
    await signup.goto();
    await signup.fill({ name: "Kavya Iyer", contact: "9845012345", college: SEED_COLLEGES.iiitb, email, idNumber: "IMT2024010" });
    await signup.submit().click();

    await expect(toast(page, "OTP Sent")).toBeVisible();
    await expect(signup.otp()).toBeVisible();
    const user = await factory.userByEmail(email);
    expect(user).toMatchObject({ fullName: "Kavya Iyer", role: "student", emailVerified: false });

    await signup.otp().fill(await waitForOtp(factory, email));
    await signup.verify().click();
    await expect(page).toHaveURL(/\/student\/dashboard$/);
    await expect(page.getByRole("heading", { name: /Welcome, Kavya Iyer/ })).toBeVisible();
    expect((await factory.userByEmail(email)).emailVerified).toBe(true);
  });

  test("AUTH-02 a registered student logs in with an OTP", async ({ page, factory }) => {
    const student = await factory.student({ name: "Rohan Das" });
    await new StudentLoginPage(page).login(factory, student.email);
    await expect(page.getByRole("heading", { name: /Welcome, Rohan Das/ })).toBeVisible();
    await expect(page.getByText("student", { exact: true })).toBeVisible();
  });

  test("AUTH-03 a wrong OTP shows an error and keeps the student on the OTP step", async ({ page, factory }) => {
    const student = await factory.student();
    const login = new StudentLoginPage(page);
    await login.goto();
    await login.requestOtp(student.email);
    await expect(login.otp()).toBeVisible();
    const real = await waitForOtp(factory, student.email);
    await login.otp().fill(real === "000000" ? "111111" : "000000");
    await login.verify().click();
    await expect(toast(page, "Invalid OTP")).toBeVisible();
    await expect(page).toHaveURL(/\/student\/login$/);
    await expect(login.otp()).toBeVisible();
  });

  test("AUTH-04 an email with no account gets a clear message", async ({ page }) => {
    const login = new StudentLoginPage(page);
    await login.goto();
    await login.requestOtp(`${unique("ghost")}@nowhere.test`);
    await expect(toast(page, /No account found/)).toBeVisible();
    await expect(login.otp()).toHaveCount(0);
  });

  test("AUTH-11 'Resend OTP' issues a new code and the old code stops working", async ({ page, factory }) => {
    const student = await factory.student();
    const login = new StudentLoginPage(page);
    await login.goto();
    await login.requestOtp(student.email);
    const first = await waitForOtp(factory, student.email);
    await page.getByRole("button", { name: "Resend OTP" }).click();
    const second = await waitForOtp(factory, student.email, first);
    await login.otp().fill(first);
    await login.verify().click();
    await expect(toast(page, "Invalid OTP")).toBeVisible();
    await login.otp().fill(second);
    await login.verify().click();
    await expect(page).toHaveURL(/\/student\/dashboard$/);
  });
});

test.describe("College admin", () => {
  test("AUTH-05 a college admin applies, verifies the email and waits for approval", async ({ page, factory }) => {
    const signup = new AdminSignupPage(page);
    const email = `${unique("apply")}@college.test`;
    const college = `Presidency College ${unique("pc")}`;
    await signup.goto();
    await signup.fullName().fill("Anita Menon");
    await signup.email().fill(email);
    await signup.collegeName().fill(college);
    await signup.contact().fill("9886012345");
    await signup.designation().fill("Dean of Students");
    await signup.submit().click();

    await expect(signup.otp()).toBeVisible();
    await signup.otp().fill(await waitForOtp(factory, email));
    await signup.verify().click();
    await expect(page).toHaveURL(/\/admin\/pending$/);
    await expect(page.getByRole("heading", { name: "Approval Pending" })).toBeVisible();

    const user = await factory.userByEmail(email);
    expect(user).toMatchObject({ role: "college_admin", status: "pending_approval", emailVerified: true });
  });

  test("AUTH-06 an admin awaiting approval cannot open the dashboard", async ({ page, factory }) => {
    const pending = await factory.admin({ status: "pending_approval" });
    await new AdminLoginPage(page).enterEmailAndOtp(factory, pending.email);
    await expect(toast(page, /pending Super Admin approval/)).toBeVisible();
    await expect(page).not.toHaveURL(/\/admin\/dashboard/);
    await page.goto("/admin/dashboard");
    await expect(page.getByText("Unauthorized access")).toBeVisible();
  });

  test("AUTH-07 an approved admin logs in and sees the college dashboard", async ({ page, factory }) => {
    const admin = await factory.admin();
    await new AdminLoginPage(page).enterEmailAndOtp(factory, admin.email);
    await expect(page).toHaveURL(/\/admin\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Admin Dashboard" })).toBeVisible();
    await expect(page.getByText(admin.collegeName, { exact: true })).toBeVisible();
  });
});

test.describe("Super admin and sessions", () => {
  test("AUTH-08 super admin: wrong password is denied, correct password opens the console", async ({ page }) => {
    const login = new SuperAdminLoginPage(page);
    await login.login(SUPER_ADMIN.email, "not-the-password");
    await expect(toast(page, "Access Denied")).toBeVisible();
    await expect(page).toHaveURL(/\/superadmin\/login$/);
    await login.login(SUPER_ADMIN.email, SUPER_ADMIN.password);
    await expect(page).toHaveURL(/\/superadmin\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Master Console" })).toBeVisible();
  });

  test("AUTH-09 logout ends the session in the browser and on the server", async ({ page, factory, login, db }) => {
    const student = await factory.student();
    const token = await login(student);
    await page.goto("/student/dashboard");
    await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
    await page.getByTitle("Logout").click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("link", { name: "Student Portal" })).toBeVisible();
    await page.goto("/student/dashboard");
    await expect(page.getByText(/Unauthorized access/)).toBeVisible();
    expect(await db.select().from(schema.sessionsTable).where(eq(schema.sessionsTable.token, token))).toHaveLength(0);
  });

  test("AUTH-10 the session survives a page reload and a new tab", async ({ page, factory, context }) => {
    const student = await factory.student({ name: "Persistent User" });
    await new StudentLoginPage(page).login(factory, student.email);
    await page.reload();
    await expect(page.getByRole("heading", { name: /Welcome, Persistent User/ })).toBeVisible();
    const tab = await context.newPage();
    await tab.goto("/student/dashboard");
    await expect(tab.getByRole("heading", { name: /Welcome, Persistent User/ })).toBeVisible();
  });
});
