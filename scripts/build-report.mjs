#!/usr/bin/env node
/**
 * Builds the project report (docs/report/report.html and the PDF) from the
 * real test results:
 *   docs/evidence/baseline/results.json   – Playwright run on the original code
 *   docs/evidence/baseline/extra-run.json – tests added later, run on the original code
 *   docs/evidence/final/results.json      – Playwright run on the fixed code
 *   docs/evidence/final/unit-results.json – Vitest run on the fixed code
 *   docs/report/bugs.json, docs/report/run-history.json
 *
 *   node scripts/build-report.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const p = (...s) => path.join(root, ...s);
const readJson = (f) => JSON.parse(fs.readFileSync(p(f), "utf8"));

// ---------------------------------------------------------------------------
const TEAM = [
  { roll: "IMT2023031", name: "M. S. Vijay Vignesh" },
  { roll: "IMT2023048", name: "Bhushitha Nagendra Kumar" },
];
const COURSE = "CSE 731 – Software Testing · Term I 2026-27";
const REPO_URL = "https://github.com/phantomxd960/Software_Testing_Final_Project";
const PDF_NAME = `${TEAM.map((t) => t.roll).join("_")}.pdf`;
// ---------------------------------------------------------------------------

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const PROJECTS = ["api", "chromium", "firefox", "webkit"];

/** Playwright JSON -> Map(id -> {title, file, results: {project: status}, duration}) */
function readPlaywright(file) {
  const out = new Map();
  const json = readJson(file);
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const id = (spec.title.match(/^([A-Z][A-Z0-9]*-\d+)/) || [])[1];
      if (!id) continue;
      const entry = out.get(id) ?? { id, title: spec.title.replace(/^[A-Z0-9]+-\d+\s+/, ""), file: spec.file, results: {}, duration: 0 };
      for (const t of spec.tests) {
        const last = t.results.at(-1);
        entry.results[t.projectName] = t.status === "expected" ? "pass" : t.status === "flaky" ? "flaky" : last?.status === "timedOut" ? "timeout" : "fail";
        entry.duration += t.results.reduce((a, r) => a + (r.duration || 0), 0);
      }
      out.set(id, entry);
    }
    for (const s of suite.suites ?? []) walk(s);
  };
  json.suites.forEach(walk);
  return { tests: out, stats: json.stats, startTime: json.stats?.startTime };
}

const baseline = readPlaywright("docs/evidence/baseline/results.json");
const extra = readJson("docs/evidence/baseline/extra-run.json").results;
for (const [id, res] of Object.entries(extra)) {
  const e = baseline.tests.get(id) ?? { id, results: {} };
  e.results = Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v === "pass" ? "pass" : "fail"]));
  e.extra = true;
  baseline.tests.set(id, e);
}
const final = readPlaywright("docs/evidence/final/results.json");
const unit = readJson("docs/evidence/final/unit-results.json");
const bugs = readJson("docs/report/bugs.json");
const history = readJson("docs/report/run-history.json");

// ---------------------------------------------------------------------------
// Test catalogue
const GROUPS = [
  { prefix: "API", name: "API tests (no browser)", technique: "HTTP-level functional and negative tests; results verified in PostgreSQL" },
  { prefix: "AUTH", name: "Registration and authentication", technique: "End-to-end functional testing through the UI, OTP read from the database" },
  { prefix: "E2E", name: "Critical workflows", technique: "Multi-role end-to-end scenarios; every add/edit verified in the database" },
  { prefix: "VAL", name: "Form validation", technique: "Equivalence partitioning and boundary value analysis" },
  { prefix: "BYP", name: "Bypass testing", technique: "Client-side checks bypassed (request tampering, DOM edits, direct API calls)" },
  { prefix: "SES", name: "Session-data testing", technique: "Forged, expired, revoked and swapped session data" },
  { prefix: "ACC", name: "Unauthorized access", technique: "Role-based access control" },
  { prefix: "NET", name: "Network failures", technique: "Fault injection with page.route() and offline mode" },
];
const groupOf = (id) => GROUPS.find((g) => id.startsWith(g.prefix + "-"));
const num = (id) => Number(id.split("-")[1]);
const allIds = [...final.tests.keys()].sort((a, b) => {
  const ga = GROUPS.indexOf(groupOf(a)), gb = GROUPS.indexOf(groupOf(b));
  return ga - gb || num(a) - num(b);
});

