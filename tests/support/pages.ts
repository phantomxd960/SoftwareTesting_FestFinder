/**
 * Page objects and UI helpers.
 *
 * Form inputs in this app are not linked to their <label> elements (see VAL-12),
 * so fields are located by placeholder or by the label that precedes them.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import type { Factory } from "./fixtures";

/** Input/select/textarea that directly follows a <label> with this exact text. */
export function field(scope: Page | Locator, label: string) {
  return scope.locator(`xpath=.//label[normalize-space()="${label}"]/following-sibling::*[1]`);
}

/** Wait until the server has stored a fresh OTP for this user and return it. */
export async function waitForOtp(factory: Factory, email: string, previous?: string | null) {
  let otp: string | null = null;
  await expect
    .poll(async () => {
      otp = await factory.otp(email);
      return otp !== null && otp !== previous;
    }, { message: `OTP for ${email}` })
    .toBe(true);
  return otp!;
}

export class StudentLoginPage {
  constructor(private page: Page) {}
  email = () => this.page.getByPlaceholder("student@college.edu");
  otp = () => this.page.getByPlaceholder("••••••");
  sendOtp = () => this.page.getByRole("button", { name: "Send OTP" });
  verify = () => this.page.getByRole("button", { name: "Verify & Login" });

  async goto() {
    await this.page.goto("/student/login");
  }

  async requestOtp(email: string) {
    await this.email().fill(email);
    await this.sendOtp().click();
  }

  /** Full OTP login through the UI. */
  async login(factory: Factory, email: string) {
    await this.goto();
    const before = await factory.otp(email);
    await this.requestOtp(email);
    await expect(this.otp()).toBeVisible();
    await this.otp().fill(await waitForOtp(factory, email, before));
    await this.verify().click();
    await expect(this.page).toHaveURL(/\/student\/dashboard$/);
  }
}

export class StudentSignupPage {
  constructor(private page: Page) {}
  fullName = () => this.page.getByPlaceholder("John Doe");
  contact = () => this.page.getByPlaceholder("1234567890");
  college = () => this.page.locator("form select");
  email = () => this.page.getByPlaceholder("student@college.edu");
  idNumber = () => this.page.getByPlaceholder("Ex: 2021ABC123");
  submit = () => this.page.getByRole("button", { name: "Send Verification Code" });
  otp = () => this.page.getByPlaceholder("123456", { exact: true });
  verify = () => this.page.getByRole("button", { name: "Verify & Login" });

  async goto() {
    await this.page.goto("/student/signup");
    await expect(this.college().locator("option").first()).toBeAttached();
  }

  async fill(d: { name: string; contact: string; college?: string; email: string; idNumber: string }) {
    await this.fullName().fill(d.name);
    await this.contact().fill(d.contact);
    if (d.college) await this.college().selectOption({ label: d.college });
    await this.email().fill(d.email);
    await this.idNumber().fill(d.idNumber);
  }
}

export class AdminLoginPage {
  constructor(private page: Page) {}
  email = () => this.page.getByPlaceholder("admin@college.edu");
  otp = () => this.page.getByPlaceholder("123456", { exact: true });
  continue = () => this.page.getByRole("button", { name: "Continue" });
  verify = () => this.page.getByRole("button", { name: "Verify & Login" });

  async goto() {
    await this.page.goto("/admin/login");
  }

  async enterEmailAndOtp(factory: Factory, email: string) {
    await this.goto();
    const before = await factory.otp(email);
    await this.email().fill(email);
    await this.continue().click();
    await expect(this.otp()).toBeVisible();
    await this.otp().fill(await waitForOtp(factory, email, before));
    await this.verify().click();
  }
}

export class AdminSignupPage {
  constructor(private page: Page) {}
  fullName = () => this.page.getByPlaceholder("Jane Smith");
  email = () => this.page.getByPlaceholder("admin@college.edu");
  collegeName = () => this.page.getByPlaceholder("e.g. National Institute of Technology");
  contact = () => this.page.getByPlaceholder("1234567890");
  designation = () => this.page.getByPlaceholder("e.g. Cultural Secretary");
  submit = () => this.page.getByRole("button", { name: "Send Verification Code" });
  otp = () => this.page.getByPlaceholder("123456", { exact: true });
  verify = () => this.page.getByRole("button", { name: "Verify & Submit Application" });

  async goto() {
    await this.page.goto("/admin/signup");
  }
}

export class SuperAdminLoginPage {
  constructor(private page: Page) {}
  email = () => this.page.getByPlaceholder("admin@system.local");
  password = () => this.page.getByPlaceholder("••••••••");
  submit = () => this.page.getByRole("button", { name: "Authenticate" });

  async login(email: string, password: string) {
    await this.page.goto("/superadmin/login");
    await this.email().fill(email);
    await this.password().fill(password);
    await this.submit().click();
  }
}

export class AdminDashboard {
  constructor(private page: Page) {}

  async goto() {
    await this.page.goto("/admin/dashboard");
    await expect(this.page.getByRole("heading", { name: "Admin Dashboard" })).toBeVisible();
  }

  /** The card of one event in "Manage Events". */
  card(title: string) {
    return this.page
      .locator("h3", { hasText: title })
      .locator("xpath=ancestor::div[contains(@class,'overflow-hidden')][1]");
  }

  dialog() {
    return this.page.locator("div.fixed.inset-0").filter({ has: this.page.locator("h2") });
  }

  async fillEventForm(d: Partial<{ title: string; category: string; venue: string; description: string; date: string; deadline: string; max: string }>) {
    const dlg = this.dialog();
    if (d.title !== undefined) await field(dlg, "Event Title").fill(d.title);
    if (d.category !== undefined) await field(dlg, "Category").selectOption(d.category);
    if (d.venue !== undefined) await field(dlg, "Venue").fill(d.venue);
    if (d.description !== undefined) await field(dlg, "Description").fill(d.description);
    if (d.date !== undefined) await field(dlg, "Event Date").fill(d.date);
    if (d.deadline !== undefined) await field(dlg, "Reg. Deadline").fill(d.deadline);
    if (d.max !== undefined) await field(dlg, "Max Participants (Optional)").fill(d.max);
  }
}

/** yyyy-MM-ddTHH:mm in the browser's time zone (Asia/Kolkata), for datetime-local inputs. */
export function localInput(d: Date, timeZone = "Asia/Kolkata") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
