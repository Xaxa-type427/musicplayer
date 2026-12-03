import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { loadIdentity, loadLexicon, readJson, writeJson, type Paths } from "../config.js";
import { directScript, type DirectorOptions } from "../director/director.js";
import { EMOTION_PROFILES, settingsFor } from "../director/profiles.js";
import { analyseFile, type AudioAnalysis } from "../qc/analyze.js";
import { checkContinuity, checkSegment, type ContinuityIssue, type SegmentQc } from "../qc/checks.js";
import { AudioCache, cacheKey, hashText, seedFor, TakeStore, type Take } from "../tts/cache.js";
import type { SynthesisRequest, TtsEngine } from "../tts/engine.js";
import { TtsError } from "../tts/errors.js";
import type { DirectionSheet, Emotion, Segment, VoiceIdentity } from "../types.js";

export interface GenerateOptions {
  /** Restrict to these segment ids. Default: all. */
  segments?: string[];
  /** Create a NEW take (new seed) for these segment ids, or "all" / "failed" / "rejected". */
  regenerate?: string[] | "all" | "failed" | "rejected";
  /** Re-request the current take even if cached (e.g. a corrupted file). Same seed. */
  force?: boolean;
  /** Run speech-to-text pronunciation QC after generating (costs STT credits). */
  stt?: boolean;
  log?: (msg: string) => void;
}

export interface QcReport {
  sheet: string;
  title: string;
  engine: string;
  identity: { id: string; voiceId: string | null; status: string; modelId: string };
  generatedAt: string;
  verdict: "pass" | "warn" | "fail";
  segments: (SegmentQc & { emotion: Emotion; text: string; file: string })[];
  continuity: ContinuityIssue[];
  missing: string[];
}

export class VoiceProduction {
  readonly cache: AudioCache;
  identity: VoiceIdentity;

  /** Resolve a root-relative stored path. */
  abs(p: string): string {
    return isAbsolute(p) ? p : join(this.paths.root, p);
  }

  constructor(readonly paths: Paths, readonly engine: TtsEngine) {
    this.cache = new AudioCache(paths.cache);
    this.identity = loadIdentity(paths);
  }

  // ---------------- Direction ----------------

  direct(scriptPath: string, outPath?: string, opts: Partial<DirectorOptions> = {}): { sheet: DirectionSheet; path: string } {
    const script = readFileSync(scriptPath, "utf8");
    const sheet = directScript(script, relative(this.paths.root, resolve(scriptPath)), { identityId: this.identity.id, lexicon: loadLexicon(this.paths), ...opts });
    const path = outPath ?? scriptPath.replace(/\.(md|txt)$/i, "") + ".direction.json";
    writeJson(path, sheet);
    return { sheet, path };
  }

  loadSheet(path: string): DirectionSheet {
    const sheet = readJson<DirectionSheet>(path);
    if (sheet.identityId !== this.identity.id) throw new Error(`Sheet was directed for identity "${sheet.identityId}" but the locked identity is "${this.identity.id}". Re-run direct.`);
    return sheet;
  }

  // ---------------- Identity gate ----------------

  /** Enforces: a voice must be chosen; until approved only short test batches may be generated. */
  assertCanGenerate(segs: Segment[]): void {
    const id = this.identity;
    if (this.engine.name === "mock") return; // mock audio never spends credits or claims to be the voice
    if (!id.voiceId || id.status === "unassigned") {
      throw new TtsError("invalid-request", "No LeoVerse voice is locked. Run `voice audition` then `voice identity set-voice <voiceId>` first.", false);
    }
    if (id.status !== "approved") {
      const chars = segs.reduce((n, s) => n + s.ttsText.length, 0);
      const { maxSegments, maxChars } = id.testLimits;
      if (segs.length > maxSegments || chars > maxChars) {
        throw new TtsError(
          "invalid-request",
          `Voice identity is "${id.status}", not approved: test batches are limited to ${maxSegments} segments / ${maxChars} chars (requested ${segs.length} / ${chars}). Review the test takes, then run \`voice identity approve\`. Use --segments to generate a subset.`,
          false,
        );
      }
    }
  }

  private buildRequest(sheet: DirectionSheet, seg: Segment, take: number): SynthesisRequest {
    const id = this.identity;
    const prev = sheet.segments[seg.index - 1];
    const next = sheet.segments[seg.index + 1];
    return {
      voiceId: id.voiceId ?? "mock-voice",
      modelId: id.modelId,
      outputFormat: id.outputFormat,
      text: seg.ttsText,
      settings: settingsFor(id, seg.emotion),
      seed: seedFor(id.seedBase, seg.ttsText, take),
      // Continuity: neighbouring text, only within the same paragraph so scene breaks stay clean.
      previousText: prev && prev.paragraph === seg.paragraph ? prev.text : undefined,
      nextText: next && next.paragraph === seg.paragraph ? next.text : undefined,
    };
  }

