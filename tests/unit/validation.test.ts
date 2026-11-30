/**
 * Unit tests for backend/src/lib/validation.ts (Vitest).
 * Equivalence classes and boundary values for every server-side rule.
 */
import { describe, it, expect } from "vitest";
import {
  studentSignupSchema,
  adminSignupSchema,
  eventSchema,
  newEventSchema,
  reviewSchema,
  otpSchema,
  parseEventDate,
  csvCell,
  toCsv,
  isTrustedPhoneEmailUrl,
  isAllowedImage,
  normalizeCollegeName,
  LIMITS,
} from "../../backend/src/lib/validation";

const DAY = 86_400_000;
const inDays = (d: number) => new Date(Date.now() + d * DAY).toISOString();

const student = (o: Record<string, unknown> = {}) => ({
  fullName: "Asha Verma",
  contactNumber: "9876543210",
  collegeId: 3,
  collegeEmail: "asha@iiitb.test",
  collegeIdNumber: "IMT2023001",
  ...o,
});

const event = (o: Record<string, unknown> = {}) => ({
  title: "Tech Fest",
  description: "A day of talks and workshops.",
  category: "Technical",
  venue: "Main Hall",
  eventDate: inDays(10),
  registrationDeadline: inDays(5),
  maxParticipants: "50",
  ...o,
});

describe("student sign-up", () => {
  it("UNIT-01 accepts a valid sign-up and normalises the email", () => {
    const r = studentSignupSchema.parse(student({ collegeEmail: "  Asha@IIITB.test " }));
    expect(r.collegeEmail).toBe("asha@iiitb.test");
    expect(r.collegeId).toBe(3);
  });

  it.each(["not-an-email", "a@b", "asha@", "@iiitb.test", ""])("UNIT-02 rejects email %j", (email) => {
    expect(studentSignupSchema.safeParse(student({ collegeEmail: email })).success).toBe(false);
  });

  it.each([
    ["9 digits", "987654321", false],
    ["10 digits", "9876543210", true],
    ["15 digits", "123456789012345", true],
    ["16 digits", "1234567890123456", false],
    ["letters", "abcdefghij", false],
    ["+91 with spaces", "+91 98765 43210", true],
  ])("UNIT-03 contact number %s", (_label, contact, ok) => {
    expect(studentSignupSchema.safeParse(student({ contactNumber: contact })).success).toBe(ok);
  });

  it.each([
    ["1 char", "A", false],
    ["2 chars", "Al", true],
    [`${LIMITS.nameMax} chars`, "a".repeat(LIMITS.nameMax), true],
    [`${LIMITS.nameMax + 1} chars`, "a".repeat(LIMITS.nameMax + 1), false],
    ["only spaces", "     ", false],
  ])("UNIT-04 full name %s", (_label, name, ok) => {
    expect(studentSignupSchema.safeParse(student({ fullName: name })).success).toBe(ok);
  });

  it.each([0, -1, "abc", 1.5])("UNIT-05 rejects college id %j", (id) => {
    expect(studentSignupSchema.safeParse(student({ collegeId: id })).success).toBe(false);
  });
});

describe("college admin sign-up", () => {
  it("UNIT-06 normalises the college name and empty designation", () => {
    const r = adminSignupSchema.parse({
      fullName: "Priya",
      email: "p@x.test",
      collegeName: "  IIIT   Bangalore ",
      contactNumber: "9876543210",
      designation: "",
    });
    expect(r.collegeName).toBe("IIIT Bangalore");
    expect(r.designation).toBeNull();
    expect(normalizeCollegeName("a\t\tb")).toBe("a b");
  });
});

