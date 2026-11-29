import { Router, type Request, type Response, type NextFunction } from "express";
import { and, asc, eq, inArray } from "drizzle-orm";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth.js";
import { db } from "../db/index.js";
import { favorites, playlistTracks, playlists } from "../db/schema.js";

const router = Router();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) {
      res.status(401).json({ error: "unauthorized", message: "Sign in to access cloud library data." });
      return;
    }
    res.locals.userId = session.user.id;
    next();
  } catch {
    res.status(401).json({ error: "unauthorized", message: "A valid session is required." });
  }
});

router.get("/me", async (_req, res) => {
  res.json({ userId: res.locals.userId });
});

router.get("/playlists", async (_req, res, next) => {
  try {
    const userId = res.locals.userId as string;
    const owned = await db.select().from(playlists)
      .where(eq(playlists.userId, userId)).orderBy(asc(playlists.createdAt));
    if (!owned.length) {
      res.json({ playlists: [] });
      return;
    }
    const ids = owned.map((playlist) => playlist.id);
    const entries = await db.select().from(playlistTracks)
      .where(inArray(playlistTracks.playlistId, ids))
      .orderBy(asc(playlistTracks.position));
    const byPlaylist = new Map<string, string[]>();
    for (const entry of entries) {
      const current = byPlaylist.get(entry.playlistId) ?? [];
      current.push(entry.providerTrackId);
      byPlaylist.set(entry.playlistId, current);
    }
    res.json({
      playlists: owned.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        trackIds: byPlaylist.get(playlist.id) ?? [],
        updatedAt: playlist.updatedAt,
      })),
    });
  } catch (error) { next(error); }
});

router.post("/playlists", async (req, res, next) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name || name.length > 80) {
      res.status(400).json({ error: "invalid_name", message: "Playlist name must contain 1 to 80 characters." });
      return;
    }
    const [created] = await db.insert(playlists).values({
      userId: res.locals.userId as string,
      name,
    }).returning({ id: playlists.id, name: playlists.name, updatedAt: playlists.updatedAt });
    res.status(201).json({ playlist: { ...created, trackIds: [] } });
  } catch (error) { next(error); }
});

router.patch("/playlists/:id", async (req, res, next) => {
  try {
    const id = req.params.id;
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!uuidPattern.test(id) || !name || name.length > 80) {
      res.status(400).json({ error: "invalid_request", message: "Provide a valid playlist ID and a name of 1 to 80 characters." });
      return;
    }
    const [updated] = await db.update(playlists).set({ name, updatedAt: new Date() })
      .where(and(eq(playlists.id, id), eq(playlists.userId, res.locals.userId as string)))
      .returning({ id: playlists.id, name: playlists.name, updatedAt: playlists.updatedAt });
    if (!updated) {
      res.status(404).json({ error: "not_found", message: "Playlist not found." });
      return;
    }
    res.json({ playlist: updated });
  } catch (error) { next(error); }
});

router.delete("/playlists/:id", async (req, res, next) => {
  try {
    if (!uuidPattern.test(req.params.id)) {
      res.status(400).json({ error: "invalid_id", message: "Playlist ID is invalid." });
      return;
    }
    const [deleted] = await db.delete(playlists)
      .where(and(eq(playlists.id, req.params.id), eq(playlists.userId, res.locals.userId as string)))
      .returning({ id: playlists.id });
    if (!deleted) {
      res.status(404).json({ error: "not_found", message: "Playlist not found." });
      return;
    }
    res.status(204).end();
  } catch (error) { next(error); }
});

router.put("/playlists/:id/tracks", async (req, res, next) => {
  try {
    const id = req.params.id;
    const trackIds: unknown = req.body?.trackIds;
    if (!uuidPattern.test(id) || !Array.isArray(trackIds) || trackIds.length > 500 ||
        !trackIds.every((value) => typeof value === "string" && value.length > 0 && value.length <= 512)) {
      res.status(400).json({ error: "invalid_tracks", message: "trackIds must be an array of at most 500 non-empty IDs (512 characters max each)." });
      return;
    }
    const [owned] = await db.select({ id: playlists.id }).from(playlists)
      .where(and(eq(playlists.id, id), eq(playlists.userId, res.locals.userId as string)));
    if (!owned) {
      res.status(404).json({ error: "not_found", message: "Playlist not found." });
      return;
    }
    const uniqueIds = [...new Set(trackIds as string[])];
    await db.transaction(async (tx) => {
      await tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, id));
      if (uniqueIds.length) {
        await tx.insert(playlistTracks).values(uniqueIds.map((providerTrackId, position) => ({
          playlistId: id,
          providerTrackId,
          position,
        })));
      }
      await tx.update(playlists).set({ updatedAt: new Date() }).where(eq(playlists.id, id));
    });
    res.json({ playlistId: id, trackIds: uniqueIds });
  } catch (error) { next(error); }
});

router.get("/favorites", async (_req, res, next) => {
  try {
    const rows = await db.select({ trackId: favorites.providerTrackId }).from(favorites)
      .where(eq(favorites.userId, res.locals.userId as string));
    res.json({ trackIds: rows.map((row) => row.trackId) });
  } catch (error) { next(error); }
});

router.put("/favorites", async (req, res, next) => {
  try {
    const trackId = req.body?.trackId;
    if (typeof trackId !== "string" || !trackId.trim() || trackId.length > 512) {
      res.status(400).json({ error: "invalid_track_id", message: "trackId must contain 1 to 512 characters." });
      return;
    }
    await db.insert(favorites).values({
      userId: res.locals.userId as string,
      providerTrackId: trackId,
    }).onConflictDoNothing();
    res.status(204).end();
  } catch (error) { next(error); }
});

router.delete("/favorites", async (req, res, next) => {
  try {
    const trackId = req.body?.trackId;
    if (typeof trackId !== "string" || !trackId.trim() || trackId.length > 512) {
      res.status(400).json({ error: "invalid_track_id", message: "trackId must contain 1 to 512 characters." });
      return;
    }
    await db.delete(favorites).where(and(
      eq(favorites.userId, res.locals.userId as string),
      eq(favorites.providerTrackId, trackId),
    ));
    res.status(204).end();
  } catch (error) { next(error); }
});

export default router;
