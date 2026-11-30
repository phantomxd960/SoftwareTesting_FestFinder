#!/usr/bin/env node
/**
 * One-command start for a demo:   npm run start      (or: npm run start:fresh)
 *
 *  1. creates .env from .env.example if it is missing
 *  2. installs dependencies if node_modules is missing
 *  3. starts PostgreSQL in Docker and waits until it is healthy
 *  4. creates / updates the database tables
 *  5. loads the demo data if the database is empty (--fresh: always reload it)
 *  6. builds the frontend and the backend
 *  7. starts the app on http://localhost:PORT (default 5000)
 */
import { spawnSync, spawn } from "node:child_process";
import { existsSync, copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const fresh = process.argv.includes("--fresh");
const skipBuild = process.argv.includes("--no-build");
const isWin = process.platform === "win32";

const step = (msg) => console.log(`\n\x1b[36m> ${msg}\x1b[0m`);
const fail = (msg) => {
  console.error(`\n\x1b[31mx ${msg}\x1b[0m`);
  process.exit(1);
};

function run(cmd, args, { allowFail = false, quiet = false, env = {} } = {}) {
  const r = spawnSync(cmd, args, {
    stdio: quiet ? "pipe" : "inherit",
    shell: isWin,
    env: { ...process.env, ...env },
  });
  if (r.status !== 0 && !allowFail) fail(`Command failed: ${cmd} ${args.join(" ")}`);
  return r;
}
const has = (cmd) => run(cmd, ["--version"], { allowFail: true, quiet: true }).status === 0;

/** Minimal .env reader (KEY="value" lines). */
function readEnv(file) {
  const env = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

// 1. configuration
if (!existsSync(".env")) {
  step("Creating .env from .env.example");
  copyFileSync(".env.example", ".env");
}
const env = { ...readEnv(".env"), ...process.env };
const port = env.PORT || "5000";

// 2. dependencies
const pnpm = has("pnpm") ? ["pnpm"] : ["npx", "-y", "pnpm@10"];
const pn = (args, opts) => run(pnpm[0], [...pnpm.slice(1), ...args], opts);
if (!existsSync("node_modules")) {
  step("Installing dependencies (first run only, a few minutes)");
  pn(["install"]);
}

// 3. database
step("Starting PostgreSQL (Docker)");
if (!has("docker")) fail("Docker is not installed or not on PATH. Install Docker Desktop and start it.");
if (run("docker", ["info"], { allowFail: true, quiet: true }).status !== 0) {
  fail("Docker is installed but not running. Start Docker Desktop and try again.");
}
run("docker", ["compose", "up", "-d", "--wait"]);

// 4. tables
step("Creating / updating database tables");
pn(["--filter", "@workspace/db", "run", "push-force"], { quiet: true });

// 5. demo data
const { default: pg } = await import("pg");
const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
const { rows } = await client.query("SELECT count(*)::int AS n FROM users");
await client.end();
if (fresh || rows[0].n === 0) {
  step(fresh ? "Reloading demo data (--fresh)" : "Loading demo data");
  pn(["--filter", "@workspace/db", "run", "seed"]);
} else {
  step(`Database already has ${rows[0].n} users - keeping them (npm run start:fresh resets the demo data)`);
}

// 6. build
if (!skipBuild) {
  step("Building frontend and backend");
  pn(["--filter", "./frontend", "run", "build"]);
  pn(["--filter", "./backend", "run", "build"]);
}
if (!existsSync("backend/dist/index.cjs")) fail("Build output missing - run without --no-build.");

// 7. serve
step("Starting FestFinder");
console.log(`
  App:          http://localhost:${port}
  Super admin:  ${env.SUPER_ADMIN_EMAIL || "superadmin@festportal.com"} / ${env.SUPER_ADMIN_PASSWORD || "superadmin123"}
                (http://localhost:${port}/superadmin/login)

  Students and college admins sign in with a one-time code (OTP).
  No email is sent locally: the code is printed below as  [mail:console] ...

  Students:       asha@iiitb.test   ravi@nitk.test   meera@christ.test
  College admins: admin@iiitb.test  admin@nitk.test  admin@christ.test
  Pending admin:  admin@rvce.test   (approve it from the super admin console)

  Press Ctrl+C to stop.
`);
const server = spawn(process.execPath, ["dist/index.cjs"], {
  cwd: path.join(root, "backend"),
  stdio: "inherit",
  env: { ...env, PORT: port },
});
const stop = () => server.kill("SIGINT");
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", (code) => process.exit(code ?? 0));
