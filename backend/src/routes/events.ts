import { Router } from "express";
import { db, eventsTable, collegesTable, registrationsTable, eventPhotosTable, reviewsTable, usersTable } from "@workspace/db";
import { eq, and, ne, or, ilike, count, avg, lt, gte, inArray } from "drizzle-orm";
import { getSessionUser, requireActiveAdmin } from "../lib/auth.js";
import { eventSchema, newEventSchema, reviewSchema, firstError, isAllowedImage } from "../lib/validation.js";
import { deleteEvents } from "../lib/cleanup.js";
import multer from "multer";
import path from "path";
import fs from "fs/promises";

const router = Router();
const upload = multer({
  dest: path.resolve(process.cwd(), "uploads"),
  limits: { fileSize: 5 * 1024 * 1024 },
  // Only real image types are stored and later served from /api/uploads
  fileFilter: (_req, file, cb) => {
    if (isAllowedImage(file)) return cb(null, true);
    cb(Object.assign(new Error("Only JPG, PNG, WEBP or GIF images are allowed"), { code: "INVALID_FILE_TYPE" }));
  },
});

const now = () => new Date();

/** Remove uploaded files when the request is rejected after multer stored them. */
async function discardUploads(req: { file?: Express.Multer.File; files?: unknown }) {
  const files = [req.file, ...(Array.isArray(req.files) ? req.files : [])].filter(Boolean) as Express.Multer.File[];
  await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
}

/** A parent/previous event must exist and belong to the same college. */
async function checkLinkedEvent(id: number | null, collegeId: number, label: string) {
  if (id === null) return null;
  const [linked] = await db.select({ collegeId: eventsTable.collegeId }).from(eventsTable).where(eq(eventsTable.id, id)).limit(1);
  if (!linked || linked.collegeId !== collegeId) return `${label} must be one of your college's events`;
  return null;
}

// Single query to get registration counts, avg ratings, and review counts for a list of event IDs
async function getEventStats(eventIds: number[]) {
  if (!eventIds.length) return new Map<number, { registeredCount: number; averageRating: number | null; reviewCount: number }>();

  const [regCounts, reviewStats] = await Promise.all([
    db
      .select({ eventId: registrationsTable.eventId, count: count() })
      .from(registrationsTable)
      .where(and(inArray(registrationsTable.eventId, eventIds), ne(registrationsTable.status, "rejected")))
      .groupBy(registrationsTable.eventId),
    db
      .select({ eventId: reviewsTable.eventId, avg: avg(reviewsTable.rating), count: count() })
      .from(reviewsTable)
      .where(inArray(reviewsTable.eventId, eventIds))
      .groupBy(reviewsTable.eventId),
  ]);

  const regMap = new Map(regCounts.map((r) => [r.eventId, Number(r.count)]));
  const reviewMap = new Map(reviewStats.map((r) => [r.eventId, { avg: r.avg ? parseFloat(String(r.avg)) : null, count: Number(r.count) }]));

  return new Map(
    eventIds.map((id) => [
      id,
      {
        registeredCount: regMap.get(id) ?? 0,
        averageRating: reviewMap.get(id)?.avg ?? null,
        reviewCount: reviewMap.get(id)?.count ?? 0,
      },
    ])
  );
}

function serializeEvent(event: any, collegeName: string, stats: { registeredCount: number; averageRating: number | null; reviewCount: number }) {
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    category: event.category,
    venue: event.venue,
    eventDate: event.eventDate instanceof Date ? event.eventDate.toISOString() : event.eventDate,
    registrationDeadline: event.registrationDeadline instanceof Date ? event.registrationDeadline.toISOString() : event.registrationDeadline,
    maxParticipants: event.maxParticipants ?? null,
    thumbnailUrl: event.thumbnailUrl ?? null,
    parentEventId: event.parentEventId ?? null,
    previousEventId: event.previousEventId ?? null,
    collegeId: event.collegeId,
    collegeName,
    registeredCount: stats.registeredCount,
    eventStatus: (event.eventDate instanceof Date ? event.eventDate : new Date(event.eventDate)) < now() ? "completed" : "upcoming",
    averageRating: stats.averageRating,
    reviewCount: stats.reviewCount,
    createdAt: event.createdAt instanceof Date ? event.createdAt.toISOString() : event.createdAt,
  };
}

