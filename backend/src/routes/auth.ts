import { Router } from "express";
import { db, usersTable, studentProfilesTable, adminProfilesTable, collegesTable, sessionsTable, loginAttemptsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import {
  studentSignupSchema,
  adminSignupSchema,
  otpSchema,
  emailSchema,
  firstError,
  isTrustedPhoneEmailUrl,
} from "../lib/validation.js";
import {
  hashPassword,
  verifyPassword,
  generateToken,
  createSession,
  getSessionUser,
  setSessionCookie,
  clearSessionCookie,
} from "../lib/auth.js";
import https from "https";
import { sendOTP } from "../lib/mail.js";

const authRouter = Router();

authRouter.get("/ping", (req, res) => res.json({ message: "pong" }));

async function checkLoginAttempts(email: string, ip: string | undefined) {
  try {
    const today = new Date().toISOString().split('T')[0];
    const attempts = await db.select()
      .from(loginAttemptsTable)
      .where(and(eq(loginAttemptsTable.email, email), eq(loginAttemptsTable.date, today)))
      .limit(1);

    if (attempts.length && attempts[0].attemptCount >= 3) {
      return false;
    }
    return true;
  } catch (err) {
    console.error("Error checking login attempts:", err);
    return true; // Don't block on DB error
  }
}

async function recordFailedAttempt(email: string, ip: string | undefined) {
  try {
    const today = new Date().toISOString().split('T')[0];
    const attempts = await db.select()
      .from(loginAttemptsTable)
      .where(and(eq(loginAttemptsTable.email, email), eq(loginAttemptsTable.date, today)))
      .limit(1);

    if (attempts.length) {
      await db.update(loginAttemptsTable)
        .set({ 
          attemptCount: attempts[0].attemptCount + 1,
          lastAttemptAt: new Date(),
          ipAddress: ip || attempts[0].ipAddress
        })
        .where(eq(loginAttemptsTable.id, attempts[0].id));
    } else {
      await db.insert(loginAttemptsTable).values({
        email,
        ipAddress: ip,
        date: today,
        attemptCount: 1,
      });
    }
  } catch (err) {
    console.error("Error recording failed attempt:", err);
  }
}

/** Too many wrong OTPs: refuse further checks and invalidate the current code. */
async function otpLocked(userId: number, email: string, ip: string | undefined) {
  if (await checkLoginAttempts(email, ip)) return false;
  await db.update(usersTable).set({ emailVerifyToken: null, emailVerifyExpiry: null }).where(eq(usersTable.id, userId));
  return true;
}

/** Case-insensitive email match (older rows may contain upper-case letters). */
const emailIs = (email: string) => sql`lower(${usersTable.email}) = ${email.toLowerCase()}`;

/** Email from a request body, trimmed and lower-cased; null if malformed. */
function parseEmail(value: unknown) {
  const r = emailSchema.safeParse(value);
  return r.success ? r.data : null;
}

async function clearLoginAttempts(email: string) {
  try {
    const today = new Date().toISOString().split('T')[0];
    await db.update(loginAttemptsTable)
      .set({ attemptCount: 0 })
      .where(and(eq(loginAttemptsTable.email, email), eq(loginAttemptsTable.date, today)));
  } catch (err) {
    console.error("Error clearing login attempts:", err);
  }
}

// GET /api/auth/me
authRouter.get("/me", async (req, res, next) => {
  try {
    const user = await getSessionUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });

    let collegeId: number | null = null;
    let collegeName: string | null = null;

    if (user.role === "student") {
      const profiles = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, user.id)).limit(1);
      if (profiles.length) {
        collegeId = profiles[0].collegeId;
        const colleges = await db.select().from(collegesTable).where(eq(collegesTable.id, collegeId)).limit(1);
        if (colleges.length) collegeName = colleges[0].name;
      }
    } else if (user.role === "college_admin") {
      const profiles = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
      if (profiles.length) {
        collegeId = profiles[0].collegeId ?? null;
        collegeName = profiles[0].collegeName;
      }
    }

    return res.json({
      id: user.id,
      email: user.email,
      name: user.fullName,
      role: user.role,
      status: user.status,
      collegeId,
      collegeName,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/student/signup
authRouter.post("/student/signup", async (req, res, next) => {
  try {
    const parsed = studentSignupSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: firstError(parsed.error) });
    const { fullName, contactNumber, collegeId, collegeEmail, collegeIdNumber } = parsed.data;

    const existing = await db.select().from(usersTable).where(emailIs(collegeEmail)).limit(1);
    if (existing.length) return res.status(409).json({ error: "Email already registered" });

    // Verify college exists and is active
    const colleges = await db.select().from(collegesTable).where(and(eq(collegesTable.id, collegeId), eq(collegesTable.status, "active"))).limit(1);
    if (!colleges.length) return res.status(400).json({ error: "Invalid or unapproved college selected" });

    const passwordHash = hashPassword(generateToken(16)); // Dummy password
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    const [user] = await db.insert(usersTable).values({
      email: collegeEmail,
      passwordHash,
      fullName,
      contactNumber,
      role: "student",
      status: "active",
      emailVerified: false,
      emailVerifyToken: otp,
      emailVerifyExpiry: expiry,
    }).returning();

    if (!user) throw new Error("Failed to create user");

    await db.insert(studentProfilesTable).values({
      userId: user.id,
      collegeId,
      collegeIdNumber,
    });

    try {
      await sendOTP(collegeEmail, otp);
      return res.status(201).json({ message: "Registration successful! OTP sent to your email for verification." });
    } catch (error) {
      console.error("Error in signup send-otp:", error);
      return res.status(201).json({ message: "Registered, but failed to send OTP email. Please use Forgot Password or Resend OTP if available." });
    }
  } catch (err) {
    next(err);
  }
});