  // ---------------- Generation ----------------

  async generate(sheetPath: string, opts: GenerateOptions = {}): Promise<QcReport> {
    const log = opts.log ?? (() => {});
    const sheet = this.loadSheet(sheetPath);
    const takes = new TakeStore(this.paths.takes, sheetPath);
    const selected = opts.segments?.length ? sheet.segments.filter((s) => opts.segments!.includes(s.id)) : sheet.segments;
    const unknown = (opts.segments ?? []).filter((id) => !sheet.segments.some((s) => s.id === id));
    if (unknown.length) throw new Error(`Unknown segment id(s): ${unknown.join(", ")}`);

    const wantsNewTake = (seg: Segment, active: Take | null): boolean => {
      const r = opts.regenerate;
      if (!r) return false;
      if (r === "all") return true;
      if (r === "failed") return active?.qc?.verdict === "fail";
      if (r === "rejected") return !active && takes.current(seg.id, hashText(seg.ttsText), this.engine.name).some((t) => t.status === "rejected");
      return r.includes(seg.id);
    };

    // Plan first so the gate sees exactly what would be requested.
    type Plan = { seg: Segment; take: number; req: SynthesisRequest; key: string; cached: boolean };
    const plan: Plan[] = [];
    for (const seg of selected) {
      const th = hashText(seg.ttsText);
      const existing = takes.current(seg.id, th, this.engine.name);
      const active = takes.active(seg.id, th, this.engine.name);
      const maxTake = Math.max(0, ...existing.map((t) => t.take));
      let take: number;
      if (wantsNewTake(seg, active) || (!active && existing.length > 0)) take = maxTake + 1; // all rejected -> new take
      else take = active?.take ?? 1;
      const req = this.buildRequest(sheet, seg, take);
      const key = cacheKey(this.engine.name, req);
      plan.push({ seg, take, req, key, cached: !opts.force && this.cache.get(this.engine.name, key) !== null });
    }
    const toRequest = plan.filter((p) => !p.cached);
    this.assertCanGenerate(toRequest.map((p) => p.seg));
    log(`${plan.length} segment(s): ${plan.length - toRequest.length} cached, ${toRequest.length} to synthesise (${toRequest.reduce((n, p) => n + p.req.text.length, 0)} chars) via ${this.engine.name}.`);

    for (const p of plan) {
      let meta = p.cached ? this.cache.get(this.engine.name, p.key)! : null;
      if (!meta) {
        log(`  ▶ ${p.seg.id} take ${p.take} [${p.seg.emotion}] "${p.seg.text.slice(0, 60)}${p.seg.text.length > 60 ? "…" : ""}"`);
        const res = await this.engine.synthesize(p.req);
        meta = this.cache.put(this.engine.name, p.key, p.req, res);
      } else log(`  ✓ ${p.seg.id} take ${p.take} cached`);

      const reg = takes.load(p.seg.id);
      if (!reg.takes.some((t) => t.take === p.take && t.textHash === hashText(p.seg.ttsText) && t.engine === this.engine.name)) {
        reg.takes.push({
          take: p.take,
          cacheKey: p.key,
          engine: this.engine.name,
          file: relative(this.paths.root, meta.file),
          seed: p.req.seed,
          textHash: hashText(p.seg.ttsText),
          emotion: p.seg.emotion,
          createdAt: meta.createdAt,
          requestId: meta.requestId,
          status: "pending",
        });
        takes.save(reg);
      }
    }
    return this.qc(sheetPath, { stt: opts.stt, segments: selected.map((s) => s.id), log });
  }

  // ---------------- QC ----------------

