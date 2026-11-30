// Wipes and re-seeds the database in DATABASE_URL:  pnpm db:seed
import { config } from "dotenv";
import path from "path";

config({ path: path.resolve(import.meta.dirname, "..", "..", "..", ".env"), quiet: true });

const { seed, SUPER_ADMIN } = await import("./seed");
const { db, pool } = await import("./index");

try {
  await seed(db);
  console.log("Database seeded.");
  console.log(`Super admin: ${SUPER_ADMIN.email} / ${SUPER_ADMIN.password}`);
  console.log("Students and college admins log in with an email OTP (printed in the server console).");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
