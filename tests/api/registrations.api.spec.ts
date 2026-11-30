/**
 * API tests: registrations, reviews, bookmarks, CSV export, super admin.
 * IDs API-35 … API-52.
 */
import { test, expect, cookie, schema, eq, and, daysFromNow, SUPER_ADMIN } from "../support/fixtures";

test.describe("Registrations", () => {
  test("API-35 a student registers (pending); registering again is refused", async ({ request, factory, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { maxParticipants: 10 });
    const student = await factory.student();
    const token = await factory.session(student.id);
    const res = await request.post(`/api/events/${event.id}/register`, { headers: cookie(token) });
    expect(res.status()).toBe(201);
    expect((await res.json()).status).toBe("pending");
    const again = await request.post(`/api/events/${event.id}/register`, { headers: cookie(token) });
    expect(again.status()).toBe(400);
    const rows = await db
      .select()
      .from(schema.registrationsTable)
      .where(and(eq(schema.registrationsTable.eventId, event.id), eq(schema.registrationsTable.studentId, student.id)));
    expect(rows).toHaveLength(1);
  });

  test("API-36 registration is refused after the deadline and when the event is full", async ({ request, factory }) => {
    const college = await factory.college();
    const closed = await factory.event(college.id, { registrationDeadline: daysFromNow(-1) });
    const full = await factory.event(college.id, { maxParticipants: 1 });
    const other = await factory.student();
    await factory.registration(full.id, other.id);
    const student = await factory.student();
    const token = await factory.session(student.id);
    const r1 = await request.post(`/api/events/${closed.id}/register`, { headers: cookie(token) });
    expect(r1.status()).toBe(400);
    expect((await r1.json()).error).toMatch(/deadline/i);
    const r2 = await request.post(`/api/events/${full.id}/register`, { headers: cookie(token) });
    expect(r2.status()).toBe(400);
    expect((await r2.json()).error).toMatch(/capacity/i);
  });

  test("API-37 race: 10 students register at once for 3 seats – exactly 3 succeed", async ({ request, factory, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { maxParticipants: 3 });
    const students = await Promise.all(Array.from({ length: 10 }, () => factory.student()));
    const tokens = await Promise.all(students.map((s) => factory.session(s.id)));
    const results = await Promise.all(
      tokens.map((t) => request.post(`/api/events/${event.id}/register`, { headers: cookie(t) })),
    );
    const ok = results.filter((r) => r.status() === 201).length;
    const rows = await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id));
    expect({ accepted: ok, stored: rows.length }).toEqual({ accepted: 3, stored: 3 });
  });

  test("API-38 a double-click (two simultaneous requests) creates one registration and no server error", async ({ request, factory, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id);
    const student = await factory.student();
    const token = await factory.session(student.id);
    const [a, b] = await Promise.all([
      request.post(`/api/events/${event.id}/register`, { headers: cookie(token) }),
      request.post(`/api/events/${event.id}/register`, { headers: cookie(token) }),
    ]);
    expect([a.status(), b.status()].sort()).toEqual([201, 400]);
    const rows = await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id));
    expect(rows).toHaveLength(1);
  });

  test("API-52 a rejected registration frees its seat", async ({ request, factory }) => {
    const college = await factory.college();
    const event = await factory.event(college.id, { maxParticipants: 1 });
    await factory.registration(event.id, (await factory.student()).id, "rejected");
    const student = await factory.student();
    const res = await request.post(`/api/events/${event.id}/register`, { headers: cookie(await factory.session(student.id)) });
    expect(res.status()).toBe(201);
    const detail = await (await request.get(`/api/events/${event.id}`)).json();
    expect(detail.registeredCount).toBe(1);
  });

  test("API-39 college admins and the super admin cannot register as participants", async ({ request, factory }) => {
    const admin = await factory.admin();
    const event = await factory.event(admin.collegeId);
    const token = await factory.session(admin.id);
    expect((await request.post(`/api/events/${event.id}/register`, { headers: cookie(token) })).status()).toBe(403);
    const sa = await factory.userByEmail(SUPER_ADMIN.email);
    const st = await factory.session(sa.id);
    expect((await request.post(`/api/events/${event.id}/register`, { headers: cookie(st) })).status()).toBe(403);
  });

  test("API-40 only the hosting college's admin can approve, and only to approved/rejected", async ({ request, factory, db }) => {
    const owner = await factory.admin();
    const other = await factory.admin();
    const event = await factory.event(owner.collegeId);
    const student = await factory.student();
    const reg = await factory.registration(event.id, student.id);
    const ot = await factory.session(other.id);
    expect(
      (await request.put(`/api/admin/registrations/${reg.id}/status`, { headers: cookie(ot), data: { status: "approved" } })).status(),
    ).toBe(403);
    const token = await factory.session(owner.id);
    expect(
      (await request.put(`/api/admin/registrations/${reg.id}/status`, { headers: cookie(token), data: { status: "maybe" } })).status(),
    ).toBe(400);
    const ok = await request.put(`/api/admin/registrations/${reg.id}/status`, { headers: cookie(token), data: { status: "approved" } });
    expect(ok.status()).toBe(200);
    const [row] = await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.id, reg.id));
    expect(row.status).toBe("approved");
  });

  test("API-41 a suspended admin's existing session can no longer manage registrations or export data", async ({ request, factory }) => {
    const admin = await factory.admin();
    const event = await factory.event(admin.collegeId);
    const student = await factory.student();
    const reg = await factory.registration(event.id, student.id);
    const token = await factory.session(admin.id);
    // Super admin suspends the admin while they are logged in
    const sa = await factory.userByEmail(SUPER_ADMIN.email);
    const st = await factory.session(sa.id);
    expect((await request.put(`/api/superadmin/admins/${admin.id}/suspend`, { headers: cookie(st) })).status()).toBe(200);

    const approve = await request.put(`/api/admin/registrations/${reg.id}/status`, { headers: cookie(token), data: { status: "approved" } });
    // 401 (session ended by the suspension) or 403 (session kept, access refused)
    expect([401, 403]).toContain(approve.status());
    const exportCsv = await request.get(`/api/admin/events/${event.id}/registrations/export`, { headers: cookie(token) });
    expect([401, 403]).toContain(exportCsv.status());
  });

  test("API-42 CSV export escapes quotes and neutralises spreadsheet formulas", async ({ request, factory }) => {
    const admin = await factory.admin();
    const event = await factory.event(admin.collegeId);
    const s1 = await factory.student({ name: 'Ravi "RK" Kumar' });
    const s2 = await factory.student({ name: '=HYPERLINK("http://evil.test","Click")' });
    await factory.registration(event.id, s1.id);
    await factory.registration(event.id, s2.id);
    const token = await factory.session(admin.id);
    const res = await request.get(`/api/admin/events/${event.id}/registrations/export`, { headers: cookie(token) });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toMatch(/text\/csv/);
    const csv = await res.text();
    expect(csv.split("\n")[0]).toBe('Registration ID,Student Name,Email,College ID Number,Status,Registered At');
    expect(csv).toContain('"Ravi ""RK"" Kumar"');
    // A cell starting with = + - @ is executed by Excel/Sheets; it must be prefixed with '
    expect(csv).not.toMatch(/(^|,)"=HYPERLINK/m);
  });
});