const bugsByTest = new Map();
for (const b of bugs.bugs) for (const t of b.tests ?? []) (bugsByTest.get(t) ?? bugsByTest.set(t, []).get(t)).push(b.id);

function cell(status) {
  if (!status) return `<td class="na">–</td>`;
  const cls = { pass: "pass", fail: "fail", timeout: "fail", flaky: "flaky" }[status];
  const label = { pass: "Pass", fail: "Fail", timeout: "Timeout", flaky: "Flaky" }[status];
  return `<td class="${cls}">${label}</td>`;
}

function catalogueRows(ids) {
  return ids
    .map((id) => {
      const f = final.tests.get(id);
      const b = baseline.tests.get(id);
      const projects = id.startsWith("API-") ? ["api"] : ["chromium", "firefox", "webkit"];
      const baseCells = projects.map((pr) => cell(b?.results[pr])).join("");
      const finalCells = projects.map((pr) => cell(f?.results[pr])).join("");
      const pad = id.startsWith("API-") ? `<td class="na"></td><td class="na"></td>` : "";
      const bugsFound = (bugsByTest.get(id) ?? []).join(", ");
      return `<tr><td class="id">${id}</td><td>${esc(f.title)}</td>${baseCells}${pad}${finalCells}${pad}<td class="bugref">${bugsFound}</td></tr>`;
    })
    .join("\n");
}

const catalogue = GROUPS.map((g) => {
  const ids = allIds.filter((id) => id.startsWith(g.prefix + "-"));
  if (!ids.length) return "";
  const isApi = g.prefix === "API";
  const head = isApi
    ? `<tr><th>ID</th><th>Test case</th><th colspan="3">Original code</th><th colspan="3">Fixed code</th><th>Bugs</th></tr>`
    : `<tr><th rowspan="2">ID</th><th rowspan="2">Test case</th><th colspan="3">Original code</th><th colspan="3">Fixed code</th><th rowspan="2">Bugs</th></tr>
       <tr class="sub"><th>Chr</th><th>Ffx</th><th>WK</th><th>Chr</th><th>Ffx</th><th>WK</th></tr>`;
  return `<h3>${esc(g.name)} <span class="count">(${ids.length})</span></h3>
<p class="technique">${esc(g.technique)}</p>
<table class="tc ${isApi ? "api" : ""}"><thead>${head}</thead><tbody>${catalogueRows(ids)}</tbody></table>`;
}).join("\n");

