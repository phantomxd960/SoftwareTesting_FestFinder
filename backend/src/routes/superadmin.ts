import { Router } from "express";
import { db, usersTable, adminProfilesTable, collegesTable, eventsTable, registrationsTable, sessionsTable } from "@workspace/db";
import { eq, and, count, gte, sql } from "drizzle-orm";
import { getSessionUser } from "../lib/auth.js";
import { sendCollegeApprovalEmail } from "../lib/mail.js";

const router = Router();

/** The user with this id if it is a college admin account, else null. */
async function findCollegeAdmin(id: number) {
  const [u] = await db
    .select()
    .from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.role, "college_admin")))
    .limit(1);
  return u ?? null;
}

// Middleware: super admin check
router.use(async (req, res, next) => {
  try {
    const user = await getSessionUser(req);
    if (!user || user.role !== "super_admin") {
      return res.status(403).json({ error: "Super admin access required" });
    }
    (req as any).superAdmin = user;
    return next();
  } catch (err) {
    next(err);
  }
});

// GET /api/superadmin/admins/pending
router.get("/admins/pending", async (_req, res, next) => {
  try {
    const pendingAdmins = await db
      .select({
        id: usersTable.id,
        name: usersTable.fullName,
        email: usersTable.email,
        contactNumber: usersTable.contactNumber,
        status: usersTable.status,
        createdAt: usersTable.createdAt,
        collegeName: adminProfilesTable.collegeName,
        designation: adminProfilesTable.designation,
      })
      .from(usersTable)
      .innerJoin(adminProfilesTable, eq(adminProfilesTable.userId, usersTable.id))
      .where(eq(usersTable.status, "pending_approval"));

    return res.json(pendingAdmins.map((a) => ({
      ...a,
      contactNumber: a.contactNumber ?? "",
      designation: a.designation ?? null,
      createdAt: a.createdAt.toISOString(),
    })));
  } catch (err) {
    next(err);
  }
});

