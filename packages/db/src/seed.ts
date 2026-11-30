/**
 * Demo / test data for FestFinder.
 *
 *   pnpm db:seed          (from the project root; wipes and re-seeds DATABASE_URL)
 *
 * The same `seed()` function is used by the Playwright global setup to reset
 * the separate test database before every test run. All dates are relative to
 * "now", so the data never goes stale.
 */
import crypto from "crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  usersTable,
  studentProfilesTable,
  adminProfilesTable,
  collegesTable,
  eventsTable,
  registrationsTable,
  reviewsTable,
  bookmarksTable,
} from "./schema";

type Db = NodePgDatabase<any>;

const DAY = 24 * 60 * 60 * 1000;
const fromNow = (days: number, hour = 10) => {
  const d = new Date(Date.now() + days * DAY);
  d.setHours(hour, 0, 0, 0);
  return d;
};

/** Same scrypt format as backend/src/lib/auth.ts. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export const SUPER_ADMIN = {
  email: process.env.SUPER_ADMIN_EMAIL || "superadmin@festportal.com",
  password: process.env.SUPER_ADMIN_PASSWORD || "superadmin123",
};

export const SEED_COLLEGES = {
  iiitb: "IIIT Bangalore",
  nitk: "NIT Karnataka",
  christ: "Christ University",
} as const;

export const SEED_USERS = {
  adminIiitb: { email: "admin@iiitb.test", name: "Priya Sharma", college: SEED_COLLEGES.iiitb },
  adminNitk: { email: "admin@nitk.test", name: "Arjun Rao", college: SEED_COLLEGES.nitk },
  adminChrist: { email: "admin@christ.test", name: "Neha Joseph", college: SEED_COLLEGES.christ },
  pendingAdmin: { email: "admin@rvce.test", name: "Karthik N", college: "RV College of Engineering" },
  asha: { email: "asha@iiitb.test", name: "Asha Verma", college: SEED_COLLEGES.iiitb, idNo: "IMT2023001" },
  ravi: { email: "ravi@nitk.test", name: "Ravi Kumar", college: SEED_COLLEGES.nitk, idNo: "NITK21CS042" },
  meera: { email: "meera@christ.test", name: "Meera Pillai", college: SEED_COLLEGES.christ, idNo: "CU2022BCA17" },
} as const;

export const SEED_EVENTS = {
  infinite: "Infinite 2026 – Tech Fest",
  hackathon: "24h Hackathon",
  culturalNight: "Cultural Night",
  pitch: "Startup Pitch Day",
  incident: "Incident 2026",
  debate: "Inter-College Debate",
  sportsMeet: "Blossoms Sports Meet",
  designWorkshop: "UI/UX Design Workshop",
} as const;

/** Remove every row and reset id sequences. */
export async function resetDatabase(db: Db) {
  await db.execute(sql`
    TRUNCATE TABLE reviews, bookmarks, event_photos, registrations, events,
      student_profiles, admin_profiles, sessions, login_attempts, users, colleges
    RESTART IDENTITY CASCADE
  `);
}

