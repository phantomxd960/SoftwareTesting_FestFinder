/**
 * API tests: sign-up, OTP verification, login, sessions.
 * IDs API-01 … API-19 (see docs/report/test-cases).
 */
import { test, expect, cookie, otpLogin, sessionTokenFrom, unique, schema, eq, SUPER_ADMIN, daysFromNow } from "../support/fixtures";

const signupBody = (collegeId: number, overrides: Record<string, unknown> = {}) => ({
  fullName: "Test Student",
  contactNumber: "9876543210",
  collegeId,
  collegeEmail: `${unique("su")}@college.test`,
  collegeIdNumber: "IMT2023999",
  ...overrides,
});

test.describe("Student sign-up", () => {
  test("API-01 sign-up creates an unverified student with a 6-digit OTP", async ({ request, factory }) => {
    const college = await factory.college();
    const body = signupBody(college.id);
    const res = await request.post("/api/auth/student/signup", { data: body });
    expect(res.status()).toBe(201);

    const user = await factory.userByEmail(body.collegeEmail);
    expect(user).toMatchObject({ role: "student", emailVerified: false, fullName: "Test Student" });
    expect(user.emailVerifyToken).toMatch(/^\d{6}$/);
    expect(user.emailVerifyExpiry!.getTime()).toBeGreaterThan(Date.now());
    // The password hash is never a plain value
    expect(user.passwordHash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{128}$/);
  });

  test("API-02 the same email cannot sign up twice (409)", async ({ request, factory }) => {
    const college = await factory.college();
    const body = signupBody(college.id);
    expect((await request.post("/api/auth/student/signup", { data: body })).status()).toBe(201);
    const again = await request.post("/api/auth/student/signup", { data: { ...body, fullName: "Someone Else" } });
    expect(again.status()).toBe(409);
  });

  test("API-03 sign-up is refused for a college that is not approved", async ({ request, factory }) => {
    const suspended = await factory.college(undefined, "suspended");
    const res1 = await request.post("/api/auth/student/signup", { data: signupBody(suspended.id) });
    expect(res1.status()).toBe(400);
    const res2 = await request.post("/api/auth/student/signup", { data: signupBody(999999) });
    expect(res2.status()).toBe(400);
  });

  test("API-04 sign-up requires a valid college email address", async ({ request, factory }) => {
    const college = await factory.college();
    for (const bad of ["not-an-email", "a@b", "<script>@x.com"]) {
      const res = await request.post("/api/auth/student/signup", { data: signupBody(college.id, { collegeEmail: bad }) });
      expect(res.status(), `email "${bad}" should be rejected`).toBe(400);
    }
  });

  test("API-05 sign-up with missing required fields is rejected (400)", async ({ request, factory }) => {
    const college = await factory.college();
    for (const field of ["fullName", "collegeId", "collegeEmail", "collegeIdNumber"]) {
      const body: Record<string, unknown> = signupBody(college.id);
      delete body[field];
      const res = await request.post("/api/auth/student/signup", { data: body });
      expect(res.status(), `missing ${field}`).toBe(400);
    }
  });
});

