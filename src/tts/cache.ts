import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { readJson, writeJson } from "../config.js";
import type { SynthesisRequest, SynthesisResult } from "./engine.js";

/** Bump when anything that changes audio for the same inputs changes in the pipeline. */
export const PIPELINE_VERSION = 1;

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** Content address of a synthesis: identical inputs -> identical key -> no second API call. */
export function cacheKey(engine: string, req: SynthesisRequest): string {
  return createHash("sha256").update(stable({ v: PIPELINE_VERSION, engine, ...req })).digest("hex").slice(0, 24);
}

export const hashText = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);

/** Stable per-segment seed: survives segments being inserted/reordered; each take gets a new seed. */
export function seedFor(seedBase: number, ttsText: string, take: number): number {
  const h = parseInt(createHash("sha256").update(ttsText).digest("hex").slice(0, 8), 16);
  return (seedBase + h + (take - 1) * 7919) % 4294967295;
}

export interface CacheMeta {
  key: string;
  engine: string;
  file: string;
  createdAt: string;
  requestId?: string;
  characterCost?: number;
  request: Omit<SynthesisRequest, "text"> & { textHash: string; textLength: number };
}

export class AudioCache {
  constructor(private dir: string) {}

  private paths(engine: string, key: string, ext = "mp3") {
    const d = join(this.dir, engine);
    return { dir: d, audio: join(d, `${key}.${ext}`), meta: join(d, `${key}.json`) };
  }

  /** Returned metas carry an absolute `file`; on disk it is stored relative to the cache dir. */
  get(engine: string, key: string): CacheMeta | null {
    const p = this.paths(engine, key);
    if (!existsSync(p.meta)) return null;
    const stored = readJson<CacheMeta>(p.meta);
    const meta = { ...stored, file: join(this.dir, stored.file) };
    return existsSync(meta.file) ? meta : null;
  }

  put(engine: string, key: string, req: SynthesisRequest, res: SynthesisResult): CacheMeta {
    const p = this.paths(engine, key, res.ext);
    mkdirSync(p.dir, { recursive: true });
    writeFileSync(p.audio, res.audio);
    const { text, ...rest } = req;
    const meta: CacheMeta = {
      key,
      engine,
      file: p.audio,
      createdAt: new Date().toISOString(),
      requestId: res.requestId,
      characterCost: res.characterCost,
      request: { ...rest, textHash: hashText(text), textLength: text.length },
    };
    writeJson(p.meta, { ...meta, file: relative(this.dir, p.audio) });
    return meta;
  }

  read(meta: CacheMeta): Buffer {
    return readFileSync(meta.file);
  }
}

export type TakeStatus = "pending" | "approved" | "rejected";

export interface QcSummary {
  verdict: "pass" | "warn" | "fail";
  issues: string[];
}

export interface Take {
  take: number;
  cacheKey: string;
  engine: string;
  /** Audio path relative to the voice package root (portable across clones). */
  file: string;
  seed: number;
  textHash: string;
  emotion: string;
  createdAt: string;
  requestId?: string;
  status: TakeStatus;
  note?: string;
  qc?: QcSummary;
}

export interface TakeRegistry {
  segmentId: string;
  takes: Take[];
}

/** Per-sheet, per-segment record of every take, its QC result and its review status. */
export class TakeStore {
  constructor(private dir: string, sheetPath: string) {
    this.dir = join(dir, basename(sheetPath).replace(/\.direction\.json$|\.json$/, ""));
  }

  private file(segmentId: string) {
    return join(this.dir, `${segmentId}.json`);
  }

  load(segmentId: string): TakeRegistry {
    const f = this.file(segmentId);
    return existsSync(f) ? readJson<TakeRegistry>(f) : { segmentId, takes: [] };
  }

  save(reg: TakeRegistry): void {
    writeJson(this.file(reg.segmentId), reg);
  }

  /** Takes recorded for the segment's current text + engine (older text revisions are stale). */
  current(segmentId: string, textHash: string, engine: string): Take[] {
    return this.load(segmentId).takes.filter((t) => t.textHash === textHash && t.engine === engine);
  }

  /** The take that represents the segment: the approved one, else the newest non-rejected. */
  active(segmentId: string, textHash: string, engine: string): Take | null {
    const takes = this.current(segmentId, textHash, engine);
    return takes.find((t) => t.status === "approved") ?? [...takes].reverse().find((t) => t.status !== "rejected") ?? null;
  }

  setStatus(segmentId: string, take: number, status: TakeStatus, note?: string): Take {
    const reg = this.load(segmentId);
    const t = reg.takes.find((x) => x.take === take);
    if (!t) throw new Error(`Segment ${segmentId} has no take ${take}.`);
    if (status === "approved") {
      // Exactly one approved take per text revision.
      for (const other of reg.takes) if (other !== t && other.status === "approved" && other.textHash === t.textHash) other.status = "pending";
    }
    t.status = status;
    if (note) t.note = note;
    this.save(reg);
    return t;
  }
}