describe("events", () => {
  it("UNIT-07 accepts a valid event and converts the fields", () => {
    const r = newEventSchema.parse(event());
    expect(r.maxParticipants).toBe(50);
    expect(r.eventDate).toBeInstanceOf(Date);
    expect(r.parentEventId).toBeNull();
  });

  it("UNIT-08 deadline boundary: equal to the event date is allowed, one minute later is not", () => {
    const date = inDays(10);
    expect(eventSchema.safeParse(event({ eventDate: date, registrationDeadline: date })).success).toBe(true);
    const later = new Date(Date.parse(date) + 60_000).toISOString();
    expect(eventSchema.safeParse(event({ eventDate: date, registrationDeadline: later })).success).toBe(false);
  });

  it("UNIT-09 new events must be in the future; edits of past events are allowed", () => {
    const past = event({ eventDate: inDays(-1), registrationDeadline: inDays(-2) });
    expect(newEventSchema.safeParse(past).success).toBe(false);
    expect(eventSchema.safeParse(past).success).toBe(true);
  });

  it.each([
    ["abc", false],
    ["-5", false],
    ["2.5", false],
    ["1", true],
    ["", true],
    [String(LIMITS.maxParticipants + 1), false],
  ])("UNIT-10 max participants %j", (max, ok) => {
    expect(eventSchema.safeParse(event({ maxParticipants: max })).success).toBe(ok);
  });

  it.each([
    ["category Gaming", { category: "Gaming" }],
    ["title of 2 chars", { title: "Ab" }],
    ["title too long", { title: "x".repeat(LIMITS.titleMax + 1) }],
    ["description of 9 chars", { description: "123456789" }],
    ["unparseable date", { eventDate: "next friday" }],
  ])("UNIT-11 rejects %s", (_label, o) => {
    expect(eventSchema.safeParse(event(o)).success).toBe(false);
  });

  it("UNIT-12 parseEventDate understands ISO and DD-MM-YYYY HH:mm", () => {
    expect(parseEventDate("2026-12-01T10:00:00.000Z")?.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    expect(parseEventDate("25-12-2026 18:30")?.getDate()).toBe(25);
    expect(parseEventDate("31-02-2026 10:00")).toBeNull();
    expect(parseEventDate("2026-02-31T10:00")).toBeNull();
    expect(parseEventDate("2026-12-05T18:30")?.getHours()).toBe(18);
    expect(parseEventDate("next friday")).toBeNull();
    expect(parseEventDate("")).toBeNull();
    expect(parseEventDate(undefined)).toBeNull();
  });
});

describe("reviews and OTPs", () => {
  it.each([
    [0, false],
    [1, true],
    [5, true],
    [6, false],
    [3.5, false],
    ["4", false],
    [null, false],
  ])("UNIT-13 rating %j", (rating, ok) => {
    expect(reviewSchema.safeParse({ rating }).success).toBe(ok);
  });

  it.each([
    ["123456", true],
    ["12345", false],
    ["1234567", false],
    ["12a456", false],
  ])("UNIT-14 OTP %j", (otp, ok) => {
    expect(otpSchema.safeParse({ email: "a@b.test", otp }).success).toBe(ok);
  });
});

describe("CSV export", () => {
  it("UNIT-15 doubles quotes and neutralises formulas", () => {
    expect(csvCell('Ravi "RK" Kumar')).toBe('"Ravi ""RK"" Kumar"');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    for (const s of ["+1", "-1", "@SUM(A1)", "\tx"]) expect(csvCell(s).startsWith(`"'`)).toBe(true);
    expect(csvCell(null)).toBe('""');
    expect(toCsv(["A", "B"], [{ A: 1, B: "x,y" }])).toBe('A,B\n"1","x,y"');
  });
});

describe("outbound URLs and uploads", () => {
  it.each([
    ["https://user.phone.email/user_abc.json", true],
    ["http://user.phone.email/user_abc.json", false],
    ["https://user.phone.email.evil.test/x.json", false],
    ["https://evil.test/?u=user.phone.email", false],
    ["https://user.phone.email:8443/x.json", false],
    ["https://127.0.0.1/x.json", false],
    ["not a url", false],
  ])("UNIT-16 phone.email URL %j", (url, ok) => {
    expect(isTrustedPhoneEmailUrl(url)).toBe(ok);
  });

  it.each([
    [{ mimetype: "image/png", originalname: "a.png" }, true],
    [{ mimetype: "image/jpeg", originalname: "a.JPG" }, true],
    [{ mimetype: "text/html", originalname: "a.html" }, false],
    [{ mimetype: "image/png", originalname: "a.html" }, false],
    [{ mimetype: "image/svg+xml", originalname: "a.svg" }, false],
  ])("UNIT-17 upload %j", (file, ok) => {
    expect(isAllowedImage(file)).toBe(ok);
  });
});