export async function seed(db: Db) {
  await resetDatabase(db);

  const colleges = await db
    .insert(collegesTable)
    .values(Object.values(SEED_COLLEGES).map((name) => ({ name, status: "active" as const })))
    .returning();
  const collegeId = (name: string) => colleges.find((c) => c.name === name)!.id;

  const unusable = () => hashPassword(crypto.randomBytes(16).toString("hex"));

  // Super admin
  await db.insert(usersTable).values({
    email: SUPER_ADMIN.email,
    passwordHash: hashPassword(SUPER_ADMIN.password),
    fullName: "Super Admin",
    role: "super_admin",
    status: "active",
    emailVerified: true,
  });

  // College admins (active) and one pending application
  const userIds: Record<string, number> = {};
  for (const key of ["adminIiitb", "adminNitk", "adminChrist"] as const) {
    const u = SEED_USERS[key];
    const [row] = await db
      .insert(usersTable)
      .values({
        email: u.email,
        passwordHash: unusable(),
        fullName: u.name,
        contactNumber: "9876543210",
        role: "college_admin",
        status: "active",
        emailVerified: true,
      })
      .returning();
    userIds[key] = row.id;
    await db.insert(adminProfilesTable).values({
      userId: row.id,
      collegeName: u.college,
      collegeId: collegeId(u.college),
      designation: "Fest Coordinator",
    });
  }
  {
    const u = SEED_USERS.pendingAdmin;
    const [row] = await db
      .insert(usersTable)
      .values({
        email: u.email,
        passwordHash: unusable(),
        fullName: u.name,
        contactNumber: "9876501234",
        role: "college_admin",
        status: "pending_approval",
        emailVerified: true,
      })
      .returning();
    userIds.pendingAdmin = row.id;
    await db.insert(adminProfilesTable).values({
      userId: row.id,
      collegeName: u.college,
      designation: "Student Council President",
    });
  }

  // Students
  for (const key of ["asha", "ravi", "meera"] as const) {
    const u = SEED_USERS[key];
    const [row] = await db
      .insert(usersTable)
      .values({
        email: u.email,
        passwordHash: unusable(),
        fullName: u.name,
        contactNumber: "9123456780",
        role: "student",
        status: "active",
        emailVerified: true,
      })
      .returning();
    userIds[key] = row.id;
    await db.insert(studentProfilesTable).values({
      userId: row.id,
      collegeId: collegeId(u.college),
      collegeIdNumber: u.idNo,
    });
  }

  // Events
  const ev = async (v: {
    title: string;
    description: string;
    category: string;
    venue: string;
    college: string;
    date: Date;
    deadline: Date;
    max?: number | null;
    parentEventId?: number | null;
  }) => {
    const [row] = await db
      .insert(eventsTable)
      .values({
        title: v.title,
        description: v.description,
        category: v.category,
        venue: v.venue,
        eventDate: v.date,
        registrationDeadline: v.deadline,
        maxParticipants: v.max ?? null,
        parentEventId: v.parentEventId ?? null,
        collegeId: collegeId(v.college),
      })
      .returning();
    return row.id;
  };

  const infinite = await ev({
    title: SEED_EVENTS.infinite,
    description: "The annual technical festival of IIIT Bangalore: talks, workshops and competitions.",
    category: "Technical",
    venue: "IIITB Main Campus",
    college: SEED_COLLEGES.iiitb,
    date: fromNow(20),
    deadline: fromNow(15),
    max: 200,
  });
  const hackathon = await ev({
    title: SEED_EVENTS.hackathon,
    description: "Build something useful in 24 hours. Teams of up to four. Limited seats.",
    category: "Technical",
    venue: "Ramanujan Block, Lab 3",
    college: SEED_COLLEGES.iiitb,
    date: fromNow(21),
    deadline: fromNow(14),
    max: 2,
    parentEventId: infinite,
  });
  await ev({
    title: SEED_EVENTS.culturalNight,
    description: "Music, dance and drama performances by student clubs.",
    category: "Cultural",
    venue: "Open Air Theatre",
    college: SEED_COLLEGES.iiitb,
    date: fromNow(6, 18),
    deadline: fromNow(-1),
    max: 300,
  });
  const pitch = await ev({
    title: SEED_EVENTS.pitch,
    description: "Student founders pitch their ideas to a panel of investors.",
    category: "Management",
    venue: "Seminar Hall 1",
    college: SEED_COLLEGES.iiitb,
    date: fromNow(-30),
    deadline: fromNow(-35),
    max: 50,
  });
  const incident = await ev({
    title: SEED_EVENTS.incident,
    description: "One of the largest cultural festivals on the west coast of India.",
    category: "Cultural",
    venue: "NITK Beach Campus",
    college: SEED_COLLEGES.nitk,
    date: fromNow(25),
    deadline: fromNow(20),
    max: 500,
  });
  await ev({
    title: SEED_EVENTS.debate,
    description: "Parliamentary-style debate between colleges across Karnataka.",
    category: "Literary",
    venue: "NITK Library Auditorium",
    college: SEED_COLLEGES.nitk,
    date: fromNow(8),
    deadline: fromNow(5),
  });
  await ev({
    title: SEED_EVENTS.sportsMeet,
    description: "Athletics, football and basketball tournaments over two days.",
    category: "Sports",
    venue: "Christ University Ground",
    college: SEED_COLLEGES.christ,
    date: fromNow(12),
    deadline: fromNow(9),
    max: 120,
  });
  const design = await ev({
    title: SEED_EVENTS.designWorkshop,
    description: "Hands-on workshop on user research, wireframing and prototyping.",
    category: "Workshop",
    venue: "Christ University, Block II",
    college: SEED_COLLEGES.christ,
    date: fromNow(-10),
    deadline: fromNow(-12),
    max: 40,
  });

  // Registrations
  await db.insert(registrationsTable).values([
    { eventId: infinite, studentId: userIds.asha, status: "pending" },
    { eventId: infinite, studentId: userIds.ravi, status: "approved" },
    { eventId: hackathon, studentId: userIds.meera, status: "approved" },
    { eventId: hackathon, studentId: userIds.ravi, status: "pending" },
    { eventId: pitch, studentId: userIds.asha, status: "approved" },
    { eventId: design, studentId: userIds.meera, status: "approved" },
  ]);

  await db.insert(reviewsTable).values({
    eventId: design,
    studentId: userIds.meera,
    rating: 5,
    review: "Very practical session, loved the prototyping exercise.",
  });

  await db.insert(bookmarksTable).values({ userId: userIds.asha, eventId: incident });

  return { colleges, userIds };
}

// Run directly: tsx src/seed.ts
const isMain = process.argv[1]?.replace(/\\/g, "/").endsWith("/seed.ts");
if (isMain) {
  const { config } = await import("dotenv");
  const path = await import("path");
  config({ path: path.resolve(import.meta.dirname, "..", "..", "..", ".env"), quiet: true });
  const { db, pool } = await import("./index");
  seed(db)
    .then(() => {
      console.log("Database seeded.");
      console.log(`Super admin: ${SUPER_ADMIN.email} / ${SUPER_ADMIN.password}`);
      console.log("Students and college admins log in with an email OTP (printed in the server console).");
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