  async qc(sheetPath: string, opts: { stt?: boolean; segments?: string[]; log?: (m: string) => void } = {}): Promise<QcReport> {
    const log = opts.log ?? (() => {});
    const sheet = this.loadSheet(sheetPath);
    const takes = new TakeStore(this.paths.takes, sheetPath);
    const ref = this.identity.reference?.fingerprint ?? null;
    const items: { seg: Segment; qc: SegmentQc; fingerprint: number[]; file: string }[] = [];
    const missing: string[] = [];
    const lexWords = Object.keys(loadLexicon(this.paths));

    for (const seg of sheet.segments) {
      if (opts.segments && !opts.segments.includes(seg.id)) continue;
      const active = takes.active(seg.id, hashText(seg.ttsText), this.engine.name);
      if (!active || !existsSync(this.abs(active.file))) {
        missing.push(seg.id);
        continue;
      }
      const file = this.abs(active.file);
      const analysis = analyseFile(file);
      let transcript: string | undefined;
      if (opts.stt) {
        if (!this.engine.transcribe) throw new Error(`Engine ${this.engine.name} cannot transcribe.`);
        const watch = [...lexWords, ...seg.pronunciation.filter((f) => f.kind === "proper-noun").map((f) => f.word)].filter((w) => seg.text.includes(w));
        transcript = (await this.engine.transcribe(readFileSync(file), basename(file), watch)).text;
      }
      const watchWords = [...lexWords, ...seg.pronunciation.filter((f) => f.severity === "review" && f.kind !== "number").map((f) => f.word)].filter((w) => seg.text.includes(w));
      const qc = checkSegment(seg, active.take, analysis, { referenceFingerprint: ref, transcript, watchWords });
      // Persist the verdict on the take so --regenerate failed can find it.
      const reg = takes.load(seg.id);
      const t = reg.takes.find((x) => x.take === active.take && x.textHash === active.textHash && x.engine === active.engine);
      if (t) {
        t.qc = { verdict: qc.verdict, issues: qc.issues.filter((i) => i.severity !== "info").map((i) => `${i.check}: ${i.message}`) };
        takes.save(reg);
      }
      items.push({ seg, qc, fingerprint: analysis.fingerprint, file });
      const shown = qc.issues.filter((i) => i.severity !== "info");
      log(`  ${qc.verdict === "pass" ? "✓" : qc.verdict === "warn" ? "!" : "✗"} ${seg.id} take ${active.take}: ${qc.metrics.wpm} wpm, peak ${qc.metrics.peakDbfs} dBFS${shown.length ? " — " + shown.map((i) => i.message).join(" | ") : ""}`);
    }

    const continuity = checkContinuity(items);
    const all = [...items.map((i) => i.qc.verdict), ...continuity.map((c) => (c.severity === "fail" ? "fail" : c.severity === "warn" ? "warn" : "pass"))];
    const report: QcReport = {
      sheet: sheetPath,
      title: sheet.title,
      engine: this.engine.name,
      identity: { id: this.identity.id, voiceId: this.identity.voiceId, status: this.identity.status, modelId: this.identity.modelId },
      generatedAt: new Date().toISOString(),
      verdict: all.includes("fail") ? "fail" : all.includes("warn") ? "warn" : "pass",
      segments: items.map((i) => ({ ...i.qc, emotion: i.seg.emotion, text: i.seg.text, file: i.file })),
      continuity,
      missing,
    };
    const name = basename(sheetPath).replace(/\.direction\.json$|\.json$/, "");
    writeJson(join(this.paths.reports, `${name}.${this.engine.name}.qc.json`), report);
    return report;
  }

  // ---------------- Assembly ----------------