// ---------------------------------------------------------------------------
// Summary numbers
function summarise(run) {
  const per = Object.fromEntries(PROJECTS.map((pr) => [pr, { pass: 0, fail: 0, flaky: 0 }]));
  for (const t of run.tests.values()) {
    for (const [pr, st] of Object.entries(t.results)) {
      if (!per[pr]) continue;
      per[pr][st === "pass" ? "pass" : st === "flaky" ? "flaky" : "fail"] += 1;
    }
  }
  const total = Object.values(per).reduce((a, x) => ({ pass: a.pass + x.pass, fail: a.fail + x.fail, flaky: a.flaky + x.flaky }), { pass: 0, fail: 0, flaky: 0 });
  return { per, total };
}
const baseSum = summarise(baseline);
const finalSum = summarise(final);
const unitTotal = unit.numTotalTests;
const unitPassed = unit.numPassedTests;
const e2eCount = allIds.filter((id) => !id.startsWith("API-")).length;
const apiCount = allIds.filter((id) => id.startsWith("API-")).length;
const runDate = new Date(final.startTime ?? Date.now()).toLocaleString("en-IN", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Kolkata" });

function bar(pass, fail) {
  const total = pass + fail || 1;
  const w = Math.round((pass / total) * 100);
  return `<div class="bar"><div class="ok" style="width:${w}%"></div><div class="ko" style="width:${100 - w}%"></div></div>`;
}
const summaryRows = PROJECTS.map((pr) => {
  const b = baseSum.per[pr], f = finalSum.per[pr];
  const label = { api: "API (no browser)", chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" }[pr];
  return `<tr><td>${label}</td>
    <td>${b.pass + b.fail}</td><td class="num">${b.pass}</td><td class="num failn">${b.fail}</td><td>${bar(b.pass, b.fail)}</td>
    <td class="num">${f.pass}</td><td class="num ${f.fail ? "failn" : ""}">${f.fail}</td><td>${bar(f.pass, f.fail)}</td></tr>`;
}).join("");

// ---------------------------------------------------------------------------
// Bug reports
const sevOrder = { Critical: 0, High: 1, Medium: 2, Low: 3 };
const sevCount = Object.fromEntries(Object.keys(sevOrder).map((s) => [s, bugs.bugs.filter((b) => b.severity === s).length]));
const foundBy = {};
for (const b of bugs.bugs) foundBy[b.foundBy] = (foundBy[b.foundBy] ?? 0) + 1;

const bugIndex = bugs.bugs
  .map((b) => `<tr><td class="id">${b.id}</td><td>${esc(b.title)}</td><td class="sev ${b.severity.toLowerCase()}">${b.severity}</td><td>${esc(b.area)}</td><td>${esc(b.foundBy)}</td><td class="${b.status === "Fixed" ? "pass" : "flaky"}">${esc(b.status)}</td></tr>`)
  .join("");

const bugCards = bugs.bugs
  .map(
    (b) => `<section class="bug">
  <h3><span class="id">${b.id}</span> ${esc(b.title)}</h3>
  <table class="meta"><tr>
    <td><b>Severity</b> <span class="sev ${b.severity.toLowerCase()}">${b.severity}</span></td>
    <td><b>Area</b> ${esc(b.area)}</td>
    <td><b>Found by</b> ${esc(b.foundBy)}${b.tests?.length ? ` – ${b.tests.join(", ")}` : ""}</td>
    <td><b>Status</b> ${esc(b.status)}</td>
  </tr></table>
  <dl>
    <dt>Steps to reproduce</dt><dd><ol>${b.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></dd>
    <dt>Expected</dt><dd>${esc(b.expected)}</dd>
    <dt>Actual</dt><dd>${esc(b.actual)}</dd>
    <dt>Cause</dt><dd>${esc(b.cause)}</dd>
    <dt>Fix</dt><dd>${esc(b.fix)}</dd>
    ${b.evidence ? `<dt>Evidence</dt><dd>${esc(b.evidence)}</dd>` : ""}
  </dl>
</section>`,
  )
  .join("\n");

const historyRows = history.runs
  .map((r) => `<tr><td>${esc(r.when)}</td><td>${esc(r.code)}</td><td>${esc(r.scope)}</td><td class="num">${r.total}</td><td class="num">${r.passed}</td><td class="num ${r.total - r.passed ? "failn" : ""}">${r.total - r.passed}</td><td>${esc(r.notes)}</td></tr>`)
  .join("");

// ---------------------------------------------------------------------------
const diagram = fs.readFileSync(p("docs/report/architecture.svg"), "utf8");
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>FestFinder – Software Testing Project Report</title>
<style>
  @page { size: A4; margin: 16mm 14mm 18mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2328; font-size: 10.2pt; line-height: 1.45; margin: 0; }
  h1 { font-size: 26pt; margin: 0 0 4mm; color: #0b3d63; }
  h2 { font-size: 15pt; color: #0b3d63; border-bottom: 2px solid #0b3d63; padding-bottom: 1.5mm; margin: 8mm 0 3mm; }
  h3 { font-size: 11.5pt; margin: 5mm 0 2mm; color: #13385a; }
  h2.page { break-before: page; }
  p { margin: 1.5mm 0 2.5mm; }
  ul, ol { margin: 1mm 0 2mm; padding-left: 6mm; }
  li { margin: 0.6mm 0; }
  code { font-family: Consolas, "Courier New", monospace; font-size: 9pt; background: #f2f4f7; padding: 0 1mm; border-radius: 2px; }
  table { border-collapse: collapse; width: 100%; margin: 2mm 0 4mm; font-size: 9pt; }
  th, td { border: 1px solid #d0d7de; padding: 1.2mm 1.6mm; vertical-align: top; text-align: left; }
  th { background: #eef3f8; font-weight: 600; }
  tr { break-inside: avoid; }
  .cover { height: 255mm; display: flex; flex-direction: column; justify-content: center; }
  .cover .sub { font-size: 13pt; color: #445; margin-bottom: 10mm; }
  .cover table { width: 70%; font-size: 11pt; }
  .cover .meta { margin-top: 10mm; color: #445; font-size: 10.5pt; }
  .kpis { display: flex; gap: 3mm; margin: 3mm 0 4mm; }
  .kpi { flex: 1; border: 1px solid #d0d7de; border-radius: 3mm; padding: 2.5mm 3mm; background: #f8fafc; }
  .kpi b { display: block; font-size: 17pt; color: #0b3d63; }
  .kpi span { font-size: 8.5pt; color: #57606a; }
  td.id, span.id { font-family: Consolas, monospace; font-weight: 600; white-space: nowrap; }
  table.tc td, table.tc th { font-size: 8pt; padding: 0.9mm 1.2mm; }
  table.tc td:nth-child(2) { width: 52%; }
  table.tc tr.sub th { font-weight: 500; font-size: 7.5pt; text-align: center; }
  td.pass { background: #e6f4ea; color: #1a7f37; text-align: center; font-weight: 600; }
  td.fail { background: #fde7e9; color: #b42318; text-align: center; font-weight: 600; }
  td.flaky { background: #fff4ce; color: #8a6100; text-align: center; font-weight: 600; }
  td.na { color: #aaa; text-align: center; }
  td.bugref { font-family: Consolas, monospace; font-size: 7.5pt; color: #b42318; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.failn { color: #b42318; font-weight: 600; }
  .technique { color: #57606a; font-size: 9pt; font-style: italic; margin-top: -1mm; }
  .count { color: #57606a; font-weight: 400; font-size: 10pt; }
  .bar { display: flex; height: 3.2mm; width: 34mm; border-radius: 1mm; overflow: hidden; background: #eee; }
  .bar .ok { background: #2da44e; } .bar .ko { background: #cf222e; }
  .sev { font-weight: 700; padding: 0 1.5mm; border-radius: 1mm; }
  .sev.critical { background: #8b0000; color: #fff; } .sev.high { background: #cf222e; color: #fff; }
  .sev.medium { background: #f5a623; color: #222; } .sev.low { background: #dbe4ee; color: #222; }
  td.sev { text-align: center; }
  section.bug { border: 1px solid #d0d7de; border-radius: 2mm; padding: 2mm 3.5mm; margin: 3mm 0; break-inside: avoid; }
  section.bug h3 { margin: 1mm 0 1.5mm; }
  section.bug table.meta { margin: 0 0 1.5mm; } section.bug table.meta td { border: none; padding: 0 3mm 0 0; font-size: 8.5pt; }
  section.bug dl { margin: 0; display: grid; grid-template-columns: 30mm 1fr; gap: 0.8mm 3mm; font-size: 9pt; }
  section.bug dt { font-weight: 600; color: #13385a; } section.bug dd { margin: 0; } section.bug ol { margin: 0; padding-left: 4.5mm; }
  .diagram { border: 1px solid #d0d7de; border-radius: 2mm; padding: 2mm; margin: 2mm 0; }
  .diagram svg { width: 100%; height: auto; display: block; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; }
  .note { background: #f6f8fa; border-left: 3px solid #0b3d63; padding: 2mm 3mm; margin: 2mm 0; font-size: 9.3pt; }
</style></head><body>

<div class="cover">
  <h1>Testing FestFinder</h1>
  <div class="sub">End-to-end testing of a college fest portal with Playwright<br>${esc(COURSE)} · Final project</div>
  <table><thead><tr><th>Roll number</th><th>Name</th></tr></thead>
  <tbody>${TEAM.map((t) => `<tr><td>${esc(t.roll)}</td><td>${esc(t.name)}</td></tr>`).join("")}</tbody></table>
  <div class="meta">
    Repository: <b>${esc(REPO_URL)}</b><br>
    Final test run: ${esc(runDate)}<br>
    ${apiCount} API test cases · ${e2eCount} end-to-end test cases × 3 browsers · ${unitTotal} unit tests · ${bugs.bugs.length} defects reported
  </div>
</div>

<h2 class="page">Summary</h2>
<div class="kpis">
  <div class="kpi"><b>${apiCount + e2eCount}</b><span>Playwright test cases (${apiCount} API + ${e2eCount} E2E)</span></div>
  <div class="kpi"><b>${finalSum.total.pass + finalSum.total.fail}</b><span>executions per full run (E2E × 3 browsers)</span></div>
  <div class="kpi"><b>${bugs.bugs.length}</b><span>defects reported (${sevCount.Critical} critical, ${sevCount.High} high)</span></div>
  <div class="kpi"><b>${finalSum.total.pass}/${finalSum.total.pass + finalSum.total.fail}</b><span>passing on the fixed code (+ ${unitPassed}/${unitTotal} unit)</span></div>
</div>
<p>We tested <b>FestFinder</b>, a web portal on which colleges publish fest events and students register for them.
The application has three roles – student, college admin and super admin – and uses email one-time codes (OTP) for login.
We first made the project runnable (it did not install or build on a fresh machine), wrote an automated test suite with
<b>Playwright</b>, ran it against the <b>unchanged application</b>, recorded every failure as a defect, fixed the defects one by one and
ran the suite again. Results below come from the JSON reports of these runs (<code>docs/evidence/</code>).</p>
<table><thead><tr><th rowspan="2">Project</th><th rowspan="2">Tests</th><th colspan="3">Original code</th><th colspan="3">Fixed code</th></tr>
<tr><th>Pass</th><th>Fail</th><th></th><th>Pass</th><th>Fail</th><th></th></tr></thead>
<tbody>${summaryRows}
<tr><th>Total</th><th>${baseSum.total.pass + baseSum.total.fail}</th><th class="num">${baseSum.total.pass}</th><th class="num">${baseSum.total.fail}</th><th></th><th class="num">${finalSum.total.pass}</th><th class="num">${finalSum.total.fail}</th><th></th></tr></tbody></table>
<p class="technique">"Original code" combines the baseline run (run 4: 272 executions) with run 5, in which tests added or rewritten
later were executed on the same unchanged code – so every test below has a result on both versions.</p>
<p>The brief asks for end-to-end tests of registration/authentication, adding and editing records with the database updated,
and other critical workflows, plus negative cases (network failures, unauthorized access, form validation) using a client-side
technique. The suite covers all of these and uses <b>both</b> techniques from the brief: <b>bypass testing</b> (BYP-01…11) and
<b>session-data testing</b> (SES-01…09).</p>

<h2>1. Application under test</h2>
<p>FestFinder (repository <code>bhushitha16/FestFinder</code>, branch <code>final</code>) is a TypeScript monorepo:</p>
<ul>
  <li><b>Frontend</b> (<code>frontend/</code>): React 19 single-page app, Vite, Tailwind, TanStack Query, API hooks generated from an OpenAPI spec.</li>
  <li><b>Backend</b> (<code>backend/</code>): Node.js + Express 5 REST API under <code>/api</code>, cookie sessions stored in the database, file uploads with multer.</li>
  <li><b>Database</b> (<code>packages/db/</code>): PostgreSQL 16 through Drizzle ORM – users, colleges, events, registrations, reviews, bookmarks, photos, sessions, login attempts.</li>
  <li><b>Email</b>: OTP and status emails through a Google Apps Script web app; when not configured (local runs, tests) the message is printed to the server log.</li>
</ul>
<table><thead><tr><th>Role</th><th>Main features</th></tr></thead><tbody>
<tr><td>Student</td><td>Sign up with college email and ID, OTP login, browse/search/filter events, register (pending → approved/rejected), bookmark, review attended events.</td></tr>
<tr><td>College admin</td><td>Apply for a college (one admin per college), OTP login after super-admin approval, create/edit/delete events and sub-events, approve/reject registrations, CSV export, photo gallery, leave the platform.</td></tr>
<tr><td>Super admin</td><td>Separate password login, approve/reject/suspend college admins, platform statistics, all colleges and events.</td></tr>
</tbody></table>

<h2 class="page">2. Architecture</h2>
<div class="diagram">${diagram}</div>
<p>The browser talks to the backend only through <code>/api</code>. Login state is an <b>HttpOnly cookie</b> named <code>session</code>
holding a random 64-character token; the server looks the token up in the <code>sessions</code> table on every request. In
production one Node process serves both the API and the built frontend. The tests start that same production build on port 5181
against a separate database (<code>festfinder_test</code>), which <code>tests/global-setup.ts</code> recreates and seeds before every run.
Test fixtures also connect to this database directly: they create the users and events a test needs and <b>check the database after
every UI action</b>.</p>

<h2>3. Tool choice</h2>
<table><thead><tr><th>Need</th><th>Playwright</th><th>Selenium</th><th>Cypress</th></tr></thead><tbody>
<tr><td>Chromium, Firefox and WebKit (Safari engine)</td><td>Yes, bundled</td><td>Yes, with separate drivers</td><td>No WebKit (experimental)</td></tr>
<tr><td>Intercept / rewrite / fail requests (bypass and network tests)</td><td><code>page.route()</code> built in</td><td>Needs a proxy</td><td><code>cy.intercept()</code></td></tr>
<tr><td>Cookies and session data</td><td><code>context.addCookies()</code>, isolated contexts</td><td>Possible</td><td>Possible, one tab only</td></tr>
<tr><td>Several users at once (admin + student + super admin)</td><td>Several browser contexts in one test</td><td>Several drivers</td><td>Not supported</td></tr>
<tr><td>HTTP API tests in the same runner</td><td><code>request</code> fixture</td><td>No</td><td><code>cy.request()</code></td></tr>
<tr><td>Evidence: traces, screenshots, video, JSON/JUnit</td><td>Built in</td><td>Add-ons</td><td>Partly built in</td></tr>
</tbody></table>
<p>We chose <b>Playwright</b> (with TypeScript, like the application). The deciding points were WebKit support – it found a
Safari-only login bug (BUG-11) – multi-user workflows in one test, and <code>page.route()</code> for bypass testing and fault
injection. <b>Vitest</b> runs the unit tests of the server's validation rules. Postman was not needed because Playwright's
<code>request</code> fixture covers the API tests.</p>

<h2 class="page">4. Test design</h2>
<table><thead><tr><th>Technique</th><th>How it is applied</th><th>Tests</th></tr></thead><tbody>
<tr><td>Functional E2E with database checks</td><td>Every create/update/delete done through the UI is followed by a query on the test database (row exists, fields match, related rows removed).</td><td>AUTH, E2E</td></tr>
<tr><td><b>Bypass testing</b></td><td>Client-side checks are skipped on purpose: the outgoing request is rewritten with <code>page.route()</code> (invalid email, extra <code>role</code>/<code>status</code> fields, deadline after event date, another college's id, rating 9, redirected OTP route); disabled buttons are re-enabled; the API is called directly from the page. The server must still enforce the rule.</td><td>BYP-01…11</td></tr>
<tr><td><b>Session-data testing</b></td><td>The <code>session</code> cookie is forged, expired, revoked in the database, removed in another tab, or valid but for the wrong role; the <code>/api/auth/me</code> response is faked to claim super admin; an admin is suspended while logged in.</td><td>SES-01…09</td></tr>
<tr><td>Equivalence partitioning / boundary values</td><td>Lengths (name, title, description), contact digits (9/10/15/16), deadline = event date vs one minute later, seats, ratings 0/1/5/6/3.5, OTP 5/6/7 digits.</td><td>VAL, UNIT</td></tr>
<tr><td>Fault injection</td><td>Aborted requests, HTTP 500, HTML 502 from a proxy, slow responses, offline browser, blocked third-party script.</td><td>NET-01…08</td></tr>
<tr><td>Access control</td><td>Each role opens pages and endpoints of the other roles.</td><td>ACC, API-24/46</td></tr>
<tr><td>Concurrency</td><td>10 students register for 3 seats at the same instant; one student double-clicks.</td><td>API-37, API-38</td></tr>
<tr><td>Contract check</td><td>API responses compared with the OpenAPI specification shipped in the repository.</td><td>API-53</td></tr>
</tbody></table>
<div class="note"><b>Test isolation.</b> Tests run in parallel (4 workers, three browsers). Each test creates its own uniquely named college, users and
events through the <code>factory</code> fixture, so no test depends on another. The seed data (8 events, 3 colleges, 7 users) is only read.
<b>OTP login</b>: the app emails a 6-digit code; tests read the code the server stored in the database (what the email would contain), so the
real OTP screens are exercised without an email service. Where login itself is not under test, the <code>login</code> fixture creates a
session row and sets the cookie directly.</div>

<h2>5. Problems faced while testing</h2>
<ol>
  <li><b>The project could not be installed or built.</b> The workspace was set up for Replit (Linux): it removed the Windows binaries of esbuild, Rollup and Tailwind and ran an <code>sh</code>-only pre-install hook; the frontend imported two files that did not exist. We fixed the setup first (BUG-12, BUG-29) and restructured the repository into <code>frontend/</code>, <code>backend/</code>, <code>packages/</code>.</li>
  <li><b>Email OTP login.</b> Every student and admin login needs a code sent by email. Tests read the stored code from the database; the server prints mails to its log when no mail service is configured, so the app can also be demonstrated offline.</li>
  <li><b>Third-party script.</b> The login pages load a script from phone.email. Tests block it so they do not depend on an external service; NET-08 checks the page still works without it.</li>
  <li><b>Time zones.</b> Dates are stored in UTC and edited in local time. Browsers run in <code>Asia/Kolkata</code>; this exposed a 5½-hour shift on every event edit (BUG-10).</li>
  <li><b>React ignores clicks on disabled buttons</b> even after the <code>disabled</code> attribute is removed from the DOM, so for BYP-07/08 the bypass sends the request the button would have sent.</li>
  <li><b>Labels not linked to inputs</b> meant fields could not be found by label; tests used placeholders and a label-sibling locator, and VAL-12 reports the accessibility defect.</li>
  <li><b>False passes.</b> Two tests (SES-08, ACC-05) first passed on the original code only because they checked the page before it had finished loading. We rewrote them to wait for the session check (and, for ACC-05, to hold that request back) and re-ran them on the original code, where they fail as they should.</li>
  <li><b>Flaky selectors.</b> <code>getByPlaceholder("123456")</code> also matched the contact field ("1234567890"); cookies added with a page URL were scoped to that path. Both were test-script mistakes, fixed before the baseline run.</li>
</ol>

<h2 class="page">6. Browser compatibility</h2>
<p>All ${e2eCount} end-to-end tests run in Chromium (Chrome/Edge engine), Firefox and WebKit (Safari engine), desktop size, time zone Asia/Kolkata.</p>
<table><thead><tr><th>Browser</th><th>Original code</th><th>Fixed code</th><th>Browser-specific findings</th></tr></thead><tbody>
<tr><td>Chromium</td><td>${baseSum.per.chromium.pass} / ${baseSum.per.chromium.pass + baseSum.per.chromium.fail} pass</td><td>${finalSum.per.chromium.pass} / ${finalSum.per.chromium.pass + finalSum.per.chromium.fail} pass</td><td>None; same defects as the other browsers.</td></tr>
<tr><td>Firefox</td><td>${baseSum.per.firefox.pass} / ${baseSum.per.firefox.pass + baseSum.per.firefox.fail} pass</td><td>${finalSum.per.firefox.pass} / ${finalSum.per.firefox.pass + finalSum.per.firefox.fail} pass</td><td>None.</td></tr>
<tr><td>WebKit</td><td>${baseSum.per.webkit.pass} / ${baseSum.per.webkit.pass + baseSum.per.webkit.fail} pass</td><td>${finalSum.per.webkit.pass} / ${finalSum.per.webkit.pass + finalSum.per.webkit.fail} pass</td><td><b>Login through the OTP form failed</b> (AUTH-01/02/07/10, E2E-01/14, SES-09): the production server always marked the session cookie <code>Secure</code>, and WebKit (Safari) does not store Secure cookies received over plain <code>http://</code>, while Chromium and Firefox make an exception for localhost. Fixed in BUG-11.</td></tr>
</tbody></table>

<h2 class="page">7. Test cases</h2>
<p>Every test case, with its result on the original and on the fixed code. Pass/Fail per browser (Chr = Chromium, Ffx = Firefox,
WK = WebKit). The last column lists the defects a failing test revealed. A test that fails on the original code and passes on the
fixed code is the regression test for that defect.</p>
${catalogue}
<h3>Unit tests <span class="count">(${unitTotal})</span></h3>
<p class="technique">Vitest, <code>tests/unit/validation.test.ts</code>: boundary values and equivalence classes for the server-side validation rules
(sign-up fields, contact numbers, event dates and seats, ratings, OTP format, CSV escaping, trusted URLs, upload types).
Result on the fixed code: <b>${unitPassed} / ${unitTotal} passed</b>.</p>

<h2 class="page">8. Bug reports</h2>
<div class="two">
<table><thead><tr><th>Severity</th><th>Defects</th></tr></thead><tbody>
${Object.entries(sevCount).map(([s, n]) => `<tr><td><span class="sev ${s.toLowerCase()}">${s}</span></td><td class="num">${n}</td></tr>`).join("")}
</tbody></table>
<table><thead><tr><th>Found by</th><th>Defects</th></tr></thead><tbody>
${Object.entries(foundBy).map(([s, n]) => `<tr><td>${esc(s)}</td><td class="num">${n}</td></tr>`).join("")}
</tbody></table>
</div>
<table><thead><tr><th>ID</th><th>Defect</th><th>Severity</th><th>Area</th><th>Found by</th><th>Status</th></tr></thead><tbody>${bugIndex}</tbody></table>
${bugCards}

<h2 class="page">9. Pass/fail summary and run history</h2>
<p>Full runs: <b>original code</b> ${baseSum.total.pass} passed / ${baseSum.total.fail} failed; <b>fixed code</b>
${finalSum.total.pass} passed / ${finalSum.total.fail} failed (${finalSum.total.flaky} flaky). Unit tests on the fixed code: ${unitPassed}/${unitTotal}.</p>
<table><thead><tr><th>Run</th><th>Code</th><th>Scope</th><th>Total</th><th>Pass</th><th>Fail</th><th>Notes</th></tr></thead><tbody>${historyRows}</tbody></table>

<h2>10. Repository and how to run</h2>
<p>Repository: <b>${esc(REPO_URL)}</b>. Git history: <code>original</code> tag = code as received; then the restructuring commit, the test-suite
commit (with the baseline evidence), the fix commits, and the final run.</p>
<table><thead><tr><th>Command</th><th>What it does</th></tr></thead><tbody>
<tr><td><code>npm run start</code></td><td>Creates <code>.env</code>, installs dependencies, starts PostgreSQL in Docker, creates tables, loads demo data, builds and serves the app on http://localhost:5000.</td></tr>
<tr><td><code>pnpm test:unit</code></td><td>Unit tests (Vitest).</td></tr>
<tr><td><code>pnpm test:e2e</code></td><td>All Playwright tests: API + Chromium + Firefox + WebKit (builds and starts its own server on port 5181).</td></tr>
<tr><td><code>pnpm test:report</code></td><td>Opens the HTML report with traces and screenshots of failures.</td></tr>
<tr><td><code>pnpm report</code></td><td>Rebuilds this report from the JSON results.</td></tr>
</tbody></table>
<table><thead><tr><th>Folder</th><th>Contents</th></tr></thead><tbody>
<tr><td><code>tests/api</code>, <code>tests/e2e</code>, <code>tests/unit</code></td><td>Test specifications</td></tr>
<tr><td><code>tests/support</code></td><td>Fixtures (database, factory, login) and page objects</td></tr>
<tr><td><code>docs/evidence/baseline</code>, <code>docs/evidence/final</code></td><td>JSON and JUnit results of the runs used in this report</td></tr>
<tr><td><code>docs/requirements.md</code></td><td>Original requirements of the application (used as the test oracle)</td></tr>
</tbody></table>
</body></html>`;

fs.mkdirSync(p("docs/report"), { recursive: true });
fs.writeFileSync(p("docs/report/report.html"), html);

const { chromium } = await import("@playwright/test");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html, { waitUntil: "load" });
await page.pdf({
  path: p("docs/report", PDF_NAME),
  format: "A4",
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: "<div></div>",
  footerTemplate: `<div style="font-size:7pt;color:#666;width:100%;padding:0 14mm;display:flex;justify-content:space-between">
    <span>FestFinder – Software Testing report · ${TEAM.map((t) => t.roll).join(", ")}</span>
    <span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
  margin: { top: "14mm", bottom: "16mm", left: "12mm", right: "12mm" },
});
await browser.close();
console.log(`Wrote docs/report/report.html and docs/report/${PDF_NAME}`);
console.log(`  original: ${baseSum.total.pass} passed / ${baseSum.total.fail} failed;  fixed: ${finalSum.total.pass} passed / ${finalSum.total.fail} failed;  unit ${unitPassed}/${unitTotal};  bugs ${bugs.bugs.length}`);
