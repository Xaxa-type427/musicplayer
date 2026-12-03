import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Lexicon, VoiceIdentity } from "./types.js";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface Paths {
  root: string;
  identity: string;
  lexicon: string;
  cache: string;
  takes: string;
  assembled: string;
  auditions: string;
  reports: string;
}

export function getPaths(root = process.env.LEOVERSE_VOICE_ROOT ?? PACKAGE_ROOT): Paths {
  return {
    root,
    identity: join(root, "config", "voice-identity.json"),
    lexicon: join(root, "config", "lexicon.json"),
    cache: join(root, "audio", "cache"),
    takes: join(root, "audio", "takes"),
    assembled: join(root, "audio", "assembled"),
    auditions: join(root, "audio", "auditions"),
    reports: join(root, "output", "reports"),
  };
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

export function loadIdentity(paths: Paths): VoiceIdentity {
  const id = readJson<VoiceIdentity>(paths.identity);
  if (!id.modelId || !id.outputFormat) throw new Error(`${paths.identity}: modelId and outputFormat are required.`);
  return id;
}

export function loadLexicon(paths: Paths): Lexicon {
  return existsSync(paths.lexicon) ? readJson<Lexicon>(paths.lexicon) : {};
}

/**
 * Load a local .env (git-ignored) if present. Values already in the environment win,
 * so CI / secret-manager injected variables are never overridden.
 */
export function loadDotEnv(root: string): void {
  const p = join(root, ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
    if (process.env[m[1]!] === undefined && value !== "") process.env[m[1]!] = value;
  }
}