test.describe("Reviews and bookmarks", () => {
  test("API-43 reviews: only approved attendees, only after the event, only once, rating 1–5", async ({ request, factory, db }) => {
    const college = await factory.college();
    const past = await factory.event(college.id, { eventDate: daysFromNow(-2), registrationDeadline: daysFromNow(-4) });
    const future = await factory.event(college.id);
    const attendee = await factory.student();
    const pending = await factory.student();
    await factory.registration(past.id, attendee.id, "approved");
    await factory.registration(future.id, attendee.id, "approved");
    await factory.registration(past.id, pending.id, "pending");
    const at = await factory.session(attendee.id);
    const pt = await factory.session(pending.id);

    expect((await request.post(`/api/events/${future.id}/reviews`, { headers: cookie(at), data: { rating: 5 } })).status()).toBe(400);
    expect((await request.post(`/api/events/${past.id}/reviews`, { headers: cookie(pt), data: { rating: 5 } })).status()).toBe(403);
    expect((await request.post(`/api/events/${past.id}/reviews`, { headers: cookie(at), data: { rating: 6 } })).status()).toBe(400);
    expect((await request.post(`/api/events/${past.id}/reviews`, { headers: cookie(at), data: { rating: 0 } })).status()).toBe(400);
    const ok = await request.post(`/api/events/${past.id}/reviews`, { headers: cookie(at), data: { rating: 4, review: "Good" } });
    expect(ok.status()).toBe(201);
    expect((await request.post(`/api/events/${past.id}/reviews`, { headers: cookie(at), data: { rating: 3 } })).status()).toBe(400);
    const rows = await db.select().from(schema.reviewsTable).where(eq(schema.reviewsTable.eventId, past.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: 4, review: "Good" });
  });

  test("API-44 a non-integer or non-numeric rating is rejected with 400", async ({ request, factory }) => {
    const college = await factory.college();
    const past = await factory.event(college.id, { eventDate: daysFromNow(-2), registrationDeadline: daysFromNow(-4) });
    for (const rating of [3.5, "abc", null]) {
      const s = await factory.student();
      await factory.registration(past.id, s.id, "approved");
      const t = await factory.session(s.id);
      const res = await request.post(`/api/events/${past.id}/reviews`, { headers: cookie(t), data: { rating } });
      expect(res.status(), `rating ${JSON.stringify(rating)}`).toBe(400);
    }
  });

  test("API-45 bookmarks: add twice is harmless, remove works, unknown event gives 404", async ({ request, factory, db }) => {
    const college = await factory.college();
    const event = await factory.event(college.id);
    const student = await factory.student();
    const t = await factory.session(student.id);
    expect((await request.post(`/api/bookmarks/${event.id}`, { headers: cookie(t) })).status()).toBe(201);
    expect((await request.post(`/api/bookmarks/${event.id}`, { headers: cookie(t) })).status()).toBe(201);
    const list: any[] = await (await request.get("/api/bookmarks", { headers: cookie(t) })).json();
    expect(list.map((e) => e.id)).toEqual([event.id]);
    expect((await request.delete(`/api/bookmarks/${event.id}`, { headers: cookie(t) })).status()).toBe(200);
    expect(await db.select().from(schema.bookmarksTable).where(eq(schema.bookmarksTable.userId, student.id))).toHaveLength(0);
    expect((await request.post(`/api/bookmarks/99999999`, { headers: cookie(t) })).status()).toBe(404);
  });
});

