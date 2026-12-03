import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getPaths, readJson } from "../src/config.js";
import { VoiceProduction } from "../src/pipeline/production.js";
import { analyseFile, analyseSamples } from "../src/qc/analyze.js";
import { alignWords, checkSegment } from "../src/qc/checks.js";
import { cacheKey, seedFor, TakeStore } from "../src/tts/cache.js";
import { MockEngine, type SynthesisRequest, type SynthesisResult, type TtsEngine } from "../src/tts/engine.js";
import { classifyError, TtsError, withRetry } from "../src/tts/errors.js";
import { ElevenLabsError } from "@elevenlabs/elevenlabs-js";
import type { VoiceIdentity } from "../src/types.js";

const ROOT = join(__dirname, "..");

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "leo-voice-"));
  cpSync(join(ROOT, "config"), join(root, "config"), { recursive: true });
  cpSync(join(ROOT, "samples"), join(root, "samples"), { recursive: true, filter: (p) => !p.endsWith(".direction.json") });
  return getPaths(root);
}

/** Behaves like a real (paid) engine for gate tests, but produces mock audio. */
class FakePaidEngine implements TtsEngine {
  readonly name = "elevenlabs";
  calls: SynthesisRequest[] = [];
  private inner = new MockEngine();
  async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
    this.calls.push(req);
    return this.inner.synthesize(req);
  }
}

function setIdentity(paths: ReturnType<typeof getPaths>, patch: Partial<VoiceIdentity>) {
  const id = readJson<VoiceIdentity>(paths.identity);
  writeFileSync(paths.identity, JSON.stringify({ ...id, ...patch }));
}

