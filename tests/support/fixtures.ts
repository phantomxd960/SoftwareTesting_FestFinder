/**
 * Shared Playwright fixtures.
 *
 *  db       – Drizzle client on the test database. Used to set up data and to
 *             verify that actions in the UI/API really changed the database.
 *  factory  – creates isolated, uniquely named colleges, users and events for
 *             each test, so tests can run in parallel in three browsers.
 *  login    – session-data technique: creates a server-side session row and
 *             puts its token into the browser's `session` cookie, skipping the
 *             OTP login UI where login itself is not under test.
 *  otp      – reads the one-time password the server generated (the app emails
 *             it; in the test environment no email is sent).
 */
import { test as base, expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import crypto from "crypto";
import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { eq, and } from "drizzle-orm";
import * as schema from "@workspace/db/schema";
import { hashPassword, SEED_USERS, SEED_EVENTS, SEED_COLLEGES, SUPER_ADMIN } from "@workspace/db/seed";

export { expect, schema, eq, and, SEED_USERS, SEED_EVENTS, SEED_COLLEGES, SUPER_ADMIN };

export type Db = NodePgDatabase<typeof schema>;
export type User = typeof schema.usersTable.$inferSelect;
export type Event = typeof schema.eventsTable.$inferSelect;

const DAY = 24 * 60 * 60 * 1000;
export const daysFromNow = (d: number) => new Date(Date.now() + d * DAY);

let counter = 0;
export function unique(prefix = "t") {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${process.pid.toString(36)}${counter}${crypto.randomBytes(2).toString("hex")}`;
}

export class Factory {
  constructor(private db: Db) {}

  async college(name = `College ${unique("c")}`, status: "active" | "suspended" = "active") {
    const [c] = await this.db.insert(schema.collegesTable).values({ name, status }).returning();
    return c;
  }

  async collegeByName(name: string) {
    const [c] = await this.db.select().from(schema.collegesTable).where(eq(schema.collegesTable.name, name));
    return c;
  }

  async student(opts: { collegeId?: number; status?: User["status"]; emailVerified?: boolean; name?: string } = {}) {
    const id = unique("stu");
    const collegeId = opts.collegeId ?? (await this.college()).id;
    const [u] = await this.db
      .insert(schema.usersTable)
      .values({
        email: `${id}@student.test`,
        passwordHash: hashPassword(id),
        fullName: opts.name ?? `Student ${id.slice(-5)}`,
        contactNumber: "9000000001",
        role: "student",
        status: opts.status ?? "active",
        emailVerified: opts.emailVerified ?? true,
      })
      .returning();
    await this.db.insert(schema.studentProfilesTable).values({ userId: u.id, collegeId, collegeIdNumber: `ID-${id.slice(-6)}` });
    return u;
  }

  /** College admin. `status: "active"` also creates and links an active college. */
  async admin(opts: { status?: User["status"]; collegeName?: string; emailVerified?: boolean } = {}) {
    const id = unique("adm");
    const status = opts.status ?? "active";
    const collegeName = opts.collegeName ?? `College ${id}`;
    let collegeId: number | null = null;
    if (status === "active" || status === "suspended") {
      collegeId = (await this.collegeByName(collegeName))?.id ?? (await this.college(collegeName)).id;
    }
    const [u] = await this.db
      .insert(schema.usersTable)
      .values({
        email: `${id}@admin.test`,
        passwordHash: hashPassword(id),
        fullName: `Admin ${id.slice(-5)}`,
        contactNumber: "9000000002",
        role: "college_admin",
        status,
        emailVerified: opts.emailVerified ?? true,
      })
      .returning();
    await this.db.insert(schema.adminProfilesTable).values({ userId: u.id, collegeName, collegeId, designation: "Coordinator" });
    return Object.assign(u, { collegeId: collegeId!, collegeName });
  }

  async event(
    collegeId: number,
    o: Partial<{
      title: string;
      description: string;
      category: string;
      venue: string;
      eventDate: Date;
      registrationDeadline: Date;
      maxParticipants: number | null;
      parentEventId: number | null;
    }> = {},
  ): Promise<Event> {
    const [e] = await this.db
      .insert(schema.eventsTable)
      .values({
        title: o.title ?? `Event ${unique("ev")}`,
        description: o.description ?? "An automatically generated test event.",
        category: o.category ?? "Technical",
        venue: o.venue ?? "Main Auditorium",
        eventDate: o.eventDate ?? daysFromNow(10),
        registrationDeadline: o.registrationDeadline ?? daysFromNow(7),
        maxParticipants: o.maxParticipants === undefined ? null : o.maxParticipants,
        parentEventId: o.parentEventId ?? null,
        collegeId,
      })
      .returning();
    return e;
  }

  async registration(eventId: number, studentId: number, status: "pending" | "approved" | "rejected" = "pending") {
    const [r] = await this.db.insert(schema.registrationsTable).values({ eventId, studentId, status }).returning();
    return r;
  }

  /** Server-side session row, exactly like the app's createSession(). */
  async session(userId: number, expiresAt = daysFromNow(7)) {
    const token = crypto.randomBytes(32).toString("hex");
    await this.db.insert(schema.sessionsTable).values({ token, userId, expiresAt });
    return token;
  }

  async userByEmail(email: string) {
    const [u] = await this.db.select().from(schema.usersTable).where(eq(schema.usersTable.email, email));
    return u;
  }

  /** The current OTP the server stored for this user (what the email would contain). */
  async otp(email: string) {
    return (await this.userByEmail(email))?.emailVerifyToken ?? null;
  }
}

/** Session-data login: give the browser a valid `session` cookie for `user`. */
export async function loginAs(context: BrowserContext, factory: Factory, user: { id: number }, baseURL: string) {
  const token = await factory.session(user.id);
  await context.addCookies([{ name: "session", value: token, url: baseURL, httpOnly: true, sameSite: "Lax" }]);
  return token;
}

/** Cookie header for API-level requests. */
export const cookie = (token: string) => ({ Cookie: `session=${token}` });

/** Log in through the real OTP endpoints (API level). Returns the session token. */
export async function otpLogin(request: APIRequestContext, factory: Factory, email: string, role: "student" | "admin") {
  const sent = await request.post(`/api/auth/${role}/send-otp`, { data: { email } });
  expect(sent.status(), await sent.text()).toBe(200);
  const otp = await factory.otp(email);
  const res = await request.post(`/api/auth/${role}/verify-otp`, { data: { email, otp } });
  return res;
}

export function sessionTokenFrom(res: { headers(): Record<string, string> }) {
  const setCookie = res.headers()["set-cookie"] ?? "";
  return /session=([a-f0-9]+)/.exec(setCookie)?.[1] ?? null;
}

/** Toast notifications (Radix toast inside the notifications region). */
export function toast(page: Page, text: string | RegExp) {
  return page.locator("li[data-state=open]").filter({ hasText: text });
}

type Fixtures = { factory: Factory; login: (user: { id: number }) => Promise<string> };
type WorkerFixtures = { db: Db };

export const test = base.extend<Fixtures, WorkerFixtures>({
  db: [
    async ({}, use) => {
      const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 4 });
      await use(drizzle(pool, { schema }));
      await pool.end();
    },
    { scope: "worker" },
  ],
  factory: async ({ db }, use) => {
    await use(new Factory(db));
  },
  login: async ({ context, factory, baseURL }, use) => {
    await use((user) => loginAs(context, factory, user, baseURL!));
  },
  // The login pages load a third-party script from phone.email. Tests must not
  // depend on an external service, so it is blocked (NET-08 checks the page
  // still works without it).
  context: async ({ context }, use) => {
    await context.route(/phone\.email\//, (route) => route.abort());
    await use(context);
  },
  // Remove route handlers before the context closes; an in-flight handler can
  // otherwise delay teardown.
  page: async ({ page }, use) => {
    await use(page);
    await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  },
});
