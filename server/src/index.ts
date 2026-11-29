import "dotenv/config";
import express from "express";
import cors from "cors";
import { db, pool } from "./db/index.js";
import { sql } from "drizzle-orm";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.js";
import syncRoutes from "./routes/sync.js";

const app = express();
const allowedOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: allowedOrigins.length ? allowedOrigins : false,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));

// Better Auth must receive the raw request body before express.json parses it.
const authHandler = toNodeHandler(auth);
app.all("/api/auth/*", (req, res) => {
  // Never trust a client-supplied IP header for authentication rate limits.
  req.headers["x-client-ip"] = req.socket.remoteAddress ?? "";
  return authHandler(req, res);
});
app.use(express.json({ limit: "512kb" }));
app.get("/api/v1", (_req, res) => {
  res.json({
    name: "SONORA API",
    version: "0.3.0",
    status: "configured-awaiting-deployment",
    capabilities: ["health", "email-password-auth", "user-scoped-playlists", "user-scoped-favorites"],
    authPath: "/api/auth",
    syncPath: "/api/v1",
  });
});

app.use("/api/v1", syncRoutes);

app.get("/health", async (_req, res) => {
  try {
    await db.execute(sql`select 1`);
    res.json({ ok: true, service: "sonora-api", database: "connected" });
  } catch {
    res.status(503).json({ ok: false, service: "sonora-api", database: "unavailable" });
  }
});

app.use((_req, res) => {
  res.status(404).json({ error: "not_found", message: "The requested endpoint does not exist." });
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof SyntaxError) {
    res.status(400).json({ error: "invalid_json", message: "Request body must contain valid JSON." });
    return;
  }
  if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
    res.status(409).json({ error: "conflict", message: "That item already exists." });
    return;
  }
  res.status(500).json({ error: "internal_error", message: "An unexpected server error occurred." });
});

const port = Number(process.env.PORT ?? 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port.");
}

const server = app.listen(port, () => console.log(`SONORA API listening on :${port}`));

const shutdown = () => {
  server.close(() => {
    void pool.end().then(() => process.exit(0));
  });
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