describe("end-to-end with mock engine", () => {
  let paths: ReturnType<typeof getPaths>;
  beforeEach(() => {
    paths = sandbox();
  });

  it("directs, generates, caches, and assembles a timeline that matches the audio", async () => {
    const engine = new MockEngine();
    const prod = new VoiceProduction(paths, engine);
    const { path } = prod.direct(join(paths.root, "samples/voice-test-emotions.md"));
    const report = await prod.generate(path);
    expect(engine.calls).toBe(8);
    expect(report.verdict).not.toBe("fail");
    expect(report.segments).toHaveLength(8);

    await prod.generate(path); // second run: everything cached
    expect(engine.calls).toBe(8);

    const { audio, manifest } = prod.assemble(path);
    const dur = parseFloat(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", audio]).toString());
    expect(Math.abs(dur - manifest.totalSec)).toBeLessThan(0.05);
    // Segments are ordered, non-overlapping, and gaps equal the directed pauses.
    const sheet = prod.loadSheet(path);
    manifest.segments.forEach((s, i) => {
      expect(s.endSec).toBeGreaterThan(s.startSec);
      const next = manifest.segments[i + 1];
      if (next) expect(next.startSec - s.endSec).toBeCloseTo(sheet.segments[i]!.pauseAfterMs / 1000, 2);
    });
  });

  it("regenerate creates a new take with a new seed; approval pins the take", async () => {
    const engine = new MockEngine();
    const prod = new VoiceProduction(paths, engine);
    const { path } = prod.direct(join(paths.root, "samples/voice-test-emotions.md"));
    await prod.generate(path, { segments: ["s001", "s002"] });
    await prod.generate(path, { segments: ["s002"], regenerate: ["s002"] });
    const store = new TakeStore(paths.takes, path);
    const takes = store.load("s002").takes;
    expect(takes.map((t) => t.take)).toEqual([1, 2]);
    expect(takes[0]!.seed).not.toBe(takes[1]!.seed);
    expect(engine.calls).toBe(3);

    store.setStatus("s002", 1, "approved");
    const th = takes[0]!.textHash;
    expect(store.active("s002", th, "mock")!.take).toBe(1);
    // Rejecting every take means the next generate makes a fresh take.
    store.setStatus("s002", 1, "rejected");
    store.setStatus("s002", 2, "rejected");
    await prod.generate(path, { segments: ["s002"] });
    expect(store.load("s002").takes.map((t) => t.take)).toEqual([1, 2, 3]);
  });

  it("text edits invalidate only the edited segment", async () => {
    const engine = new MockEngine();
    const prod = new VoiceProduction(paths, engine);
    const script = join(paths.root, "samples/voice-test-emotions.md");
    let { path } = prod.direct(script);
    await prod.generate(path);
    writeFileSync(script, readFileSync(script, "utf8").replace("one legend endures", "one legend survives"));
    ({ path } = prod.direct(script));
    await prod.generate(path);
    expect(engine.calls).toBe(8 + 1);
  });
});

describe("voice identity gate (paid engine)", () => {
  it("refuses to synthesise without a locked voice", async () => {
    const paths = sandbox();
    const engine = new FakePaidEngine();
    const prod = new VoiceProduction(paths, engine);
    const { path } = prod.direct(join(paths.root, "samples/voice-test-emotions.md"));
    await expect(prod.generate(path)).rejects.toThrow(/No LeoVerse voice is locked/);
    expect(engine.calls).toHaveLength(0);
  });

  it("limits unapproved identities to short test batches, then unlocks after approval", async () => {
    const paths = sandbox();
    setIdentity(paths, { voiceId: "voice123", voiceName: "Test", status: "auditioning", testLimits: { maxSegments: 3, maxChars: 1200 } });
    const engine = new FakePaidEngine();
    let prod = new VoiceProduction(paths, engine);
    const { path } = prod.direct(join(paths.root, "samples/voice-test-emotions.md"));
    await expect(prod.generate(path)).rejects.toThrow(/test batches are limited/);
    expect(engine.calls).toHaveLength(0);

    await prod.generate(path, { segments: ["s001", "s002", "s003"] });
    expect(engine.calls).toHaveLength(3);
    // Every request uses the locked voice + model, whatever the emotion.
    expect(new Set(engine.calls.map((c) => `${c.voiceId}/${c.modelId}`))).toEqual(new Set(["voice123/eleven_multilingual_v2"]));
    // Continuity context only within a paragraph (each sample line is its own paragraph).
    expect(engine.calls.every((c) => c.previousText === undefined)).toBe(true);

    const take = new TakeStore(paths.takes, path).load("s001").takes[0]!;
    prod.approveIdentity(take.file, "director");
    prod = new VoiceProduction(paths, engine);
    const report = await prod.generate(path);
    expect(engine.calls).toHaveLength(8);
    // With a reference, timbre similarity is measured on every take.
    expect(report.segments.every((s) => s.metrics.voiceSimilarity !== null)).toBe(true);
  });

  it("refuses to swap the voice of an approved identity", async () => {
    const paths = sandbox();
    setIdentity(paths, { voiceId: "voiceA", voiceName: "A", status: "approved" });
    const prod = new VoiceProduction(paths, new MockEngine());
    await expect(prod.setVoice("voiceB")).rejects.toThrow(/requires `identity reset --confirm`/);
  });
});

describe("audio QC detects real defects", () => {
  const dir = mkdtempSync(join(tmpdir(), "leo-qc-"));
  const prodSeg = (text: string, emotion: "serious" | "dramatic" = "serious") =>
    new VoiceProduction(sandbox(), new MockEngine()).direct(writeTmp(`[${emotion}] ${text}`)).sheet.segments[0]!;
  const writeTmp = (s: string) => {
    const p = join(mkdtempSync(join(tmpdir(), "leo-s-")), "s.md");
    writeFileSync(p, s);
    return p;
  };
  const render = async (engine: MockEngine, text: string, speed = 1) => {
    const res = await engine.synthesize({ voiceId: "x", modelId: "m", outputFormat: "mp3_44100_128", text, seed: 7, settings: { stability: 0.5, similarityBoost: 0.8, style: 0, speed, useSpeakerBoost: true } });
    const f = join(dir, `${Math.random()}.mp3`);
    writeFileSync(f, res.audio);
    return analyseFile(f);
  };
  const text = "The archive was sealed long ago, and the records were never read again by anyone.";

  it("passes a clean take", async () => {
    const qc = checkSegment(prodSeg(text), 1, await render(new MockEngine({ wpm: 148 }), text));
    expect(qc.verdict).toBe("pass");
  });

  it("fails a clipping take", async () => {
    const qc = checkSegment(prodSeg(text), 1, await render(new MockEngine({ clipping: true, wpm: 148 }), text));
    expect(qc.verdict).toBe("fail");
    expect(qc.issues.some((i) => i.check === "clipping" && i.severity === "fail")).toBe(true);
  });

  it("fails broadband (speech-like) audio clipped before MP3 encoding, passes it unclipped", () => {
    const rate = 44100, n = rate * 3;
    const base = new Float32Array(n);
    let b0 = 0, b1 = 0, seed = 12345;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < n; i++) {
      const w = rnd();
      b0 = 0.99 * b0 + w * 0.0555; b1 = 0.96 * b1 + w * 0.296;
      const env = Math.max(0, Math.sin((2 * Math.PI * 3 * i) / rate)) ** 2;
      base[i] = (b0 + b1 + w * 0.1) * env * (0.5 + 0.5 * Math.sin((2 * Math.PI * 140 * i) / rate));
    }
    let pk = 0;
    for (const x of base) pk = Math.max(pk, Math.abs(x));
    const encode = (drive: number) => {
      const raw = join(dir, `n${drive}.f32`), mp3 = join(dir, `n${drive}.mp3`);
      writeFileSync(raw, Buffer.from(base.map((x) => Math.max(-1, Math.min(1, (x / pk) * drive))).buffer));
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "f32le", "-ar", String(rate), "-ac", "1", "-i", raw, "-b:a", "128k", mp3]);
      return analyseFile(mp3);
    };
    const seg = prodSeg(text);
    expect(checkSegment(seg, 1, encode(0.7)).issues.filter((i) => i.check === "clipping")).toHaveLength(0);
    expect(checkSegment(seg, 1, encode(4)).issues.some((i) => i.check === "clipping" && i.severity === "fail")).toBe(true);
  });

  it("flags an unnatural mid-segment stall", async () => {
    const stalled = "The archive was sealed long ago, and the records <break time=\"2.5s\" /> were never read again by anyone.";
    const qc = checkSegment(prodSeg(text), 1, await render(new MockEngine({ wpm: 148 }), stalled));
    expect(qc.issues.some((i) => i.check === "pauses" && /Unnatural/.test(i.message))).toBe(true);
  });

  it("flags pace far outside the emotion's range", async () => {
    const qc = checkSegment(prodSeg(text), 1, await render(new MockEngine({ wpm: 230 }), text));
    expect(qc.issues.find((i) => i.check === "pace")?.severity).toBe("fail");
  });

  it("flags a directed pause the model skipped", async () => {
    const seg = prodSeg("The door opened [pause 1.5s] and then it closed behind us.");
    const qc = checkSegment(seg, 1, await render(new MockEngine({ wpm: 148 }), "The door opened and then it closed behind us."));
    expect(qc.issues.some((i) => i.check === "pauses" && /directed pause/.test(i.message))).toBe(true);
  });

  it("voice-consistency fingerprint separates different timbres", async () => {
    const rate = 22050;
    const tone = (f0: number, bright: number) => {
      const s = new Float32Array(rate * 2);
      for (let i = 0; i < s.length; i++) {
        const t = i / rate;
        s[i] = 0.3 * (Math.sin(2 * Math.PI * f0 * t) + bright * Math.sin(2 * Math.PI * 7 * f0 * t) + bright * Math.sin(2 * Math.PI * 13 * f0 * t));
      }
      return analyseSamples(s, rate).fingerprint;
    };
    const ref = tone(150, 0.05);
    const seg = prodSeg("Short line here for testing the voice.");
    const same = checkSegment(seg, 1, { ...analyseSamples(new Float32Array(rate), rate), fingerprint: tone(152, 0.05) }, { referenceFingerprint: ref });
    const other = checkSegment(seg, 1, { ...analyseSamples(new Float32Array(rate), rate), fingerprint: tone(260, 0.9) }, { referenceFingerprint: ref });
    expect(same.metrics.voiceSimilarity!).toBeGreaterThan(0.9);
    expect(other.metrics.voiceSimilarity!).toBeLessThan(0.8);
    expect(other.issues.some((i) => i.check === "voice-consistency" && i.severity === "fail")).toBe(true);
  });

  it("pronunciation check aligns transcript against script", () => {
    const al = alignWords("Across the LeoVerse, Kaelith waits.", "across the leo verse kayleth waits");
    expect(al.errors).toContainEqual({ expected: "kaelith", heard: "kayleth" });
    const seg = prodSeg("Across the LeoVerse, Kaelith waits for the dawn to come.");
    const qc = checkSegment(seg, 1, analyseSamples(new Float32Array(22050), 22050), { transcript: "Across the Leo-verse, Kayleth waits for the dawn to come.", watchWords: ["Kaelith"] });
    expect(qc.issues.some((i) => i.check === "pronunciation" && /Kaelith/.test(i.message))).toBe(true);
  });
});

