import "dotenv/config";
import express from "express";
import cors from "cors";
import { db } from "./db/index.js";
import { sql } from "drizzle-orm";

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", async (_req, res) => {
  try {
    await db.execute(sql`select 1`);
    res.json({ ok: true, service: "sonora-api", database: "connected" });
  } catch {
    res.status(503).json({ ok: false, service: "sonora-api", database: "unavailable" });
  }
});

app.get("/api/v1", (_req, res) => {
  res.json({
    name: "SONORA API",
    version: "0.1.0",
    status: "starter",
    note: "Catalog and auth routes require a configured licensed music provider and authentication strategy."
  });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => console.log(`SONORA API listening on :${port}`));
