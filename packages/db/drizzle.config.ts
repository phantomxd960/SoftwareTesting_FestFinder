import { defineConfig } from "drizzle-kit";
import { config } from "dotenv";
import path from "path";

// Load the project-root .env (two levels up) when run via pnpm scripts.
config({ path: path.resolve(__dirname, "..", "..", ".env"), quiet: true });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set. Copy .env.example to .env first.");
}

export default defineConfig({
  schema: "./src/schema/*.ts",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