// PUT /api/superadmin/admins/:adminId/approve
router.put("/admins/:adminId/approve", async (req, res, next) => {
  try {
    const adminId = parseInt(req.params.adminId);
    if (isNaN(adminId)) return res.status(400).json({ error: "Invalid admin ID" });

    if (!(await findCollegeAdmin(adminId))) return res.status(404).json({ error: "Admin not found" });

    // Create or find the college
    const adminProfile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, adminId)).limit(1);
    if (!adminProfile.length) return res.status(400).json({ error: "Admin profile not found" });

    let collegeId: number;
    let collegeName = adminProfile[0].collegeName;

    let college = await db.select().from(collegesTable).where(sql`lower(${collegesTable.name}) = ${collegeName.toLowerCase()}`).limit(1);
    if (!college.length) {
      const [created] = await db.insert(collegesTable).values({ name: collegeName, status: "active" }).returning();
      if (!created) throw new Error("Failed to create college");
      collegeId = created.id;
    } else {
      await db.update(collegesTable).set({ status: "active" }).where(eq(collegesTable.id, college[0].id));
      collegeId = college[0].id;
    }

    // Update admin profile with college ID
    await db.update(adminProfilesTable).set({ collegeId: collegeId }).where(eq(adminProfilesTable.userId, adminId));

    await db.update(usersTable).set({ status: "active", updatedAt: new Date() }).where(eq(usersTable.id, adminId));

    const updatedRows = await db.select().from(usersTable).where(eq(usersTable.id, adminId)).limit(1);
    const profileRows = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, adminId)).limit(1);

    if (updatedRows.length && updatedRows[0].email) {
      // Background email
      sendCollegeApprovalEmail(updatedRows[0].email, profileRows[0]?.collegeName ?? "Your College")
        .catch(e => console.error("Error sending college approval email:", e));
    }

    if (!updatedRows.length) throw new Error("Failed to retrieve updated admin user");

    return res.json({
      id: updatedRows[0].id,
      name: updatedRows[0].fullName,
      email: updatedRows[0].email,
      contactNumber: updatedRows[0].contactNumber ?? "",
      collegeName: profileRows[0]?.collegeName ?? "",
      designation: profileRows[0]?.designation ?? null,
      status: updatedRows[0].status,
      createdAt: updatedRows[0].createdAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/superadmin/admins/:adminId/reject
router.put("/admins/:adminId/reject", async (req, res, next) => {
  try {
    const adminId = parseInt(req.params.adminId);
    if (isNaN(adminId)) return res.status(400).json({ error: "Invalid admin ID" });
    // Only college admin accounts can be rejected (not students or the super admin)
    if (!(await findCollegeAdmin(adminId))) return res.status(404).json({ error: "Admin not found" });

    await db.update(usersTable).set({ status: "rejected", updatedAt: new Date() }).where(eq(usersTable.id, adminId));
    await db.delete(sessionsTable).where(eq(sessionsTable.userId, adminId));

    const updated = await db.select().from(usersTable).where(eq(usersTable.id, adminId)).limit(1);
    const profile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, adminId)).limit(1);

    if (!updated.length) return res.status(404).json({ error: "Admin not found after update" });

    return res.json({
      id: updated[0].id,
      name: updated[0].fullName,
      email: updated[0].email,
      contactNumber: updated[0].contactNumber ?? "",
      collegeName: profile[0]?.collegeName ?? "",
      designation: profile[0]?.designation ?? null,
      status: updated[0].status,
      createdAt: updated[0].createdAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/superadmin/admins/:adminId/suspend
router.put("/admins/:adminId/suspend", async (req, res, next) => {
  try {
    const adminId = parseInt(req.params.adminId);
    if (isNaN(adminId)) return res.status(400).json({ error: "Invalid admin ID" });
    // Only college admin accounts can be suspended (not students or the super admin)
    if (!(await findCollegeAdmin(adminId))) return res.status(404).json({ error: "Admin not found" });

    await db.update(usersTable).set({ status: "suspended", updatedAt: new Date() }).where(eq(usersTable.id, adminId));
    // End the admin's open sessions immediately
    await db.delete(sessionsTable).where(eq(sessionsTable.userId, adminId));

    const updated = await db.select().from(usersTable).where(eq(usersTable.id, adminId)).limit(1);
    const profile = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, adminId)).limit(1);

    if (!updated.length) return res.status(404).json({ error: "Admin not found after update" });

    return res.json({
      id: updated[0].id,
      name: updated[0].fullName,
      email: updated[0].email,
      contactNumber: updated[0].contactNumber ?? "",
      collegeName: profile[0]?.collegeName ?? "",
      designation: profile[0]?.designation ?? null,
      status: updated[0].status,
      createdAt: updated[0].createdAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/superadmin/stats
router.get("/stats", async (_req, res, next) => {
  try {
    const [studentsCount] = await db.select({ count: count() }).from(usersTable).where(eq(usersTable.role, "student"));
    const [collegesCount] = await db.select({ count: count() }).from(collegesTable);
    const [eventsCount] = await db.select({ count: count() }).from(eventsTable);
    const [registrationsCount] = await db.select({ count: count() }).from(registrationsTable);
    const [pendingCount] = await db.select({ count: count() }).from(usersTable).where(eq(usersTable.status, "pending_approval"));

    return res.json({
      totalStudents: Number(studentsCount?.count) ?? 0,
      totalColleges: Number(collegesCount?.count) ?? 0,
      totalEvents: Number(eventsCount?.count) ?? 0,
      totalRegistrations: Number(registrationsCount?.count) ?? 0,
      pendingAdminRequests: Number(pendingCount?.count) ?? 0,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/superadmin/colleges
router.get("/colleges", async (_req, res, next) => {
  try {
    const colleges = await db.select().from(collegesTable).orderBy(collegesTable.name);
    const result = await Promise.all(
      colleges.map(async (college) => {
        const admins = await db
          .select({ id: usersTable.id, name: usersTable.fullName, status: usersTable.status })
          .from(adminProfilesTable)
          .innerJoin(usersTable, eq(adminProfilesTable.userId, usersTable.id))
          .where(eq(adminProfilesTable.collegeId, college.id))
          .limit(1);
        return {
          id: college.id,
          name: college.name,
          status: college.status,
          adminName: admins.length ? admins[0].name : null,
          // Lets the console suspend the college's admin account
          adminId: admins.length ? admins[0].id : null,
          adminStatus: admins.length ? admins[0].status : null,
          createdAt: college.createdAt.toISOString(),
        };
      })
    );
    return res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/superadmin/events
router.get("/events", async (_req, res, next) => {
  try {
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
        collegeId: eventsTable.collegeId,
        collegeName: collegesTable.name,
        createdAt: eventsTable.createdAt,
      })
      .from(eventsTable)
      .innerJoin(collegesTable, eq(eventsTable.collegeId, collegesTable.id))
      .where(gte(eventsTable.eventDate, new Date(new Date().setMonth(new Date().getMonth() - 6))));

    const result = await Promise.all(
      events.map(async (event) => {
        const counts = await db.select({ count: count() }).from(registrationsTable).where(eq(registrationsTable.eventId, event.id));
        return {
          ...event,
          eventDate: event.eventDate.toISOString(),
          registrationDeadline: event.registrationDeadline.toISOString(),
          createdAt: event.createdAt.toISOString(),
          registeredCount: Number(counts[0]?.count) ?? 0,
        };
      })
    );
    return res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
