/**
 * Runs once before the suite: recreates the schema in the test database and
 * loads the seed data (packages/db/src/seed.ts).
 */
import { execSync } from "child_process";
import path from "path";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { seed } from "@workspace/db/seed";
import * as schema from "@workspace/db/schema";

export default async function globalSetup() {
  const url = process.env.TEST_DATABASE_URL!;

  execSync("pnpm exec drizzle-kit push --force --config ./drizzle.config.ts", {
    cwd: path.resolve(__dirname, "..", "packages", "db"),
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });

  const pool = new pg.Pool({ connectionString: url });
  try {
    await seed(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}
