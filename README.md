# FestFinder – College Fest Portal, with an end-to-end test suite

FestFinder is a web portal where colleges publish their fest events and students
discover and register for them. This repository contains the application and the
automated test suite built for the **CSE 731 Software Testing** final project.

| Team member | Roll number |
|---|---|
| M. S. Vijay Vignesh | IMT2023031 |
| Bhushitha Nagendra Kumar | IMT2023048 |

**Report:** [`docs/report/IMT2023031_IMT2023048.pdf`](docs/report/IMT2023031_IMT2023048.pdf)

---

## The application

| Role | What they can do |
|---|---|
| **Student** | Sign up with college email and ID, log in with an emailed one-time code (OTP), search and filter events, register (pending → approved / rejected), save events, review events they attended |
| **College admin** | Apply for their college (one admin per college), log in after super admin approval, create / edit / delete events and sub-events, approve or reject registrations, export CSV, upload photo galleries |
| **Super admin** | Separate password login, approve / reject / suspend college admins, platform statistics |

```
frontend/            React 19 single-page app (Vite, Tailwind, TanStack Query)
backend/             Express 5 REST API under /api (sessions, validation, uploads, email)
packages/db/         PostgreSQL schema (Drizzle ORM) and demo data (seed)
packages/api-spec/   OpenAPI specification; api-client / api-zod are generated from it
tests/
  api/               API tests (Playwright request, no browser)
  e2e/               End-to-end tests (Chromium, Firefox, WebKit)
  unit/              Unit tests of the server's validation rules (Vitest)
  support/           Fixtures (database, factory, login) and page objects
docs/
  report/            Project report (PDF + HTML), bug reports, architecture diagram
  evidence/          JSON / JUnit results of the test runs used in the report
  requirements.md    Original requirements of the application
scripts/             start.mjs (one-command start), build-report.mjs
docker-compose.yml   PostgreSQL 16 (+ a separate test database)
```

## Run the app (one command)

Requirements: **Node.js 20.19+**, **Docker Desktop** (running). pnpm is used automatically.

```bash
npm run start          # http://localhost:5000
npm run start:fresh    # same, but reloads the demo data first
```

The first run installs dependencies, starts PostgreSQL in Docker, creates the tables,
loads demo data, builds and starts the app.

| Account | Login |
|---|---|
| Super admin | `superadmin@festportal.com` / `superadmin123` at `/superadmin/login` |
| Students | `asha@iiitb.test`, `ravi@nitk.test`, `meera@christ.test` |
| College admins | `admin@iiitb.test`, `admin@nitk.test`, `admin@christ.test` |
| Admin awaiting approval | `admin@rvce.test` |

Students and college admins log in with a **one-time code**. When no email service is
configured (`GAS_WEBAPP_URL` empty in `.env`), the code is printed in the server
console as `[mail:console] … Your OTP for FestFinder login is: 123456`.

Development mode with hot reload: `pnpm db:up && pnpm db:push && pnpm db:seed && pnpm dev`
(frontend on http://localhost:5173, API on port 5000).

## Run the tests

```bash
npx playwright install chromium firefox webkit   # once
pnpm test:unit                                   # 61 unit tests (Vitest)
pnpm test:e2e                                    # 54 API + 76 E2E × 3 browsers = 282
pnpm test:e2e:chromium                           # API + Chromium only (faster)
pnpm test:report                                 # HTML report with traces of failures
npx playwright test --ui                         # watch tests run step by step
```

Docker must be running. Playwright builds the app, starts it on port **5181** against a
separate database (`festfinder_test`), recreates and seeds that database before each
run, and stops the server afterwards – your demo data is never touched.

| Spec | What it tests |
|---|---|
| `tests/e2e/auth.spec.ts` | Sign-up and OTP login for students and admins, super admin login, logout, sessions |
| `tests/e2e/workflows.spec.ts` | Cross-role workflows: onboarding, registration approval, event create/edit/delete, bookmarks, reviews, CSV export, photo gallery – each checked in the database |
| `tests/e2e/validation.spec.ts` | Form validation with boundary values |
| `tests/e2e/bypass.spec.ts` | **Bypass testing**: client-side checks skipped (tampered requests, re-enabled buttons, direct API calls) |
| `tests/e2e/session.spec.ts` | **Session-data testing**: forged, expired, revoked, swapped session cookies |
| `tests/e2e/access.spec.ts` | Unauthorized access by role |
| `tests/e2e/network.spec.ts` | Network failures, server errors, slow responses, offline mode |
| `tests/api/*.spec.ts` | API rules, security checks, concurrency, API contract |

## Results

| | Original code | Fixed code |
|---|---|---|
| Playwright (282 executions) | 180 passed, 102 failed | **282 passed** |
| Unit tests | – | **61 passed** |

The suite found **41 defects** (3 critical, 10 high), among them: logging in as any user
through the phone.email callback, admins skipping super-admin approval, unlimited OTP
guessing, event overbooking under concurrent registration, a 5½-hour shift on every
event edit, a college page that crashed, and a login failure that only happens in
Safari/WebKit. Details, steps to reproduce and fixes are in the report and in
[`docs/report/bugs.json`](docs/report/bugs.json).

Git history: tag `original` is the code as received; then *restructure*, *test suite +
baseline run*, *server fixes*, *UI fixes*, *final run and report*.

`pnpm report` rebuilds the report from the JSON results in `docs/evidence/`.
