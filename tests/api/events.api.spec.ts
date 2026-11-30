/**
 * API tests: events, photos and general API behaviour. IDs API-20 … API-34.
 */
import { test, expect, cookie, unique, schema, eq, daysFromNow, SEED_EVENTS } from "../support/fixtures";

const isoLocal = (d: Date) => d.toISOString();

function eventForm(o: Record<string, string | number | undefined> = {}) {
  return {
    title: `API Event ${unique("e")}`,
    description: "A test event created through the API.",
    category: "Technical",
    venue: "Hall A",
    eventDate: isoLocal(daysFromNow(15)),
    registrationDeadline: isoLocal(daysFromNow(10)),
    maxParticipants: "50",
    ...o,
  } as Record<string, string>;
}

test.describe("Listing and reading events", () => {
  test("API-20 event list shows only events of active colleges and supports filters", async ({ request, factory }) => {
    const active = await factory.college();
    const suspended = await factory.college(undefined, "suspended");
    const visible = await factory.event(active.id, { title: `Visible ${unique("v")}`, category: "Sports" });
    const hidden = await factory.event(suspended.id, { title: `Hidden ${unique("h")}` });
    const past = await factory.event(active.id, { title: `Past ${unique("p")}`, eventDate: daysFromNow(-3), registrationDeadline: daysFromNow(-5) });

    const all: any[] = await (await request.get("/api/events")).json();
    const ids = all.map((e) => e.id);
    expect(ids).toContain(visible.id);
    expect(ids).not.toContain(hidden.id);

    const sports: any[] = await (await request.get("/api/events?category=Sports")).json();
    expect(sports.every((e) => e.category === "Sports")).toBe(true);

    const upcoming: any[] = await (await request.get(`/api/events?status=upcoming&college_id=${active.id}`)).json();
    expect(upcoming.map((e) => e.id)).toEqual([visible.id]);
    const completed: any[] = await (await request.get(`/api/events?status=completed&college_id=${active.id}`)).json();
    expect(completed.map((e) => e.id)).toEqual([past.id]);
    expect(completed[0].eventStatus).toBe("completed");

    const search: any[] = await (await request.get(`/api/events?search=${encodeURIComponent(visible.title.toLowerCase())}`)).json();
    expect(search.map((e) => e.id)).toEqual([visible.id]);
  });

  test("API-21 event detail: unknown id 404, non-numeric id 400, sub-events included", async ({ request }) => {
    expect((await request.get("/api/events/99999999")).status()).toBe(404);
    expect((await request.get("/api/events/abc")).status()).toBe(400);
    const list: any[] = await (await request.get("/api/events")).json();
    const parent = list.find((e) => e.title === SEED_EVENTS.infinite);
    const detail = await (await request.get(`/api/events/${parent.id}`)).json();
    expect(detail.subEvents.map((s: any) => s.title)).toContain(SEED_EVENTS.hackathon);
  });

  test("API-54 invalid list filters return 400, and % in a search is a literal character", async ({ request, factory }) => {
    expect((await request.get("/api/events?college_id=abc")).status()).toBe(400);
    expect((await request.get("/api/events?status=soon")).status()).toBe(400);
    const college = await factory.college();
    await factory.event(college.id, { title: "Plain Title" });
    const percent: any[] = await (await request.get(`/api/events?college_id=${college.id}&search=%25`)).json();
    expect(percent).toHaveLength(0);
  });

  test("API-53 college detail matches the API contract (upcomingEvents / pastEvents)", async ({ request, factory }) => {
    const college = await factory.college();
    const future = await factory.event(college.id);
    const past = await factory.event(college.id, { eventDate: daysFromNow(-3), registrationDeadline: daysFromNow(-5) });
    const res = await request.get(`/api/colleges/${college.id}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    // packages/api-spec/openapi.yaml → CollegeDetail
    expect(body).toMatchObject({ id: college.id, name: college.name, upcomingEvents: expect.any(Array), pastEvents: expect.any(Array) });
    expect(body.upcomingEvents.map((e: any) => e.id)).toEqual([future.id]);
    expect(body.pastEvents.map((e: any) => e.id)).toEqual([past.id]);
    expect((await request.get("/api/colleges/99999999")).status()).toBe(404);
  });

  test("API-22 malformed JSON in a request body returns 400, not a server error", async ({ request }) => {
    const res = await request.post("/api/auth/student/send-otp", {
      headers: { "Content-Type": "application/json" },
      data: '{"email": "broken',
    });
    expect(res.status()).toBe(400);
  });

  test("API-23 unknown API routes return a JSON 404", async ({ request }) => {
    const res = await request.get("/api/does-not-exist");
    expect(res.status()).toBe(404);
    expect(res.headers()["content-type"]).toMatch(/application\/json/);
  });
});

test.describe("Creating, editing and deleting events", () => {
  test("API-24 creating an event needs a login (401) and an active college admin (403)", async ({ request, factory }) => {
    expect((await request.post("/api/events", { multipart: eventForm() })).status()).toBe(401);
    const student = await factory.student();
    const st = await factory.session(student.id);
    expect((await request.post("/api/events", { headers: cookie(st), multipart: eventForm() })).status()).toBe(403);
    const pending = await factory.admin({ status: "pending_approval" });
    const pt = await factory.session(pending.id);
    expect((await request.post("/api/events", { headers: cookie(pt), multipart: eventForm() })).status()).toBe(403);
  });

  test("API-25 an admin creates an event; it is stored for the admin's own college", async ({ request, factory, db }) => {
    const admin = await factory.admin();
    const other = await factory.college();
    const token = await factory.session(admin.id);
    const form: Record<string, string> = { ...eventForm(), collegeId: String(other.id) };
    const res = await request.post("/api/events", { headers: cookie(token), multipart: form });
    expect(res.status()).toBe(201);
    const created = await res.json();
    const [row] = await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, created.id));
    expect(row).toMatchObject({ title: form.title, venue: "Hall A", maxParticipants: 50, collegeId: admin.collegeId });
  });

  test("API-26 the registration deadline cannot be after the event date", async ({ request, factory }) => {
    const admin = await factory.admin();
    const token = await factory.session(admin.id);
    const res = await request.post("/api/events", {
      headers: cookie(token),
      multipart: eventForm({ eventDate: isoLocal(daysFromNow(5)), registrationDeadline: isoLocal(daysFromNow(9)) }),
    });
    expect(res.status()).toBe(400);
  });

  test("API-27 an event cannot be created with a date in the past", async ({ request, factory }) => {
    const admin = await factory.admin();
    const token = await factory.session(admin.id);
    const res = await request.post("/api/events", {
      headers: cookie(token),
      multipart: eventForm({ eventDate: isoLocal(daysFromNow(-2)), registrationDeadline: isoLocal(daysFromNow(-4)) }),
    });
    expect(res.status()).toBe(400);
  });

  test("API-28 invalid field values are rejected with 400 (not stored, no server error)", async ({ request, factory }) => {
    const admin = await factory.admin();
    const token = await factory.session(admin.id);
    const cases: Record<string, string>[] = [
      { maxParticipants: "abc" },
      { maxParticipants: "-5" },
      { category: "Gaming" },
      { title: "x".repeat(300) },
    ];
    for (const c of cases) {
      const res = await request.post("/api/events", { headers: cookie(token), multipart: eventForm(c) });
      expect(res.status(), JSON.stringify(c)).toBe(400);
    }
  });

  test("API-29 an admin cannot edit or delete another college's event", async ({ request, factory, db }) => {
    const owner = await factory.admin();
    const intruder = await factory.admin();
    const event = await factory.event(owner.collegeId);
    const token = await factory.session(intruder.id);
    const put = await request.put(`/api/events/${event.id}`, { headers: cookie(token), multipart: eventForm({ title: "Hacked" }) });
    expect(put.status()).toBe(403);
    const del = await request.delete(`/api/events/${event.id}`, { headers: cookie(token) });
    expect(del.status()).toBe(403);
    const [row] = await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id));
    expect(row.title).toBe(event.title);
  });

  test("API-30 deleting an event also removes its registrations, reviews and bookmarks", async ({ request, factory, db }) => {
    const admin = await factory.admin();
    const student = await factory.student({ collegeId: admin.collegeId });
    const event = await factory.event(admin.collegeId, { eventDate: daysFromNow(-1), registrationDeadline: daysFromNow(-2) });
    await factory.registration(event.id, student.id, "approved");
    await db.insert(schema.reviewsTable).values({ eventId: event.id, studentId: student.id, rating: 4 });
    await db.insert(schema.bookmarksTable).values({ userId: student.id, eventId: event.id });
    const token = await factory.session(admin.id);
    expect((await request.delete(`/api/events/${event.id}`, { headers: cookie(token) })).status()).toBe(200);
    expect(await db.select().from(schema.eventsTable).where(eq(schema.eventsTable.id, event.id))).toHaveLength(0);
    expect(await db.select().from(schema.registrationsTable).where(eq(schema.registrationsTable.eventId, event.id))).toHaveLength(0);
    expect(await db.select().from(schema.reviewsTable).where(eq(schema.reviewsTable.eventId, event.id))).toHaveLength(0);
    expect(await db.select().from(schema.bookmarksTable).where(eq(schema.bookmarksTable.eventId, event.id))).toHaveLength(0);
  });
});

test.describe("Event photos", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );

  test("API-31 an admin uploads photos to a completed event; they are stored and served", async ({ request, factory }) => {
    const admin = await factory.admin();
    const event = await factory.event(admin.collegeId, { eventDate: daysFromNow(-1), registrationDeadline: daysFromNow(-3) });
    const token = await factory.session(admin.id);
    const res = await request.post(`/api/events/${event.id}/photos`, {
      headers: cookie(token),
      multipart: { photos: { name: "stage.png", mimeType: "image/png", buffer: png }, caption: "Main stage" },
    });
    expect(res.status()).toBe(201);
    const [photo] = await res.json();
    expect(photo.caption).toBe("Main stage");
    const file = await request.get(photo.photoUrl);
    expect(file.status()).toBe(200);
  });

  test("API-32 non-image files are rejected by the photo upload", async ({ request, factory }) => {
    const admin = await factory.admin();
    const event = await factory.event(admin.collegeId, { eventDate: daysFromNow(-1), registrationDeadline: daysFromNow(-3) });
    const token = await factory.session(admin.id);
    const res = await request.post(`/api/events/${event.id}/photos`, {
      headers: cookie(token),
      multipart: {
        photos: { name: "page.html", mimeType: "text/html", buffer: Buffer.from("<script>alert(document.cookie)</script>") },
      },
    });
    expect(res.status()).toBe(400);
  });

  test("API-33 an admin cannot delete another college's photos", async ({ request, factory, db }) => {
    const owner = await factory.admin();
    const intruder = await factory.admin();
    const event = await factory.event(owner.collegeId, { eventDate: daysFromNow(-1), registrationDeadline: daysFromNow(-3) });
    const [photo] = await db
      .insert(schema.eventPhotosTable)
      .values({ eventId: event.id, photoUrl: "/api/uploads/not-a-real-file" })
      .returning();
    const token = await factory.session(intruder.id);
    const res = await request.delete(`/api/events/${event.id}/photos/${photo.id}`, { headers: cookie(token) });
    expect(res.status()).toBe(403);
    expect(await db.select().from(schema.eventPhotosTable).where(eq(schema.eventPhotosTable.id, photo.id))).toHaveLength(1);
  });

  test("API-34 at most 15 photos per event", async ({ request, factory, db }) => {
    const admin = await factory.admin();
    const event = await factory.event(admin.collegeId, { eventDate: daysFromNow(-1), registrationDeadline: daysFromNow(-3) });
    await db.insert(schema.eventPhotosTable).values(
      Array.from({ length: 14 }, (_, i) => ({ eventId: event.id, photoUrl: `/api/uploads/x${i}` })),
    );
    const token = await factory.session(admin.id);
    const two = await request.post(`/api/events/${event.id}/photos`, {
      headers: cookie(token),
      multipart: { photos: { name: "a.png", mimeType: "image/png", buffer: png } },
    });
    expect(two.status()).toBe(201); // 15th photo is allowed
    const more = await request.post(`/api/events/${event.id}/photos`, {
      headers: cookie(token),
      multipart: { photos: { name: "b.png", mimeType: "image/png", buffer: png } },
    });
    expect(more.status()).toBe(400);
  });
});