// The former GET /api/auth/verify-email?token=<otp> route was removed: it took
// only the 6-digit code (guessable, no attempt limit, no email) and set the
// account to "active", which let a pending admin skip super admin approval.
// Emails are verified through the student/admin verify-otp routes.

// POST /api/auth/student/login
authRouter.post("/student/login", async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });

    const canAttempt = await checkLoginAttempts(email, req.ip);
    if (!canAttempt) return res.status(429).json({ error: "Too many failed login attempts. Please try again tomorrow." });

    const users = await db.select().from(usersTable).where(and(eq(usersTable.email, email), eq(usersTable.role, "student"))).limit(1);
    
    if (!users.length) {
      await recordFailedAttempt(email, req.ip);
      return res.status(401).json({ error: "Invalid email or password" });
    }

    const user = users[0];
    if (!verifyPassword(password, user.passwordHash)) {
      await recordFailedAttempt(email, req.ip);
      return res.status(401).json({ error: "Invalid email or password" });
    }
    if (!user.emailVerified) return res.status(401).json({ error: "Please verify your email before logging in" });
    if (user.status !== "active") return res.status(401).json({ error: "Your account is not active" });

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    await clearLoginAttempts(email);

    let collegeId: number | null = null;
    let collegeName: string | null = null;
    const profiles = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, user.id)).limit(1);
    if (profiles.length) {
      collegeId = profiles[0].collegeId;
      const colleges = await db.select().from(collegesTable).where(eq(collegesTable.id, collegeId)).limit(1);
      if (colleges.length) collegeName = colleges[0].name;
    }

    return res.json({
      message: "Login successful",
      user: { id: user.id, email: user.email, name: user.fullName, role: user.role, status: user.status, collegeId, collegeName },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/admin/signup
authRouter.post("/admin/signup", async (req, res, next) => {
  try {
    const parsed = adminSignupSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: firstError(parsed.error) });
    const { fullName, email, collegeName, contactNumber, designation } = parsed.data;

    // An email can hold only one account. An unverified application is NOT
    // overwritten: its owner finishes it by logging in (a new OTP is sent).
    const existing = await db.select().from(usersTable).where(emailIs(email)).limit(1);
    if (existing.length) {
      const u = existing[0];
      if (u.role === "student") return res.status(409).json({ error: "Email is already registered as a Student." });
      return res.status(409).json({ error: "An application with this email already exists. Log in to continue." });
    }

    // Only one admin per college. Names are compared ignoring case and extra
    // spaces; rejected applications do not block the college.
    const sameCollege = await db
      .select({ id: adminProfilesTable.id })
      .from(adminProfilesTable)
      .innerJoin(usersTable, eq(adminProfilesTable.userId, usersTable.id))
      .where(
        and(
          sql`lower(regexp_replace(trim(${adminProfilesTable.collegeName}), '\\s+', ' ', 'g')) = ${collegeName.toLowerCase()}`,
          sql`${usersTable.status} <> 'rejected'`,
        ),
      )
      .limit(1);
    if (sameCollege.length) return res.status(409).json({ error: "This college already has an admin registered" });

    const passwordHash = hashPassword(generateToken(16)); // not used: login is by OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiry = new Date(Date.now() + 10 * 60 * 1000);

    const [user] = await db.insert(usersTable).values({
      email,
      passwordHash,
      fullName,
      contactNumber,
      role: "college_admin",
      status: "pending_approval",
      emailVerified: false,
      emailVerifyToken: otp,
      emailVerifyExpiry: expiry,
    }).returning();
    if (!user) throw new Error("Failed to create admin user");

    await db.insert(adminProfilesTable).values({ userId: user.id, collegeName, designation });

  try {
    await sendOTP(email, otp);
    return res.status(201).json({ message: "Registration submitted! OTP sent to verify your email." });
  } catch (error) {
    return res.status(201).json({ message: "Registered, but failed to send OTP email. Please try to login to resend OTP." });
  }
  } catch (err: any) {
    next(err);
  }
});