test.describe("OTP verification", () => {
  test("API-06 correct OTP logs in and sets an HttpOnly session cookie; wrong OTP is refused", async ({ request, factory }) => {
    const college = await factory.college();
    const body = signupBody(college.id);
    await request.post("/api/auth/student/signup", { data: body });
    const otp = (await factory.otp(body.collegeEmail))!;
    const wrong = otp === "123456" ? "654321" : "123456";

    const bad = await request.post("/api/auth/student/verify-otp", { data: { email: body.collegeEmail, otp: wrong } });
    expect(bad.status()).toBe(401);

    const ok = await request.post("/api/auth/student/verify-otp", { data: { email: body.collegeEmail, otp } });
    expect(ok.status()).toBe(200);
    const setCookie = ok.headers()["set-cookie"];
    expect(setCookie).toMatch(/session=[a-f0-9]{64}/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const user = await factory.userByEmail(body.collegeEmail);
    expect(user.emailVerified).toBe(true);
    expect(user.emailVerifyToken).toBeNull();
  });

  test("API-07 an expired OTP is refused", async ({ request, factory, db }) => {
    const student = await factory.student();
    await db
      .update(schema.usersTable)
      .set({ emailVerifyToken: "111222", emailVerifyExpiry: new Date(Date.now() - 60_000) })
      .where(eq(schema.usersTable.id, student.id));
    const res = await request.post("/api/auth/student/verify-otp", { data: { email: student.email, otp: "111222" } });
    expect(res.status()).toBe(401);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/expired/i) });
  });

  test("API-08 an OTP can only be used once", async ({ request, factory }) => {
    const student = await factory.student();
    const first = await otpLogin(request, factory, student.email, "student");
    expect(first.status()).toBe(200);
    const otp = "000000";
    const second = await request.post("/api/auth/student/verify-otp", { data: { email: student.email, otp } });
    expect(second.status()).toBe(401);
  });

  test("API-09 OTP guessing is limited: after 3 wrong codes even the right code is refused", async ({ request, factory }) => {
    const student = await factory.student();
    await request.post("/api/auth/student/send-otp", { data: { email: student.email } });
    const otp = (await factory.otp(student.email))!;
    const wrongCodes = ["000001", "000002", "000003"].filter((c) => c !== otp);
    for (const code of wrongCodes) {
      await request.post("/api/auth/student/verify-otp", { data: { email: student.email, otp: code } });
    }
    // A 6-digit code has 900 000 values; without a limit it can be brute-forced.
    const res = await request.post("/api/auth/student/verify-otp", { data: { email: student.email, otp } });
    expect(res.status()).toBe(429);
  });

  test("API-10 a college admin awaiting approval cannot log in through the student OTP route", async ({ request, factory }) => {
    const pending = await factory.admin({ status: "pending_approval" });
    // The admin route issues an OTP to the pending admin (allowed)...
    expect((await request.post("/api/auth/admin/send-otp", { data: { email: pending.email } })).status()).toBe(200);
    const otp = await factory.otp(pending.email);
    // ...but redeeming it on the student route must not create a session.
    const res = await request.post("/api/auth/student/verify-otp", { data: { email: pending.email, otp } });
    expect(res.status()).not.toBe(200);
    expect(sessionTokenFrom(res)).toBeNull();
    expect((await factory.userByEmail(pending.email)).status).toBe("pending_approval");
  });

  test("API-11 a suspended college admin cannot log in or re-activate the account (student or admin OTP route)", async ({ request, factory }) => {
    const admin = await factory.admin({ status: "suspended" });
    await request.post("/api/auth/admin/send-otp", { data: { email: admin.email } });
    const otp = await factory.otp(admin.email);
    const viaStudent = await request.post("/api/auth/student/verify-otp", { data: { email: admin.email, otp } });
    expect(viaStudent.status()).not.toBe(200);
    expect((await factory.userByEmail(admin.email)).status).toBe("suspended");

    await request.post("/api/auth/admin/send-otp", { data: { email: admin.email } });
    const otp2 = await factory.otp(admin.email);
    const viaAdmin = await request.post("/api/auth/admin/verify-otp", { data: { email: admin.email, otp: otp2 } });
    expect(viaAdmin.status()).toBe(401);
    expect(sessionTokenFrom(viaAdmin)).toBeNull();
  });

  test("API-51 a pending admin cannot activate the account with the bare-code verify-email link", async ({ request, factory }) => {
    const pending = await factory.admin({ status: "pending_approval", emailVerified: false });
    await request.post("/api/auth/admin/send-otp", { data: { email: pending.email } });
    const otp = await factory.otp(pending.email);
    await request.get(`/api/auth/verify-email?token=${otp}`);
    expect((await factory.userByEmail(pending.email)).status).toBe("pending_approval");
  });

  test("API-12 the phone.email callback only fetches from the phone.email provider", async ({ request }) => {
    // The server downloads whatever URL the client sends and logs in the email
    // found there. Any other host must be refused before any request is made.
    const res = await request.post("/api/auth/phone-email/verify", {
      data: { user_json_url: "https://attacker.invalid/user.json" },
    });
    expect(res.status()).toBe(400);
  });
});

