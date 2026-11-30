// Load environment variables from the project-root .env (one level above
// backend/) and from backend/.env if present. Imported first by index.ts so the
// database package sees DATABASE_URL when it is initialised.
import { config } from "dotenv";
import path from "path";

config({
  path: [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "..", ".env")],
  quiet: true,
});