// GET /api/events
router.get("/", async (req, res, next) => {
  try {
    const { college_id, category, search, status } = req.query as Record<string, string>;
    const n = now();

    const conditions: any[] = [eq(collegesTable.status, "active")];
    if (college_id !== undefined) {
      const id = Number(college_id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid college_id" });
      conditions.push(eq(eventsTable.collegeId, id));
    }
    if (category) conditions.push(eq(eventsTable.category, category));
    if (status !== undefined && !["upcoming", "completed", "all", ""].includes(status)) {
      return res.status(400).json({ error: "status must be upcoming or completed" });
    }
    if (status === "upcoming") conditions.push(gte(eventsTable.eventDate, n));
    if (status === "completed") conditions.push(lt(eventsTable.eventDate, n));

    if (typeof search === "string" && search.trim()) {
      // % and _ typed by the user are literal characters, not wildcards
      const pattern = `%${search.trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const parentMatches = await db.select({ id: eventsTable.id }).from(eventsTable).where(ilike(eventsTable.title, pattern));
      const pIds = parentMatches.map((p) => p.id);
      // The search box promises "events or colleges": match the college name too
      const matches = [ilike(eventsTable.title, pattern), ilike(collegesTable.name, pattern)];
      if (pIds.length > 0) matches.push(inArray(eventsTable.parentEventId, pIds));
      conditions.push(or(...matches));
    }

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
      .where(and(...conditions));

    const statsMap = await getEventStats(events.map((e) => e.id));
    const result = events.map((e) => serializeEvent(e, e.collegeName, statsMap.get(e.id) || { registeredCount: 0, averageRating: null, reviewCount: 0 }));
    return res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/events/:id
router.get("/:eventId", async (req, res, next) => {
  try {
    const eventId = parseInt(req.params.eventId);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    const [rows, photos, reviews, subEvents] = await Promise.all([
      db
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
        .where(eq(eventsTable.id, eventId))
        .limit(1),
      db.select().from(eventPhotosTable).where(eq(eventPhotosTable.eventId, eventId)),
      db
        .select({
          id: reviewsTable.id,
          eventId: reviewsTable.eventId,
          studentId: reviewsTable.studentId,
          studentName: usersTable.fullName,
          rating: reviewsTable.rating,
          review: reviewsTable.review,
          createdAt: reviewsTable.createdAt,
        })
        .from(reviewsTable)
        .innerJoin(usersTable, eq(reviewsTable.studentId, usersTable.id))
        .where(eq(reviewsTable.eventId, eventId)),
      db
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
        .where(eq(eventsTable.parentEventId, eventId)),
    ]);

    if (!rows.length) return res.status(404).json({ error: "Event not found" });

    const event = rows[0];
    const allEventIds = [eventId, ...subEvents.map(e => e.id)];
    const statsMap = await getEventStats(allEventIds);
    const stats = statsMap.get(eventId) || { registeredCount: 0, averageRating: null, reviewCount: 0 };
    const base = serializeEvent(event, event.collegeName, stats);

    return res.json({
      ...base,
      subEvents: subEvents.map(e => serializeEvent(e, e.collegeName, statsMap.get(e.id) || { registeredCount: 0, averageRating: null, reviewCount: 0 })),
      photos: photos.map((p) => ({
        id: p.id,
        eventId: p.eventId,
        photoUrl: p.photoUrl,
        caption: p.caption ?? null,
        uploadedAt: p.uploadedAt instanceof Date ? p.uploadedAt.toISOString() : p.uploadedAt,
      })),
      reviews: reviews.map((r) => ({
        id: r.id,
        eventId: r.eventId,
        studentId: r.studentId,
        studentName: r.studentName,
        rating: r.rating,
        review: r.review ?? null,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/events (admin only)
router.post("/", upload.single("thumbnail"), async (req, res, next) => {
  try {
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return discardUploads(req);

    const parsed = newEventSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      await discardUploads(req);
      return res.status(400).json({ error: firstError(parsed.error) });
    }
    const e = parsed.data;
    const linkError =
      (await checkLinkedEvent(e.parentEventId, admin.collegeId, "Parent event")) ??
      (await checkLinkedEvent(e.previousEventId, admin.collegeId, "Previous event"));
    if (linkError) {
      await discardUploads(req);
      return res.status(400).json({ error: linkError });
    }

    const thumbnailUrl = req.file ? `/api/uploads/${req.file.filename}` : null;

    // collegeId always comes from the admin's account, never from the request
    const [event] = await db.insert(eventsTable).values({
      title: e.title,
      description: e.description,
      category: e.category,
      venue: e.venue,
      eventDate: e.eventDate,
      registrationDeadline: e.registrationDeadline,
      maxParticipants: e.maxParticipants,
      parentEventId: e.parentEventId,
      previousEventId: e.previousEventId,
      thumbnailUrl,
      collegeId: admin.collegeId,
    }).returning();

    if (!event) throw new Error("Failed to create event");

    const [college] = await db.select().from(collegesTable).where(eq(collegesTable.id, event.collegeId)).limit(1);
    return res.status(201).json(serializeEvent(event, college?.name ?? "", { registeredCount: 0, averageRating: null, reviewCount: 0 }));
  } catch (err) {
    next(err);
  }
});

// PUT /api/events/:id (admin only)
router.put("/:eventId", upload.single("thumbnail"), async (req, res, next) => {
  try {
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return discardUploads(req);

    const eventId = parseInt(req.params.eventId as string);
    if (isNaN(eventId)) {
      await discardUploads(req);
      return res.status(400).json({ error: "Invalid event ID" });
    }

    const [existing] = await db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1);
    if (!existing || existing.collegeId !== admin.collegeId) await discardUploads(req);
    if (!existing) return res.status(404).json({ error: "Event not found" });
    if (existing.collegeId !== admin.collegeId) return res.status(403).json({ error: "Not your event" });

    // Edits may keep a date in the past (e.g. correcting a finished event)
    const parsed = eventSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      await discardUploads(req);
      return res.status(400).json({ error: firstError(parsed.error) });
    }
    const e = parsed.data;
    if (e.parentEventId === eventId || e.previousEventId === eventId) {
      await discardUploads(req);
      return res.status(400).json({ error: "An event cannot be linked to itself" });
    }
    const linkError =
      (await checkLinkedEvent(e.parentEventId, admin.collegeId, "Parent event")) ??
      (await checkLinkedEvent(e.previousEventId, admin.collegeId, "Previous event"));
    if (linkError) {
      await discardUploads(req);
      return res.status(400).json({ error: linkError });
    }
    if (e.maxParticipants !== null) {
      const [{ taken }] = await db.select({ taken: count() }).from(registrationsTable).where(and(eq(registrationsTable.eventId, eventId), ne(registrationsTable.status, "rejected")));
      if (Number(taken) > e.maxParticipants) {
        await discardUploads(req);
        return res.status(400).json({ error: `Max participants cannot be below the ${taken} existing registrations` });
      }
    }

    const thumbnailUrl = req.file ? `/api/uploads/${req.file.filename}` : undefined;
    if (thumbnailUrl && existing.thumbnailUrl) {
      const oldPath = path.resolve(process.cwd(), "uploads", path.basename(existing.thumbnailUrl));
      await fs.unlink(oldPath).catch(() => {});
    }

    const [updated] = await db.update(eventsTable).set({
      title: e.title,
      description: e.description,
      category: e.category,
      venue: e.venue,
      eventDate: e.eventDate,
      registrationDeadline: e.registrationDeadline,
      maxParticipants: e.maxParticipants,
      parentEventId: e.parentEventId,
      previousEventId: e.previousEventId,
      ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}),
      updatedAt: new Date(),
    }).where(eq(eventsTable.id, eventId)).returning();

    if (!updated) throw new Error("Failed to update event");

    const statsMap = await getEventStats([eventId]);
    const [college] = await db.select().from(collegesTable).where(eq(collegesTable.id, updated.collegeId)).limit(1);
    return res.json(serializeEvent(updated, college?.name ?? "", statsMap.get(eventId) || { registeredCount: 0, averageRating: null, reviewCount: 0 }));
  } catch (err) {
    next(err);
  }
});

// DELETE /api/events/:id (admin only)
router.delete("/:eventId", async (req, res, next) => {
  try {
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;

    const eventId = parseInt(req.params.eventId as string);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    const [existing] = await db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1);
    if (!existing) return res.status(404).json({ error: "Event not found" });
    if (existing.collegeId !== admin.collegeId) return res.status(403).json({ error: "Not your event" });

    // Removes registrations, reviews, photos AND bookmarks (a bookmarked event
    // could not be deleted before: foreign-key violation) in one transaction.
    await deleteEvents([eventId]);
    return res.json({ message: "Event deleted" });
  } catch (err) {
    next(err);
  }
});

// GET /api/events/:id/photos
router.get("/:eventId/photos", async (req, res, next) => {
  try {
    const eventId = parseInt(req.params.eventId as string);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });
    const photos = await db.select().from(eventPhotosTable).where(eq(eventPhotosTable.eventId, eventId));
    return res.json(photos.map((p) => ({
      id: p.id, eventId: p.eventId, photoUrl: p.photoUrl, caption: p.caption ?? null, uploadedAt: p.uploadedAt instanceof Date ? p.uploadedAt.toISOString() : p.uploadedAt,
    })));
  } catch (err) {
    next(err);
  }
});

// POST /api/events/:id/photos (admin only)
router.post("/:eventId/photos", upload.array("photos", 15), async (req, res, next) => {
  try {
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return discardUploads(req);

    const eventId = parseInt(req.params.eventId as string);
    const [existing] = isNaN(eventId) ? [] : await db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1);
    const reject = async (status: number, error: string) => {
      await discardUploads(req);
      return res.status(status).json({ error });
    };
    if (isNaN(eventId)) return reject(400, "Invalid event ID");
    if (!existing) return reject(404, "Event not found");
    if (existing.collegeId !== admin.collegeId) return reject(403, "Not your event");

    const caption = typeof req.body?.caption === "string" ? req.body.caption.trim().slice(0, 255) : "";
    const files = req.files as Express.Multer.File[] | undefined;

    if (!files || files.length === 0) return reject(400, "Missing photos");

    const currentPhotos = await db.select({ count: count() }).from(eventPhotosTable).where(eq(eventPhotosTable.eventId, eventId));
    const currentCount = Number(currentPhotos[0]?.count || 0);

    if (currentCount + files.length > 15) {
      return reject(400, `Cannot upload images. A maximum of 15 images is allowed. Currently has ${currentCount}.`);
    }

    const newPhotos = await db.insert(eventPhotosTable).values(
      files.map((file) => ({ eventId, photoUrl: `/api/uploads/${file.filename}`, caption: caption || null }))
    ).returning();

    return res.status(201).json(
      newPhotos.map((photo) => ({
        id: photo.id,
        eventId: photo.eventId,
        photoUrl: photo.photoUrl,
        caption: photo.caption ?? null,
        uploadedAt: photo.uploadedAt instanceof Date ? photo.uploadedAt.toISOString() : photo.uploadedAt,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// DELETE /api/events/:id/photos/:photoId (admin only)
router.delete("/:eventId/photos/:photoId", async (req, res, next) => {
  try {
    const admin = await requireActiveAdmin(req, res);
    if (!admin) return;

    const eventId = parseInt(req.params.eventId as string);
    const photoId = parseInt(req.params.photoId as string);
    if (isNaN(eventId) || isNaN(photoId)) return res.status(400).json({ error: "Invalid ID" });

    // The photo must belong to this event, and the event to the admin's college
    const [row] = await db
      .select({ photo: eventPhotosTable, collegeId: eventsTable.collegeId })
      .from(eventPhotosTable)
      .innerJoin(eventsTable, eq(eventPhotosTable.eventId, eventsTable.id))
      .where(and(eq(eventPhotosTable.id, photoId), eq(eventPhotosTable.eventId, eventId)))
      .limit(1);
    if (!row) return res.status(404).json({ error: "Photo not found" });
    if (row.collegeId !== admin.collegeId) return res.status(403).json({ error: "Not your event" });

    const filePath = path.resolve(process.cwd(), "uploads", path.basename(row.photo.photoUrl));
    await fs.unlink(filePath).catch(() => {});
    await db.delete(eventPhotosTable).where(eq(eventPhotosTable.id, photoId));
    return res.json({ message: "Photo deleted" });
  } catch (err) {
    next(err);
  }
});

// GET /api/events/:id/reviews
router.get("/:eventId/reviews", async (req, res, next) => {
  try {
    const eventId = parseInt(req.params.eventId);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    const reviews = await db
      .select({
        id: reviewsTable.id,
        eventId: reviewsTable.eventId,
        studentId: reviewsTable.studentId,
        studentName: usersTable.fullName,
        rating: reviewsTable.rating,
        review: reviewsTable.review,
        createdAt: reviewsTable.createdAt,
      })
      .from(reviewsTable)
      .innerJoin(usersTable, eq(reviewsTable.studentId, usersTable.id))
      .where(eq(reviewsTable.eventId, eventId));

    return res.json(reviews.map((r) => ({
      id: r.id, eventId: r.eventId, studentId: r.studentId, studentName: r.studentName,
      rating: r.rating, review: r.review ?? null, createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    })));
  } catch (err) {
    next(err);
  }
});

// POST /api/events/:id/reviews (student only, completed event, must have attended)
router.post("/:eventId/reviews", async (req, res, next) => {
  try {
    const user = await getSessionUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });
    if (user.role !== "student") return res.status(403).json({ error: "Only students can review events" });

    const eventId = parseInt(req.params.eventId);
    if (isNaN(eventId)) return res.status(400).json({ error: "Invalid event ID" });

    const [[event], [registration], [existing]] = await Promise.all([
      db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1),
      db.select().from(registrationsTable).where(
        and(eq(registrationsTable.eventId, eventId), eq(registrationsTable.studentId, user.id), eq(registrationsTable.status, "approved"))
      ).limit(1),
      db.select().from(reviewsTable).where(and(eq(reviewsTable.eventId, eventId), eq(reviewsTable.studentId, user.id))).limit(1),
    ]);

    if (!event) return res.status(404).json({ error: "Event not found" });
    if (event.eventDate > now()) return res.status(400).json({ error: "Can only review completed events" });
    if (!registration) return res.status(403).json({ error: "You must have an approved registration to review this event" });
    if (existing) return res.status(400).json({ error: "You have already reviewed this event" });

    const parsed = reviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: firstError(parsed.error) });
    const { rating, review } = parsed.data;

    const [created] = await db.insert(reviewsTable).values({ eventId, studentId: user.id, rating, review }).returning();
    if (!created) throw new Error("Failed to create review");

    return res.status(201).json({
      id: created.id, eventId: created.eventId, studentId: created.studentId,
      studentName: user.fullName, rating: created.rating, review: created.review ?? null,
      createdAt: created.createdAt instanceof Date ? created.createdAt.toISOString() : created.createdAt,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