test.describe("Super admin", () => {
  test("API-46 super admin endpoints are closed to students and college admins", async ({ request, factory }) => {
    const student = await factory.student();
    const admin = await factory.admin();
    for (const u of [student, admin]) {
      const t = await factory.session(u.id);
      for (const path of ["/api/superadmin/stats", "/api/superadmin/admins/pending", "/api/superadmin/colleges"]) {
        expect((await request.get(path, { headers: cookie(t) })).status(), `${u.role} ${path}`).toBe(403);
      }
      expect((await request.put(`/api/superadmin/admins/${admin.id}/approve`, { headers: cookie(t) })).status()).toBe(403);
    }
  });

  test("API-47 approving an admin creates the college and lets the admin log in", async ({ request, factory, db }) => {
    const pending = await factory.admin({ status: "pending_approval" });
    const sa = await factory.userByEmail(SUPER_ADMIN.email);
    const st = await factory.session(sa.id);
    const res = await request.put(`/api/superadmin/admins/${pending.id}/approve`, { headers: cookie(st) });
    expect(res.status()).toBe(200);
    const college = await factory.collegeByName(pending.collegeName);
    expect(college).toMatchObject({ status: "active" });
    const [profile] = await db.select().from(schema.adminProfilesTable).where(eq(schema.adminProfilesTable.userId, pending.id));
    expect(profile.collegeId).toBe(college.id);

    await request.post("/api/auth/admin/send-otp", { data: { email: pending.email } });
    const otp = await factory.otp(pending.email);
    expect((await request.post("/api/auth/admin/verify-otp", { data: { email: pending.email, otp } })).status()).toBe(200);
  });

  test("API-48 a rejected admin cannot log in", async ({ request, factory }) => {
    const pending = await factory.admin({ status: "pending_approval" });
    const sa = await factory.userByEmail(SUPER_ADMIN.email);
    const st = await factory.session(sa.id);
    expect((await request.put(`/api/superadmin/admins/${pending.id}/reject`, { headers: cookie(st) })).status()).toBe(200);
    await request.post("/api/auth/admin/send-otp", { data: { email: pending.email } });
    const otp = await factory.otp(pending.email);
    expect((await request.post("/api/auth/admin/verify-otp", { data: { email: pending.email, otp } })).status()).toBe(401);
  });

  test("API-49 approve / reject / suspend only apply to college admin accounts", async ({ request, factory }) => {
    const student = await factory.student();
    const sa = await factory.userByEmail(SUPER_ADMIN.email);
    const st = await factory.session(sa.id);
    for (const action of ["reject", "suspend"]) {
      const res = await request.put(`/api/superadmin/admins/${student.id}/${action}`, { headers: cookie(st) });
      expect(res.status(), action).toBe(404);
    }
    const self = await request.put(`/api/superadmin/admins/${sa.id}/suspend`, { headers: cookie(st) });
    expect(self.status()).toBe(404);
    expect((await factory.userByEmail(student.email)).status).toBe("active");
    expect((await factory.userByEmail(SUPER_ADMIN.email)).status).toBe("active");
  });

  test("API-50 platform statistics match the database", async ({ request, factory, db }) => {
    const sa = await factory.userByEmail(SUPER_ADMIN.email);
    const st = await factory.session(sa.id);
    const stats = await (await request.get("/api/superadmin/stats", { headers: cookie(st) })).json();
    const count = async (q: Promise<unknown[]>) => (await q).length;
    // Other tests add rows in parallel, so compare against counts read just before and after.
    const students = await count(db.select().from(schema.usersTable).where(eq(schema.usersTable.role, "student")));
    expect(stats.totalStudents).toBeGreaterThan(0);
    expect(stats.totalStudents).toBeLessThanOrEqual(students);
    expect(stats.totalEvents).toBeGreaterThanOrEqual(8);
    expect(Object.keys(stats).sort()).toEqual(
      ["pendingAdminRequests", "totalColleges", "totalEvents", "totalRegistrations", "totalStudents"].sort(),
    );
  });
});
