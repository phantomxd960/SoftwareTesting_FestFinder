import crypto from "crypto";
import { db, sessionsTable, usersTable, adminProfilesTable } from "@workspace/db";
import { eq, and, gt } from "drizzle-orm";
import type { Request, Response } from "express";

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const derivedHash = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(derivedHash, "hex"));
}

export function generateToken(length = 32): string {
  return crypto.randomBytes(length).toString("hex");
}

export async function createSession(userId: number): Promise<string> {
  const token = generateToken(32);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
  await db.insert(sessionsTable).values({ token, userId, expiresAt });
  return token;
}

export async function getSessionUser(req: Request) {
  const token = req.cookies?.session;
  if (!token) return null;

  const sessions = await db
    .select()
    .from(sessionsTable)
    .where(and(eq(sessionsTable.token, token), gt(sessionsTable.expiresAt, new Date())))
    .limit(1);

  if (!sessions.length) return null;

  const users = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, sessions[0].userId))
    .limit(1);

  return users[0] || null;
}

/**
 * The logged-in college admin and their profile, or null after sending
 * 401 (not logged in) / 403 (not an admin, or not active: pending, rejected or
 * suspended). Every admin route uses this, so suspending an admin takes effect
 * immediately even for sessions that are already open.
 */
export async function requireActiveAdmin(req: Request, res: Response) {
  const user = await getSessionUser(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  if (user.role !== "college_admin" || user.status !== "active") {
    res.status(403).json({ error: user.status === "suspended" ? "Your account has been suspended" : "Forbidden" });
    return null;
  }
  const [profile] = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
  if (!profile?.collegeId) {
    res.status(403).json({ error: "Admin has no associated college" });
    return null;
  }
  return { user, profile, collegeId: profile.collegeId };
}

export function setSessionCookie(res: Response, token: string) {
  res.cookie("session", token, {
    httpOnly: true,
    // `Secure` only when the request really came over HTTPS. Marking it Secure
    // on plain HTTP (e.g. http://localhost or a LAN address) makes Safari /
    // WebKit drop the cookie, so login silently fails in that browser.
    secure: res.req.secure,
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie("session");
}