describe("cache keys and errors", () => {
  const base: SynthesisRequest = { voiceId: "v", modelId: "m", outputFormat: "mp3_44100_128", text: "hi", seed: 1, settings: { stability: 0.5, similarityBoost: 0.8, style: 0, speed: 1, useSpeakerBoost: true } };
  it("keys depend on every audio-affecting input and the engine", () => {
    const k = cacheKey("elevenlabs", base);
    expect(cacheKey("elevenlabs", { ...base })).toBe(k);
    expect(cacheKey("mock", base)).not.toBe(k);
    expect(cacheKey("elevenlabs", { ...base, settings: { ...base.settings, style: 0.1 } })).not.toBe(k);
    expect(cacheKey("elevenlabs", { ...base, previousText: "x" })).not.toBe(k);
  });
  it("seeds are stable per text and differ per take", () => {
    expect(seedFor(1, "abc", 1)).toBe(seedFor(1, "abc", 1));
    expect(seedFor(1, "abc", 2)).not.toBe(seedFor(1, "abc", 1));
  });
  it("classifies SDK errors and only retries retryable ones", async () => {
    expect(classifyError(new ElevenLabsError({ statusCode: 401, body: { detail: { status: "invalid_api_key", message: "bad" } } })).kind).toBe("auth");
    expect(classifyError(new ElevenLabsError({ statusCode: 401, body: { detail: { status: "quota_exceeded", message: "quota" } } })).kind).toBe("quota");
    expect(classifyError(new ElevenLabsError({ statusCode: 429, body: {} })).retryable).toBe(true);
    let n = 0;
    await expect(withRetry(async () => { n++; throw new ElevenLabsError({ statusCode: 404, body: {} }); }, { baseMs: 1 })).rejects.toBeInstanceOf(TtsError);
    expect(n).toBe(1);
    n = 0;
    const v = await withRetry(async () => { if (++n < 3) throw new ElevenLabsError({ statusCode: 503, body: {} }); return "ok"; }, { baseMs: 1 });
    expect([v, n]).toEqual(["ok", 3]);
  });
  it("never leaks a key-like string in messages", () => {
    const e = classifyError(new Error("failed with sk_abcdef1234567890 header"));
    expect(e.message).not.toContain("sk_abcdef");
  });
});
