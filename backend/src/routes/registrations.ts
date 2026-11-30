import { Router } from "express";
import { db, registrationsTable, eventsTable, studentProfilesTable, usersTable, adminProfilesTable, collegesTable, reviewsTable } from "@workspace/db";
import { eq, and, ne, count, avg, inArray, sql } from "drizzle-orm";
import { getSessionUser, requireActiveAdmin } from "../lib/auth.js";
import { toCsv } from "../lib/validation.js";
import { sendRegistrationStatusEmail } from "../lib/mail.js";

const router = Router();

// POST /api/events/:eventId/register (student only)
router.post("/events/:eventId/register", async (req, res, next) => {
  try {
    const user = await getSessionUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });
    if (user.role !== "student" || user.status !== "active") return res.status(403).json({ error: "Only students can register for events" });

    const eventId = parseInt(req.params.eventId);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    // Check-then-insert must not interleave: two students taking the last seat
    // at the same moment, or one student double-clicking, would both pass the
    // checks. Locking the event row serialises registrations per event.
    const outcome = await db.transaction(async (tx) => {
      const locked = await tx.execute(sql`SELECT id FROM events WHERE id = ${eventId} FOR UPDATE`);
      if (!locked.rows.length) return { status: 404, error: "Event not found" } as const;

      const [event] = await tx
        .select({ event: eventsTable, collegeStatus: collegesTable.status })
        .from(eventsTable)
        .innerJoin(collegesTable, eq(eventsTable.collegeId, collegesTable.id))
        .where(eq(eventsTable.id, eventId))
        .limit(1);
      if (event.collegeStatus !== "active") return { status: 400, error: "This college is not active" } as const;
      if (event.event.registrationDeadline < new Date()) return { status: 400, error: "Registration deadline has passed" } as const;

      const existing = await tx.select({ id: registrationsTable.id }).from(registrationsTable).where(
        and(eq(registrationsTable.eventId, eventId), eq(registrationsTable.studentId, user.id))
      ).limit(1);
      if (existing.length) return { status: 400, error: "You are already registered for this event" } as const;

      // Rejected registrations do not hold a seat
      if (event.event.maxParticipants) {
        const [{ taken }] = await tx
          .select({ taken: count() })
          .from(registrationsTable)
          .where(and(eq(registrationsTable.eventId, eventId), ne(registrationsTable.status, "rejected")));
        if (Number(taken) >= event.event.maxParticipants) return { status: 400, error: "Event is at full capacity" } as const;
      }

      const [registration] = await tx.insert(registrationsTable).values({ eventId, studentId: user.id, status: "pending" }).returning();
      return { status: 201, registration, event: event.event } as const;
    });

    if (outcome.status !== 201) return res.status(outcome.status).json({ error: outcome.error });
    const { registration, event } = outcome;

    const studentProfile = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, user.id)).limit(1);

    return res.status(201).json({
      id: registration.id,
      eventId: registration.eventId,
      eventTitle: event.title,
      studentId: user.id,
      studentName: user.fullName,
      studentEmail: user.email,
      studentCollegeIdNumber: studentProfile[0]?.collegeIdNumber ?? "",
      status: registration.status,
      registeredAt: registration.registeredAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/student/registrations
router.get("/student/registrations", async (req, res, next) => {
  try {
    const user = await getSessionUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });
    if (user.role !== "student") return res.status(403).json({ error: "Forbidden" });

    const registrations = await db
      .select({
        id: registrationsTable.id,
        eventId: registrationsTable.eventId,
        eventTitle: eventsTable.title,
        studentId: registrationsTable.studentId,
        status: registrationsTable.status,
        registeredAt: registrationsTable.registeredAt,
      })
      .from(registrationsTable)
      .innerJoin(eventsTable, eq(registrationsTable.eventId, eventsTable.id))
      .where(eq(registrationsTable.studentId, user.id));

    const studentProfile = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, user.id)).limit(1);

    return res.json(registrations.map((r) => ({
      ...r,
      studentName: user.fullName,
      studentEmail: user.email,
      studentCollegeIdNumber: studentProfile[0]?.collegeIdNumber ?? "",
      registeredAt: r.registeredAt.toISOString(),
    })));
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/events (admin's own events)
router.get("/admin/events", async (req, res, next) => {
  try {
    // Active college admins only (a suspended admin's open session is refused)
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;
    const user = admin.user;

    const adminProfile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    if (!adminProfile.length || !adminProfile[0].collegeId) return res.json([]);

    const events = await db
      .select({
        id: eventsTable.id,
        title: eventsTable.title,
        description: eventsTable.description,
        category: eventsTable.category,
        venue: eventsTable.venue,
        eventDate: eventsTable.eventDate,
        registrationDeadline: eventsTable.registrationDeadline,
        maxParticipants: eventsTable.maxParticipants,
        thumbnailUrl: eventsTable.thumbnailUrl,
        parentEventId: eventsTable.parentEventId,
        previousEventId: eventsTable.previousEventId,
        collegeId: eventsTable.collegeId,
        collegeName: collegesTable.name,
        createdAt: eventsTable.createdAt,
      })
      .from(eventsTable)
      .innerJoin(collegesTable, eq(eventsTable.collegeId, collegesTable.id))
      .where(eq(eventsTable.collegeId, adminProfile[0].collegeId));

    if (!events.length) return res.json([]);

    const eventIds = events.map((e) => e.id);
    const now = new Date();

    // Batch fetch registration counts and review stats
    const [regCounts, reviewStats] = await Promise.all([
      db
        .select({ eventId: registrationsTable.eventId, cnt: count() })
        .from(registrationsTable)
        .where(and(inArray(registrationsTable.eventId, eventIds), ne(registrationsTable.status, "rejected")))
        .groupBy(registrationsTable.eventId),
      db
        .select({ eventId: reviewsTable.eventId, avgRating: avg(reviewsTable.rating), cnt: count() })
        .from(reviewsTable)
        .where(inArray(reviewsTable.eventId, eventIds))
        .groupBy(reviewsTable.eventId),
    ]);

    const regMap = new Map(regCounts.map((r) => [r.eventId, Number(r.cnt)]));
    const reviewMap = new Map(reviewStats.map((r) => [
      r.eventId,
      { avg: r.avgRating ? parseFloat(String(r.avgRating)) : null, count: Number(r.cnt) }
    ]));

    const result = events.map((event) => ({
      id: event.id,
      title: event.title,
      description: event.description,
      category: event.category,
      venue: event.venue,
      eventDate: event.eventDate.toISOString(),
      registrationDeadline: event.registrationDeadline.toISOString(),
      maxParticipants: event.maxParticipants ?? null,
      thumbnailUrl: event.thumbnailUrl ?? null,
      parentEventId: event.parentEventId ?? null,
      previousEventId: event.previousEventId ?? null,
      collegeId: event.collegeId,
      collegeName: event.collegeName,
      createdAt: event.createdAt.toISOString(),
      registeredCount: regMap.get(event.id) ?? 0,
      eventStatus: event.eventDate < now ? "completed" : "upcoming",
      averageRating: reviewMap.get(event.id)?.avg ?? null,
      reviewCount: reviewMap.get(event.id)?.count ?? 0,
    }));

    return res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/events/:eventId/registrations
router.get("/admin/events/:eventId/registrations", async (req, res, next) => {
  try {
    // Active college admins only (a suspended admin's open session is refused)
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;
    const user = admin.user;

    const eventId = parseInt(req.params.eventId);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    const adminProfile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    const events = await db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1);
    if (!events.length) return res.status(404).json({ error: "Event not found" });
    if (!adminProfile.length || adminProfile[0].collegeId !== events[0].collegeId) {
      return res.status(403).json({ error: "Not your event" });
    }

    const registrations = await db
      .select({
        id: registrationsTable.id,
        eventId: registrationsTable.eventId,
        studentId: registrationsTable.studentId,
        status: registrationsTable.status,
        registeredAt: registrationsTable.registeredAt,
        studentName: usersTable.fullName,
        studentEmail: usersTable.email,
      })
      .from(registrationsTable)
      .innerJoin(usersTable, eq(registrationsTable.studentId, usersTable.id))
      .where(eq(registrationsTable.eventId, eventId));

    const result = await Promise.all(
      registrations.map(async (r) => {
        const profile = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, r.studentId)).limit(1);
        return {
          ...r,
          eventTitle: events[0].title,
          studentCollegeIdNumber: profile[0]?.collegeIdNumber ?? "",
          registeredAt: r.registeredAt.toISOString(),
        };
      })
    );

    return res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/events/:eventId/registrations/export
router.get("/admin/events/:eventId/registrations/export", async (req, res, next) => {
  try {
    // Active college admins only (a suspended admin's open session is refused)
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;
    const user = admin.user;

    const eventId = parseInt(req.params.eventId);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    const adminProfile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    const events = await db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1);
    if (!events.length) return res.status(404).json({ error: "Event not found" });
    if (!adminProfile.length || adminProfile[0].collegeId !== events[0].collegeId) {
      return res.status(403).json({ error: "Not your event" });
    }

    const registrations = await db
      .select({
        id: registrationsTable.id,
        status: registrationsTable.status,
        registeredAt: registrationsTable.registeredAt,
        studentName: usersTable.fullName,
        studentEmail: usersTable.email,
        studentId: registrationsTable.studentId,
      })
      .from(registrationsTable)
      .innerJoin(usersTable, eq(registrationsTable.studentId, usersTable.id))
      .where(eq(registrationsTable.eventId, eventId));

    const result = await Promise.all(
      registrations.map(async (r) => {
        const profile = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, r.studentId)).limit(1);
        return {
          "Registration ID": r.id,
          "Student Name": r.studentName,
          "Email": r.studentEmail,
          "College ID Number": profile[0]?.collegeIdNumber ?? "N/A",
          "Status": r.status,
          "Registered At": r.registeredAt.toISOString(),
        };
      })
    );

    const headers = ["Registration ID", "Student Name", "Email", "College ID Number", "Status", "Registered At"];
    // Quotes are escaped and formula-like cells neutralised (CSV injection)
    const csvString = toCsv(headers, result);
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="event-${eventId}-registrations.csv"`);
    return res.send(csvString);
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/registrations/export (bulk export for multiple or all events)
router.get("/admin/registrations/export", async (req, res, next) => {
  try {
    // Active college admins only (a suspended admin's open session is refused)
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;
    const user = admin.user;

    const adminProfile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    if (!adminProfile.length || !adminProfile[0].collegeId) {
      return res.status(403).json({ error: "No college associated" });
    }
    const collegeId = adminProfile[0].collegeId;

    // Let's get the eventIds if provided
    const eventIdsParam = req.query.eventIds as string | undefined;
    
    // Get all events for the college
    const allEventsForCollege = await db.select({ id: eventsTable.id, title: eventsTable.title }).from(eventsTable).where(eq(eventsTable.collegeId, collegeId));
    const validEventIds = new Set(allEventsForCollege.map(e => e.id));
    const eventTitleMap = new Map(allEventsForCollege.map(e => [e.id, e.title]));

    let targetEventIds: number[] = [];
    if (eventIdsParam) {
      targetEventIds = eventIdsParam.split(",").map(Number).filter(id => !isNaN(id) && validEventIds.has(id));
    } else {
      targetEventIds = Array.from(validEventIds);
    }

    if (targetEventIds.length === 0) {
       return res.status(400).json({ error: "No valid events found to export." });
    }

    const registrations = await db
      .select({
        id: registrationsTable.id,
        eventId: registrationsTable.eventId,
        status: registrationsTable.status,
        registeredAt: registrationsTable.registeredAt,
        studentName: usersTable.fullName,
        studentEmail: usersTable.email,
        studentId: registrationsTable.studentId,
      })
      .from(registrationsTable)
      .innerJoin(usersTable, eq(registrationsTable.studentId, usersTable.id))
      .where(inArray(registrationsTable.eventId, targetEventIds));

    const result = await Promise.all(
      registrations.map(async (r) => {
        const profile = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, r.studentId)).limit(1);
        return {
          "Event Title": eventTitleMap.get(r.eventId) ?? "Unknown Event",
          "Registration ID": r.id,
          "Student Name": r.studentName,
          "Email": r.studentEmail,
          "College ID Number": profile[0]?.collegeIdNumber ?? "N/A",
          "Status": r.status,
          "Registered At": r.registeredAt.toISOString(),
        };
      })
    );

    const headers = ["Event Title", "Registration ID", "Student Name", "Email", "College ID Number", "Status", "Registered At"];
    // Quotes are escaped and formula-like cells neutralised (CSV injection)
    const csvString = toCsv(headers, result);
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="bulk-registrations.csv"`);
    return res.send(csvString);
  } catch (err) {
    next(err);
  }
});

router.put("/admin/registrations/:registrationId/status", async (req, res, next) => {
  try {
    // Active college admins only (a suspended admin's open session is refused)
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;
    const user = admin.user;

    const registrationId = parseInt(req.params.registrationId);
    if (isNaN(registrationId)) return res.status(400).json({ error: "Invalid registration ID" });

    const { status } = req.body;
    if (!["approved", "rejected"].includes(status)) {
      return res.status(400).json({ error: "Status must be 'approved' or 'rejected'" });
    }

    const regs = await db.select().from(registrationsTable).where(eq(registrationsTable.id, registrationId)).limit(1);
    if (!regs.length) return res.status(404).json({ error: "Registration not found" });

    const adminProfile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    const events = await db.select().from(eventsTable).where(eq(eventsTable.id, regs[0].eventId)).limit(1);
    if (!adminProfile.length || !events.length || adminProfile[0].collegeId !== events[0].collegeId) {
      return res.status(403).json({ error: "Not your event's registration" });
    }

    const [updated] = await db.update(registrationsTable).set({ status }).where(eq(registrationsTable.id, registrationId)).returning();
    if (!updated) throw new Error("Failed to update registration status");

    const student = await db.select().from(usersTable).where(eq(usersTable.id, updated.studentId)).limit(1);
    const profile = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, updated.studentId)).limit(1);

    if (student.length && student[0].email) {
      // Background email sending - don't await to avoid delaying response, but catch error
      sendRegistrationStatusEmail(student[0].email, events[0].title, status as "approved" | "rejected")
        .catch(e => console.error("Error sending status email:", e));
    }

    return res.json({
      id: updated.id,
      eventId: updated.eventId,
      eventTitle: events[0].title,
      studentId: updated.studentId,
      studentName: student[0]?.fullName ?? "",
      studentEmail: student[0]?.email ?? "",
      studentCollegeIdNumber: profile[0]?.collegeIdNumber ?? "",
      status: updated.status,
      registeredAt: updated.registeredAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
