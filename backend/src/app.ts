import express, { type Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import router from "./routes/index.js";
import path from "path";
import fs from "fs";

const app: Express = express();

const uploadsDir = path.resolve(process.cwd(), "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Behind a reverse proxy (HTTPS terminated there) req.secure follows X-Forwarded-Proto
app.set("trust proxy", process.env.TRUST_PROXY === "true" ? 1 : false);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use("/api/uploads", express.static(uploadsDir));

console.log("Mounting /api routes...");
app.use("/api", router);
console.log("Routes mounted.");

// Production: serve the built frontend (frontend/dist) from the same port, with
// client-side routing falling back to index.html.
const frontendDist = [
  process.env.FRONTEND_DIST,
  path.resolve(process.cwd(), "..", "frontend", "dist"),
  path.resolve(process.cwd(), "frontend", "dist"),
].find((p): p is string => !!p && fs.existsSync(path.join(p, "index.html")));

if (frontendDist) {
  app.use(express.static(frontendDist));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) return next();
    res.sendFile(path.join(frontendDist, "index.html"));
  });
}

// Unknown API routes: JSON 404 (Express would send an HTML page)
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Global error handler
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Client mistakes reported by middleware are 4xx, not server errors
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Malformed JSON in request body" });
  if (err?.type === "entity.too.large" || err?.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Request or file is too large" });
  }
  if (err?.name === "MulterError" || err?.code === "INVALID_FILE_TYPE") {
    return res.status(400).json({ error: err.message || "Invalid upload" });
  }
  // Unique-constraint race (e.g. the same request sent twice at once)
  if (err?.cause?.code === "23505" || err?.code === "23505") {
    return res.status(409).json({ error: "This record already exists" });
  }
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal Server Error" });
});

export default app;
