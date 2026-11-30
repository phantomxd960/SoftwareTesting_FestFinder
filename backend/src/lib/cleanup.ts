/**
 * Deleting events and colleges together with everything that references them.
 * Rows are removed child-first inside one transaction, so a failure leaves the
 * database unchanged. Uploaded files are removed afterwards.
 */
import path from "path";
import fs from "fs/promises";
import { inArray, eq, or } from "drizzle-orm";
import {
  db,
  eventsTable,
  eventPhotosTable,
  reviewsTable,
  registrationsTable,
  bookmarksTable,
  adminProfilesTable,
  sessionsTable,
  usersTable,
  collegesTable,
  loginAttemptsTable,
} from "@workspace/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function removeFiles(urls: (string | null)[]) {
  await Promise.all(
    urls
      .filter((u): u is string => !!u && u.startsWith("/api/uploads/"))
      .map((u) => fs.unlink(path.resolve(process.cwd(), "uploads", path.basename(u))).catch(() => {})),
  );
}

async function deleteEventsInTx(tx: Tx, eventIds: number[]) {
  if (!eventIds.length) return [] as (string | null)[];
  const photos = await tx.select({ url: eventPhotosTable.photoUrl }).from(eventPhotosTable).where(inArray(eventPhotosTable.eventId, eventIds));
  const thumbs = await tx.select({ url: eventsTable.thumbnailUrl }).from(eventsTable).where(inArray(eventsTable.id, eventIds));

  // Other events that point at these as parent / previous edition keep existing
  await tx.update(eventsTable).set({ parentEventId: null }).where(inArray(eventsTable.parentEventId, eventIds));
  await tx.update(eventsTable).set({ previousEventId: null }).where(inArray(eventsTable.previousEventId, eventIds));

  await tx.delete(reviewsTable).where(inArray(reviewsTable.eventId, eventIds));
  await tx.delete(eventPhotosTable).where(inArray(eventPhotosTable.eventId, eventIds));
  await tx.delete(registrationsTable).where(inArray(registrationsTable.eventId, eventIds));
  await tx.delete(bookmarksTable).where(inArray(bookmarksTable.eventId, eventIds));
  await tx.delete(eventsTable).where(inArray(eventsTable.id, eventIds));
  return [...photos.map((p) => p.url), ...thumbs.map((t) => t.url)];
}

export async function deleteEvents(eventIds: number[]) {
  const files = await db.transaction((tx) => deleteEventsInTx(tx, eventIds));
  await removeFiles(files);
}

/**
 * "Exit platform": remove a college, all of its events (with registrations,
 * reviews, photos, bookmarks), and the admin account that owns it.
 * Student accounts of that college are kept.
 */
export async function deleteCollegeAndAdmin(collegeId: number, adminUserId: number) {
  const files = await db.transaction(async (tx) => {
    const events = await tx.select({ id: eventsTable.id }).from(eventsTable).where(eq(eventsTable.collegeId, collegeId));
    const urls = await deleteEventsInTx(tx, events.map((e) => e.id));

    const [admin] = await tx.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, adminUserId));
    await tx.delete(sessionsTable).where(eq(sessionsTable.userId, adminUserId));
    await tx.delete(bookmarksTable).where(eq(bookmarksTable.userId, adminUserId));
    await tx.delete(adminProfilesTable).where(or(eq(adminProfilesTable.userId, adminUserId), eq(adminProfilesTable.collegeId, collegeId)));
    if (admin) await tx.delete(loginAttemptsTable).where(eq(loginAttemptsTable.email, admin.email));
    await tx.delete(usersTable).where(eq(usersTable.id, adminUserId));
    // The college row stays if students still reference it; it is suspended so
    // it no longer appears in sign-up or event listings.
    await tx.update(collegesTable).set({ status: "suspended" }).where(eq(collegesTable.id, collegeId));
    return urls;
  });
  await removeFiles(files);
}