// POST /api/auth/admin/send-otp
authRouter.post("/admin/send-otp", async (req, res, next) => {
  try {
    const email = parseEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: "A valid email is required" });

    const users = await db.select().from(usersTable).where(emailIs(email)).limit(1);
    if (!users.length) {
      return res.status(404).json({ error: "No admin account found with this email." });
    }

    const user = users[0];
    if (user.role !== "college_admin") {
      return res.status(403).json({ error: "This login is for college admins only." });
    }

    // Check login attempts
    const canAttempt = await checkLoginAttempts(email, req.ip);
    if (!canAttempt) return res.status(429).json({ error: "Too many attempts. Please try again tomorrow." });

    // Generate OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    await db.update(usersTable).set({
      emailVerifyToken: otp,
      emailVerifyExpiry: expiry,
    }).where(eq(usersTable.id, user.id));

    try {
      await sendOTP(email, otp);
      return res.json({ message: "OTP sent successfully to your email." });
    } catch (error) {
      console.error("Error in send-otp:", error);
      return res.status(500).json({ error: "Failed to send OTP email. Please try again later." });
    }
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/admin/verify-otp
authRouter.post("/admin/verify-otp", async (req, res, next) => {
  try {
    const parsed = otpSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Email and a 6-digit OTP are required" });
    const { email, otp } = parsed.data;

    const users = await db.select().from(usersTable).where(and(emailIs(email), eq(usersTable.role, "college_admin"))).limit(1);
    if (!users.length) return res.status(404).json({ error: "Admin account not found" });

    const user = users[0];
    if (await otpLocked(user.id, email, req.ip)) {
      return res.status(429).json({ error: "Too many wrong codes. Please try again tomorrow." });
    }
    if (!user.emailVerifyToken || user.emailVerifyToken !== otp) {
      await recordFailedAttempt(email, req.ip);
      return res.status(401).json({ error: "Invalid OTP" });
    }

    if (user.emailVerifyExpiry && user.emailVerifyExpiry < new Date()) {
      return res.status(401).json({ error: "OTP has expired" });
    }

    // Verify email
    await db.update(usersTable).set({
      emailVerifyToken: null,
      emailVerifyExpiry: null,
      emailVerified: true,
    }).where(eq(usersTable.id, user.id));
    
    if (user.status === "pending_approval") {
      return res.status(401).json({ error: "Email verified successfully! However, your account is still pending Super Admin approval." });
    }
    if (user.status === "rejected") return res.status(401).json({ error: "Your account request has been rejected." });
    if (user.status === "suspended") return res.status(401).json({ error: "Your account has been suspended." });
    if (user.status !== "active") return res.status(401).json({ error: "Your account is not active." });

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    await clearLoginAttempts(email);

    let collegeId: number | null = null;
    let collegeName: string | null = null;
    const profiles = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    if (profiles.length) {
      collegeId = profiles[0].collegeId;
      collegeName = profiles[0].collegeName;
    }

    return res.json({
      message: "Login successful",
      user: { id: user.id, email: user.email, name: user.fullName, role: user.role, status: user.status, collegeId, collegeName },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/admin/login
authRouter.post("/admin/login", async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });

    const canAttempt = await checkLoginAttempts(email, req.ip);
    if (!canAttempt) return res.status(429).json({ error: "Too many failed login attempts. Please try again tomorrow." });

    const users = await db.select().from(usersTable).where(and(eq(usersTable.email, email), eq(usersTable.role, "college_admin"))).limit(1);
    
    if (!users.length) {
      await recordFailedAttempt(email, req.ip);
      return res.status(401).json({ error: "Invalid email or password" });
    }

    const user = users[0];
    if (!verifyPassword(password, user.passwordHash)) {
      await recordFailedAttempt(email, req.ip);
      return res.status(401).json({ error: "Invalid email or password" });
    }

    if (user.status === "pending_approval") return res.status(401).json({ error: "Your account is pending Super Admin approval" });
    if (user.status === "rejected") return res.status(401).json({ error: "Your account request has been rejected" });
    if (user.status === "suspended") return res.status(401).json({ error: "Your account has been suspended" });
    if (user.status !== "active") return res.status(401).json({ error: "Your account is not active" });

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    await clearLoginAttempts(email);

    const profiles = await db.select().from(adminProfilesTable).where(eq(adminProfilesTable.userId, user.id)).limit(1);
    const collegeId = profiles.length ? profiles[0].collegeId : null;
    const collegeName = profiles.length ? profiles[0].collegeName : null;

    return res.json({
      message: "Login successful",
      user: { id: user.id, email: user.email, name: user.fullName, role: user.role, status: user.status, collegeId, collegeName },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/superadmin/login
authRouter.post("/superadmin/login", async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });

    // Check for hardcoded super admin or DB super admin
    const SUPER_ADMIN_EMAIL = process.env.SUPER_ADMIN_EMAIL || "superadmin@festportal.com";
    const SUPER_ADMIN_PASSWORD = process.env.SUPER_ADMIN_PASSWORD || "superadmin123";

    if (email === SUPER_ADMIN_EMAIL && password === SUPER_ADMIN_PASSWORD) {
      // Ensure super admin exists in DB
      let superAdmins = await db.select().from(usersTable).where(eq(usersTable.email, SUPER_ADMIN_EMAIL)).limit(1);
      if (!superAdmins.length) {
        const [created] = await db.insert(usersTable).values({
          email: SUPER_ADMIN_EMAIL,
          passwordHash: hashPassword(SUPER_ADMIN_PASSWORD),
          fullName: "Super Admin",
          role: "super_admin",
          status: "active",
          emailVerified: true,
        }).returning();
        if (!created) throw new Error("Failed to create super admin");
        superAdmins = [created];
      }
      const token = await createSession(superAdmins[0].id);
      setSessionCookie(res, token);
      await clearLoginAttempts(email);
      return res.json({
        message: "Login successful",
        user: { id: superAdmins[0].id, email: superAdmins[0].email, name: superAdmins[0].fullName, role: "super_admin", status: "active" },
      });
    }

    return res.status(401).json({ error: "Invalid super admin credentials" });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/logout
authRouter.post("/logout", async (req, res, next) => {
  try {
    const token = req.cookies?.session;
    if (token) {
      await db.delete(sessionsTable).where(eq(sessionsTable.token, token));
    }
    clearSessionCookie(res);
    return res.json({ message: "Logged out successfully" });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/phone-email/verify
authRouter.post("/phone-email/verify", async (req, res, next) => {
  try {
    const { user_json_url } = req.body ?? {};
    if (!user_json_url) return res.status(400).json({ error: "user_json_url is required" });
    // The server logs in whatever email the downloaded JSON names, so it must
    // only ever download from phone.email itself (otherwise: SSRF and login as
    // any user by hosting a fake JSON file).
    if (!isTrustedPhoneEmailUrl(user_json_url)) {
      return res.status(400).json({ error: "Untrusted verification URL" });
    }

    const data = await new Promise<string>((resolve, reject) => {
      https.get(user_json_url, (res) => {
        let body = '';
        res.on('data', (chunk) => body += chunk);
        res.on('end', () => resolve(body));
      }).on("error", (err) => reject(err));
    });

    let jsonData;
    try {
      jsonData = JSON.parse(data);
    } catch (e) {
      return res.status(400).json({ error: "Invalid JSON received from verification provider" });
    }
    
    const user_email_id = jsonData.user_email_id;
    const user_phone_number = jsonData.user_phone_number;

    if (!user_email_id && !user_phone_number) {
      return res.status(400).json({ error: "Could not retrieve email or phone from phone.email" });
    }

    const identifier = user_email_id || user_phone_number;

    // Check if user exists by email or phone (using identifier as email for now if it's the only field, or updating logic)
    // For simplicity, we'll treat the identifier as the unique email/username
    let users = await db.select().from(usersTable).where(eq(usersTable.email, identifier)).limit(1);
    let user;

    if (!users.length) {
      // Auto-signup if user doesn't exist
      const [created] = await db.insert(usersTable).values({
        email: identifier,
        passwordHash: hashPassword(generateToken(16)), // Dummy password
        fullName: jsonData.user_full_name || (user_email_id ? user_email_id.split('@')[0] : "User"),
        contactNumber: user_phone_number || null,
        role: "student",
        status: "active",
        emailVerified: true,
      }).returning();
      if (!created) throw new Error("Failed to auto-signup student");
      user = created;
    } else {
      user = users[0];
      // phone.email sign-in is a student feature; admins use the admin OTP login.
      if (user.role !== "student") return res.status(403).json({ error: "This sign-in is for students only." });
      if (user.status !== "active") return res.status(401).json({ error: "Your account is not active." });
      // Sync phone number if it's available and not set
      if (user_phone_number && !user.contactNumber) {
        await db.update(usersTable).set({ contactNumber: user_phone_number }).where(eq(usersTable.id, user.id));
      }
    }

    const token = await createSession(user.id);
    setSessionCookie(res, token);

    return res.json({
      message: "Login successful",
      user: { id: user.id, email: user.email, name: user.fullName, role: user.role, status: user.status },
    });

  } catch (error) {
    console.error("Phone.email verification error:", error);
    next(error);
  }
});

// POST /api/auth/student/send-otp
authRouter.post("/student/send-otp", async (req, res, next) => {
  try {
    const email = parseEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: "A valid email is required" });

    const users = await db.select().from(usersTable).where(emailIs(email)).limit(1);
    if (!users.length) {
      return res.status(404).json({ error: "No account found with this email. Please sign up first." });
    }

    const user = users[0];
    if (user.role !== "student") {
      return res.status(403).json({ error: "This login is for students only." });
    }

    // Check login attempts
    const canAttempt = await checkLoginAttempts(email, req.ip);
    if (!canAttempt) return res.status(429).json({ error: "Too many attempts. Please try again tomorrow." });

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    await db.update(usersTable).set({
      emailVerifyToken: otp,
      emailVerifyExpiry: expiry,
    }).where(eq(usersTable.id, user.id));

    try {
      await sendOTP(email, otp);
      return res.json({ message: "OTP sent successfully to your email." });
    } catch (error) {
      console.error("Error in send-otp:", error);
      return res.status(500).json({ error: "Failed to send OTP email. Please try again later." });
    }
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/student/verify-otp
authRouter.post("/student/verify-otp", async (req, res, next) => {
  try {
    const parsed = otpSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Email and a 6-digit OTP are required" });
    const { email, otp } = parsed.data;

    const users = await db.select().from(usersTable).where(emailIs(email)).limit(1);
    if (!users.length) return res.status(404).json({ error: "User not found" });

    const user = users[0];
    // This route logs in students only. Without this check an admin awaiting
    // approval (or suspended) could redeem an admin OTP here and get a session.
    if (user.role !== "student") return res.status(403).json({ error: "This login is for students only." });

    if (await otpLocked(user.id, email, req.ip)) {
      return res.status(429).json({ error: "Too many wrong codes. Please try again tomorrow." });
    }
    if (!user.emailVerifyToken || user.emailVerifyToken !== otp) {
      await recordFailedAttempt(email, req.ip);
      return res.status(401).json({ error: "Invalid OTP" });
    }

    if (user.emailVerifyExpiry && user.emailVerifyExpiry < new Date()) {
      return res.status(401).json({ error: "OTP has expired" });
    }
    if (user.status !== "active") return res.status(401).json({ error: "Your account is not active." });

    // Clear the OTP and mark the email as verified (the account status is not changed here)
    await db.update(usersTable).set({
      emailVerifyToken: null,
      emailVerifyExpiry: null,
      emailVerified: true,
    }).where(eq(usersTable.id, user.id));

    const token = await createSession(user.id);
    setSessionCookie(res, token);
    await clearLoginAttempts(email);

    let collegeId: number | null = null;
    let collegeName: string | null = null;
    const profiles = await db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, user.id)).limit(1);
    if (profiles.length) {
      collegeId = profiles[0].collegeId;
      const colleges = await db.select().from(collegesTable).where(eq(collegesTable.id, collegeId)).limit(1);
      if (colleges.length) collegeName = colleges[0].name;
    }

    return res.json({
      message: "Login successful",
      user: { id: user.id, email: user.email, name: user.fullName, role: user.role, status: user.status, collegeId, collegeName },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/reset-password-final
authRouter.post("/reset-password-final", async (req, res, next) => {
  try {
    const { email, newPassword } = req.body;
    if (!email || !newPassword) return res.status(400).json({ error: "Email and new password are required" });

    const user = await getSessionUser(req);
    if (!user || user.email !== email) {
      return res.status(403).json({ error: "Unauthorized: Email verification required via Phone.Email callback before reset." });
    }

    await db.update(usersTable)
      .set({ 
        passwordHash: hashPassword(newPassword),
        updatedAt: new Date()
      })
      .where(eq(usersTable.id, user.id));

    return res.json({ message: "Password reset successful" });
  } catch (err) {
    next(err);
  }
});

export default authRouter;