test.describe("Login and sessions", () => {
  test("API-13 student send-otp: unknown email 404, admin email 403", async ({ request, factory }) => {
    const unknown = await request.post("/api/auth/student/send-otp", { data: { email: `${unique("nobody")}@x.test` } });
    expect(unknown.status()).toBe(404);
    const admin = await factory.admin();
    const wrongRole = await request.post("/api/auth/student/send-otp", { data: { email: admin.email } });
    expect(wrongRole.status()).toBe(403);
  });

  test("API-14 super admin login: wrong password 401, correct password returns a session", async ({ request }) => {
    const bad = await request.post("/api/auth/superadmin/login", { data: { email: SUPER_ADMIN.email, password: "wrong-password" } });
    expect(bad.status()).toBe(401);
    const ok = await request.post("/api/auth/superadmin/login", { data: SUPER_ADMIN });
    expect(ok.status()).toBe(200);
    expect(sessionTokenFrom(ok)).not.toBeNull();
    expect((await ok.json()).user.role).toBe("super_admin");
  });

  test("API-15 logout deletes the session on the server", async ({ request, factory, db }) => {
    const student = await factory.student();
    const token = await factory.session(student.id);
    expect((await request.get("/api/auth/me", { headers: cookie(token) })).status()).toBe(200);
    expect((await request.post("/api/auth/logout", { headers: cookie(token) })).status()).toBe(200);
    expect((await request.get("/api/auth/me", { headers: cookie(token) })).status()).toBe(401);
    const rows = await db.select().from(schema.sessionsTable).where(eq(schema.sessionsTable.token, token));
    expect(rows).toHaveLength(0);
  });

  test("API-16 /auth/me rejects missing, forged and expired session tokens", async ({ request, factory }) => {
    expect((await request.get("/api/auth/me")).status()).toBe(401);
    expect((await request.get("/api/auth/me", { headers: cookie("a".repeat(64)) })).status()).toBe(401);
    const student = await factory.student();
    const expired = await factory.session(student.id, daysFromNow(-1));
    expect((await request.get("/api/auth/me", { headers: cookie(expired) })).status()).toBe(401);
  });
});

test.describe("College admin sign-up", () => {
  const adminBody = (collegeName: string) => ({
    fullName: "Applicant",
    email: `${unique("apply")}@college.test`,
    collegeName,
    contactNumber: "9876543210",
    designation: "Cultural Secretary",
  });

  test("API-17 sign-up creates a pending admin; the account cannot log in before approval", async ({ request, factory }) => {
    const body = adminBody(`New College ${unique("nc")}`);
    expect((await request.post("/api/auth/admin/signup", { data: body })).status()).toBe(201);
    const user = await factory.userByEmail(body.email);
    expect(user).toMatchObject({ role: "college_admin", status: "pending_approval" });

    const otp = await factory.otp(body.email);
    const res = await request.post("/api/auth/admin/verify-otp", { data: { email: body.email, otp } });
    expect(res.status()).toBe(401);
    expect(sessionTokenFrom(res)).toBeNull();
  });

  test("API-18 only one admin per college, even if the name is typed in a different case", async ({ request, factory }) => {
    const name = `Unique Institute ${unique("ui")}`;
    expect((await request.post("/api/auth/admin/signup", { data: adminBody(name) })).status()).toBe(201);
    expect((await request.post("/api/auth/admin/signup", { data: adminBody(name) })).status()).toBe(409);
    const lower = await request.post("/api/auth/admin/signup", { data: adminBody(name.toLowerCase()) });
    expect(lower.status()).toBe(409);
    const padded = await request.post("/api/auth/admin/signup", { data: adminBody(`  ${name}  `) });
    expect(padded.status()).toBe(409);
  });

  test("API-19 someone else cannot overwrite a pending application by signing up with the same email", async ({ request, factory }) => {
    const body = adminBody(`Applicant College ${unique("ac")}`);
    await request.post("/api/auth/admin/signup", { data: body });
    const attacker = { ...body, fullName: "Mallory", contactNumber: "1111111111", collegeName: `Other ${unique("o")}` };
    const res = await request.post("/api/auth/admin/signup", { data: attacker });
    expect(res.status()).toBe(409);
    const user = await factory.userByEmail(body.email);
    expect(user.fullName).toBe("Applicant");
  });
});