  /**
   * Concatenate active takes with directed segment pauses into one narration track and
   * a timeline manifest (seconds + frames) for Remotion <Sequence>/<Audio> placement.
   */
  assemble(sheetPath: string, opts: { fps?: number; normalize?: boolean; requireApproved?: boolean } = {}) {
    const fps = opts.fps ?? 30;
    const sheet = this.loadSheet(sheetPath);
    const takes = new TakeStore(this.paths.takes, sheetPath);
    const pad = 0.04; // keep a little air around trimmed speech
    const rate = 44100;
    const inputs: string[] = [];
    const filters: string[] = [];
    const labels: string[] = [];
    const timeline: { id: string; take: number; status: string; emotion: Emotion; text: string; startSec: number; endSec: number; startFrame: number; endFrame: number }[] = [];
    let cursor = 0;

    sheet.segments.forEach((seg, i) => {
      const active = takes.active(seg.id, hashText(seg.ttsText), this.engine.name);
      if (!active || !existsSync(this.abs(active.file))) throw new Error(`Segment ${seg.id} has no usable take. Generate it first.`);
      if (opts.requireApproved && active.status !== "approved") throw new Error(`Segment ${seg.id} take ${active.take} is not approved.`);
      const a: AudioAnalysis = analyseFile(this.abs(active.file));
      const start = Math.max(0, a.leadingSilenceSec - pad);
      const end = Math.min(a.durationSec, a.durationSec - a.trailingSilenceSec + pad);
      const idx = inputs.length / 2;
      inputs.push("-i", this.abs(active.file));
      filters.push(`[${idx}:a]atrim=start=${start.toFixed(3)}:end=${end.toFixed(3)},asetpts=PTS-STARTPTS,aresample=${rate},aformat=sample_fmts=fltp:channel_layouts=mono[v${i}]`);
      labels.push(`[v${i}]`);
      const dur = end - start;
      timeline.push({ id: seg.id, take: active.take, status: active.status, emotion: seg.emotion, text: seg.text, startSec: +cursor.toFixed(3), endSec: +(cursor + dur).toFixed(3), startFrame: Math.round(cursor * fps), endFrame: Math.round((cursor + dur) * fps) });
      cursor += dur;
      if (i < sheet.segments.length - 1) {
        const gap = seg.pauseAfterMs / 1000;
        filters.push(`anullsrc=r=${rate}:cl=mono,atrim=duration=${gap.toFixed(3)},aformat=sample_fmts=fltp:channel_layouts=mono[g${i}]`);
        labels.push(`[g${i}]`);
        cursor += gap;
      }
    });

    const name = basename(sheetPath).replace(/\.direction\.json$|\.json$/, "");
    const out = join(this.paths.assembled, `${name}.${this.engine.name}.wav`);
    const post = opts.normalize ? ",loudnorm=I=-16:TP=-1.5:LRA=11" : "";
    filters.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1${post},aresample=${rate}[out]`);
    execFileSync("mkdir", ["-p", this.paths.assembled]);
    execFileSync("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex", filters.join(";"), "-map", "[out]", "-ac", "1", "-ar", String(rate), "-c:a", "pcm_s16le", out]);
    const manifest = { title: sheet.title, audio: relative(this.paths.root, out), engine: this.engine.name, fps, totalSec: +cursor.toFixed(3), totalFrames: Math.round(cursor * fps), segments: timeline };
    const manifestPath = out.replace(/\.wav$/, ".timeline.json");
    writeJson(manifestPath, manifest);
    return { audio: out, manifestPath, manifest };
  }

  // ---------------- Auditions & identity ----------------

  /** Same short lines across contrasting emotions for each candidate voice, for side-by-side review. */
  async audition(voiceIds: string[], lines: { emotion: Emotion; text: string }[], log: (m: string) => void = () => {}) {
    const total = voiceIds.length * lines.reduce((n, l) => n + l.text.length, 0);
    if (this.engine.name !== "mock" && total > 3000) throw new TtsError("invalid-request", `Audition would use ${total} characters; limit is 3000. Use fewer voices or shorter lines.`, false);
    const results: { voiceId: string; emotion: Emotion; file: string }[] = [];
    for (const voiceId of voiceIds) {
      const candidate: VoiceIdentity = { ...this.identity, voiceId };
      for (const l of lines) {
        const req: SynthesisRequest = { voiceId, modelId: candidate.modelId, outputFormat: candidate.outputFormat, text: l.text, settings: settingsFor(candidate, l.emotion), seed: candidate.seedBase };
        const key = cacheKey(this.engine.name, req);
        let meta = this.cache.get(this.engine.name, key);
        if (!meta) {
          log(`  ▶ ${voiceId} [${l.emotion}]`);
          meta = this.cache.put(this.engine.name, key, req, await this.engine.synthesize(req));
        }
        results.push({ voiceId, emotion: l.emotion, file: relative(this.paths.root, meta.file) });
      }
    }
    writeJson(join(this.paths.auditions, `audition-${Date.now()}.json`), { modelId: this.identity.modelId, lines, results });
    return results;
  }

  async setVoice(voiceId: string): Promise<VoiceIdentity> {
    const v = this.engine.getVoice ? await this.engine.getVoice(voiceId) : { voiceId, name: voiceId };
    if (this.identity.status === "approved" && this.identity.voiceId !== voiceId) {
      throw new Error(`Identity is approved with voice ${this.identity.voiceName} (${this.identity.voiceId}). Changing the LeoVerse voice requires \`identity reset --confirm\` first.`);
    }
    this.identity = { ...this.identity, voiceId: v.voiceId, voiceName: v.name, status: "auditioning", reference: null };
    writeJson(this.paths.identity, this.identity);
    return this.identity;
  }

  approveIdentity(referenceFile: string, approvedBy: string): VoiceIdentity {
    if (!this.identity.voiceId) throw new Error("No voice set.");
    if (!existsSync(referenceFile)) referenceFile = this.abs(referenceFile);
    if (!existsSync(referenceFile)) throw new Error(`Reference take not found: ${referenceFile}`);
    const a = analyseFile(referenceFile);
    if (a.clipEvents > 0) throw new Error("Reference take clips; pick a clean take as the identity reference.");
    this.identity = {
      ...this.identity,
      status: "approved",
      reference: { takePath: relative(this.paths.root, resolve(referenceFile)), fingerprint: a.fingerprint, approvedBy, approvedAt: new Date().toISOString() },
    };
    writeJson(this.paths.identity, this.identity);
    return this.identity;
  }

  resetIdentity(): VoiceIdentity {
    this.identity = { ...this.identity, status: "unassigned", voiceId: null, voiceName: null, reference: null };
    writeJson(this.paths.identity, this.identity);
    return this.identity;
  }
}

export { EMOTION_PROFILES };
