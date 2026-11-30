/**
 * Server-side input validation. The browser forms validate too, but those
 * checks can be bypassed, so every rule that matters is enforced here.
 * Pure functions only (no database access), so they are unit tested directly.
 */
import { z } from "zod";

export const EVENT_CATEGORIES = ["Cultural", "Technical", "Sports", "Literary", "Management", "Workshop", "Other"] as const;

export const LIMITS = {
  nameMin: 2,
  nameMax: 100,
  titleMin: 3,
  titleMax: 200,
  descriptionMin: 10,
  descriptionMax: 5000,
  venueMax: 255,
  collegeNameMin: 3,
  collegeNameMax: 200,
  maxParticipants: 100_000,
} as const;

const trimmed = (min: number, max: number, label: string) =>
  z
    .string({ required_error: `${label} is required`, invalid_type_error: `${label} must be text` })
    .trim()
    .min(min, `${label} must be at least ${min} characters`)
    .max(max, `${label} must be at most ${max} characters`);

export const emailSchema = z
  .string({ required_error: "Email is required" })
  .trim()
  .toLowerCase()
  .max(255)
  .email("Enter a valid email address");

/** 10–15 digits, optionally starting with + (spaces and dashes are removed). */
export const contactSchema = z
  .string({ required_error: "Contact number is required" })
  .transform((s) => s.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^\+?\d{10,15}$/, "Contact number must have 10–15 digits"));

export const studentSignupSchema = z.object({
  fullName: trimmed(LIMITS.nameMin, LIMITS.nameMax, "Full name"),
  contactNumber: contactSchema,
  collegeId: z.coerce.number({ invalid_type_error: "Select a college" }).int().positive("Select a college"),
  collegeEmail: emailSchema,
  collegeIdNumber: trimmed(2, 50, "College ID number"),
});

export const adminSignupSchema = z.object({
  fullName: trimmed(LIMITS.nameMin, LIMITS.nameMax, "Full name"),
  email: emailSchema,
  collegeName: trimmed(LIMITS.collegeNameMin, LIMITS.collegeNameMax, "College name").transform(normalizeCollegeName),
  contactNumber: contactSchema,
  designation: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((s) => (s ? s : null)),
});

/** "  iiit   Bangalore " -> "iiit Bangalore" (case is kept; comparisons ignore case). */
export function normalizeCollegeName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}

const optionalId = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((v) => (v === undefined || v === null || v === "" || v === "null" || v === "undefined" || v === "0" || v === 0 ? null : Number(v)))
  .pipe(z.number().int().positive().nullable());

const optionalMax = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((v) => (v === undefined || v === null || v === "" || v === "null" || v === "undefined" || v === "0" || v === 0 ? null : Number(v)))
  .pipe(
    z
      .number({ invalid_type_error: "Max participants must be a number" })
      .int("Max participants must be a whole number")
      .positive("Max participants must be at least 1")
      .max(LIMITS.maxParticipants)
      .nullable(),
  );

const dateField = (label: string) =>
  z
    .union([z.string(), z.date()], { required_error: `${label} is required` })
    .transform((v, ctx) => {
      const d = parseEventDate(v);
      if (!d) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} is not a valid date` });
        return z.NEVER;
      }
      return d;
    });

export const eventSchema = z
  .object({
    title: trimmed(LIMITS.titleMin, LIMITS.titleMax, "Title"),
    description: trimmed(LIMITS.descriptionMin, LIMITS.descriptionMax, "Description"),
    category: z.enum(EVENT_CATEGORIES, { errorMap: () => ({ message: "Choose a valid category" }) }),
    venue: trimmed(2, LIMITS.venueMax, "Venue"),
    eventDate: dateField("Event date"),
    registrationDeadline: dateField("Registration deadline"),
    maxParticipants: optionalMax,
    parentEventId: optionalId,
    previousEventId: optionalId,
  })
  .refine((e) => e.registrationDeadline <= e.eventDate, {
    message: "Registration deadline must be on or before the event date",
    path: ["registrationDeadline"],
  });

/** Creating an event: it must also lie in the future. */
export const newEventSchema = eventSchema.refine((e) => e.eventDate > new Date(), {
  message: "Event date must be in the future",
  path: ["eventDate"],
});

/** ISO strings, or the legacy "DD-MM-YYYY HH:mm" format the original form produced. */
export function parseEventDate(value: unknown): Date | null {
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || value.trim() === "") return null;
  const legacy = value.replace("T", " ").match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})$/);
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  let d: Date;
  let expected: [number, number, number] | null = null;
  if (legacy) {
    const [, dd, mm, yyyy, hh, mi] = legacy;
    d = new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi));
    expected = [Number(yyyy), Number(mm), Number(dd)];
    // Reject impossible dates such as 31-02 instead of rolling over to March
    if (d.getFullYear() !== expected[0] || d.getMonth() + 1 !== expected[1] || d.getDate() !== expected[2]) return null;
    return d;
  }
  if (!iso) return null;
  d = new Date(value);
  if (isNaN(d.getTime())) return null;
  // Day-of-month must exist (V8 accepts 2026-02-31 and rolls it over)
  const [y, m, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  if (day > new Date(Date.UTC(y, m, 0)).getUTCDate() || m < 1 || m > 12) return null;
  return d;
}

export const reviewSchema = z.object({
  rating: z
    .number({ required_error: "Rating is required", invalid_type_error: "Rating must be a number" })
    .int("Rating must be a whole number")
    .min(1, "Rating must be between 1 and 5")
    .max(5, "Rating must be between 1 and 5"),
  review: z
    .string()
    .trim()
    .max(2000)
    .nullish()
    .transform((s) => (s ? s : null)),
});

export const otpSchema = z.object({
  email: emailSchema,
  otp: z.string().regex(/^\d{6}$/, "OTP must be 6 digits"),
});

/** First validation message, for a simple `{ error }` API response. */
export function firstError(error: z.ZodError) {
  return error.issues[0]?.message ?? "Invalid input";
}

/** CSV cell: quoted, quotes doubled, and formula-looking values neutralised. */
export function csvCell(value: unknown) {
  let s = value === null || value === undefined ? "" : String(value);
  // A cell starting with = + - @ (or tab/CR) is evaluated as a formula by
  // spreadsheet programs (CSV injection); prefix it with an apostrophe.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(headers: string[], rows: Record<string, unknown>[]) {
  return [headers.join(","), ...rows.map((row) => headers.map((h) => csvCell(row[h])).join(","))].join("\n");
}

/** Only phone.email's own user-data host may be fetched by the server. */
export function isTrustedPhoneEmailUrl(raw: unknown) {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "user.phone.email" && url.port === "";
  } catch {
    return false;
  }
}

export const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

export function isAllowedImage(file: { mimetype: string; originalname: string }) {
  return file.mimetype in ALLOWED_IMAGE_TYPES && /\.(jpe?g|png|webp|gif)$/i.test(file.originalname);
}
