import type { Segment } from "../types.js";
import { cosine, type AudioAnalysis } from "./analyze.js";

export type Severity = "info" | "warn" | "fail";
export type CheckName = "clipping" | "pace" | "pauses" | "silence" | "voice-consistency" | "pronunciation" | "continuity" | "loudness";

export interface QcIssue {
  check: CheckName;
  severity: Severity;
  message: string;
}

export interface SegmentQc {
  segmentId: string;
  take: number;
  verdict: "pass" | "warn" | "fail";
  metrics: {
    durationSec: number;
    peakDbfs: number;
    clipEvents: number;
    flatTopPct: number;
    speechRmsDbfs: number;
    wpm: number;
    targetWpm: [number, number];
    leadingSilenceSec: number;
    trailingSilenceSec: number;
    pausesMs: number[];
    voiceSimilarity: number | null;
    wer: number | null;
  };
  issues: QcIssue[];
  transcript?: string;
}

export const THRESHOLDS = {
  peakWarnDbfs: -1,
  overFailRatio: 1e-4,
  flatTopFailPct: 4,
  paceWarnPct: 0.1,
  paceFailPct: 0.25,
  leadingWarnSec: 0.5,
  trailingWarnSec: 1.0,
  unexpectedPauseMs: 1200,
  voiceWarnSim: 0.9,
  voiceFailSim: 0.8,
  werWarn: 0.05,
  werFail: 0.15,
  loudnessJumpWarnDb: 3,
  loudnessJumpFailDb: 6,
  paceJumpWarnRatio: 1.25,
};

const verdictOf = (issues: QcIssue[]) => (issues.some((i) => i.severity === "fail") ? "fail" : issues.some((i) => i.severity === "warn") ? "warn" : "pass");

// ---------- Pronunciation via transcript alignment ----------

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}' -]+/gu, " ")
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean);

export interface Alignment {
  wer: number;
  errors: { expected: string | null; heard: string | null }[];
}

/** Word-level Levenshtein alignment of script vs. transcript. */
export function alignWords(expectedText: string, heardText: string): Alignment {
  const a = norm(expectedText), b = norm(heardText);
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  const errors: Alignment["errors"] = [];
  let i = a.length, j = b.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i]![j] === d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      if (a[i - 1] !== b[j - 1]) errors.push({ expected: a[i - 1]!, heard: b[j - 1]! });
      i--; j--;
    } else if (i > 0 && d[i]![j] === d[i - 1]![j]! + 1) {
      errors.push({ expected: a[i - 1]!, heard: null });
      i--;
    } else {
      errors.push({ expected: null, heard: b[j - 1]! });
      j--;
    }
  }
  return { wer: a.length ? Math.round((d[a.length]![b.length]! / a.length) * 1000) / 1000 : 0, errors: errors.reverse() };
}

// ---------- Per-segment checks ----------

export function checkSegment(
  seg: Segment,
  take: number,
  a: AudioAnalysis,
  opts: { referenceFingerprint?: number[] | null; transcript?: string; watchWords?: string[] } = {},
): SegmentQc {
  const issues: QcIssue[] = [];
  const T = THRESHOLDS;

  // Clipping
  if (a.clipEvents > 0) issues.push({ check: "clipping", severity: "fail", message: `${a.clipEvents} clipping event(s), ${a.clippedSamples} samples at full scale. Regenerate this take.` });
  else if (a.overRatio > T.overFailRatio) issues.push({ check: "clipping", severity: "fail", message: `${(a.overRatio * 100).toFixed(3)}% of samples decode above full scale (clipped source). Regenerate this take.` });
  else if (a.peakDbfs > -6 && a.flatTopPct > T.flatTopFailPct) issues.push({ check: "clipping", severity: "fail", message: `Flattened peaks: ${a.flatTopPct}% of loud samples sit at the peak (clean speech ≈1%). Audio was clipped before encoding.` });
  else if (a.overRatio > 0) issues.push({ check: "clipping", severity: "warn", message: `Inter-sample overs above 0 dBFS (peak ${a.peakDbfs} dBFS); master limiter required.` });
  else if (a.peakDbfs > T.peakWarnDbfs) issues.push({ check: "clipping", severity: "warn", message: `Peak ${a.peakDbfs} dBFS leaves under 1 dB headroom; master limiter required.` });

  // Pace: words per minute over voiced span, excluding directed pauses.
  const directedSec = seg.pauses.reduce((n, p) => n + p.ms, 0) / 1000;
  const speakingSec = Math.max(0.1, a.voicedSpanSec - directedSec);
  const wpm = Math.round((seg.wordCount / speakingSec) * 60);
  const [lo, hi] = seg.pace.rangeWpm;
  const off = wpm < lo ? (lo - wpm) / lo : wpm > hi ? (wpm - hi) / hi : 0;
  if (seg.wordCount >= 4 && off > 0) {
    const dir = wpm < lo ? "slow" : "fast";
    const sev: Severity = off > T.paceFailPct ? "fail" : off > T.paceWarnPct ? "warn" : "info";
    issues.push({ check: "pace", severity: sev, message: `${wpm} wpm is ${dir} for ${seg.emotion} (${lo}–${hi}).` });
  }

  // Edge silence (assembly trims it, but large values often mean a hesitation or artefact).
  if (a.leadingSilenceSec > T.leadingWarnSec) issues.push({ check: "silence", severity: "warn", message: `Leading silence ${a.leadingSilenceSec}s.` });
  if (a.trailingSilenceSec > T.trailingWarnSec) issues.push({ check: "silence", severity: "warn", message: `Trailing silence ${a.trailingSilenceSec}s.` });
  if (a.voicedSpanSec === 0) issues.push({ check: "silence", severity: "fail", message: "No speech detected." });

  // Pauses: unexpected long gaps, and directed pauses that were not performed.
  const directedMax = Math.max(0, ...seg.pauses.map((p) => p.ms));
  const limit = Math.max(T.unexpectedPauseMs, directedMax + 600);
  for (const p of a.pauses) {
    if (p.ms > limit) issues.push({ check: "pauses", severity: "warn", message: `Unnatural ${p.ms}ms pause at ${p.startSec}s (longest directed pause is ${directedMax}ms).` });
  }
  const majorDirected = seg.pauses.filter((p) => p.ms >= 400);
  const performed = a.pauses.filter((p) => p.ms >= 250).length;
  if (majorDirected.length > 0 && performed < majorDirected.length) {
    issues.push({ check: "pauses", severity: "warn", message: `${majorDirected.length} directed pause(s) ≥400ms but only ${performed} detected; the model may have skipped a break.` });
  }
  const naturalBoundaries = seg.sentenceCount - 1 + (seg.text.match(/[,;:—–]/g)?.length ?? 0);
  const longPauses = a.pauses.filter((p) => p.ms >= 400).length;
  if (longPauses > majorDirected.length + naturalBoundaries + 1) {
    issues.push({ check: "pauses", severity: "warn", message: `${longPauses} pauses ≥400ms for ${naturalBoundaries} punctuation boundaries: delivery may sound halting.` });
  }

  // Voice consistency against the approved reference take.
  let sim: number | null = null;
  if (opts.referenceFingerprint?.length) {
    sim = cosine(a.fingerprint, opts.referenceFingerprint);
    if (sim < T.voiceFailSim) issues.push({ check: "voice-consistency", severity: "fail", message: `Timbre similarity to reference ${sim} (< ${T.voiceFailSim}). Possible voice drift.` });
    else if (sim < T.voiceWarnSim) issues.push({ check: "voice-consistency", severity: "warn", message: `Timbre similarity to reference ${sim} (< ${T.voiceWarnSim}).` });
  }

  // Pronunciation via speech-to-text round trip.
  let wer: number | null = null;
  if (opts.transcript !== undefined) {
    const al = alignWords(seg.text, opts.transcript);
    wer = al.wer;
    const numeric = al.errors.filter((e) => /\d/.test(`${e.expected ?? ""}${e.heard ?? ""}`));
    const real = al.errors.filter((e) => !numeric.includes(e));
    const realWer = seg.wordCount ? real.length / seg.wordCount : 0;
    const sev: Severity = realWer > T.werFail ? "fail" : realWer > T.werWarn ? "warn" : real.length ? "info" : "info";
    if (real.length) {
      const sample = real.slice(0, 6).map((e) => `${e.expected ?? "∅"}→${e.heard ?? "∅"}`).join(", ");
      issues.push({ check: "pronunciation", severity: sev, message: `Transcript mismatch (WER ${Math.round(realWer * 100)}%): ${sample}` });
    }
    if (numeric.length) issues.push({ check: "pronunciation", severity: "info", message: `Number formatting differs in transcript (${numeric.length}); listen to confirm the reading.` });
    const heard = new Set(norm(opts.transcript));
    for (const w of opts.watchWords ?? []) {
      const parts = norm(w);
      if (parts.length && !parts.every((p) => heard.has(p))) {
        issues.push({ check: "pronunciation", severity: "warn", message: `Watched word "${w}" not recognised in transcript; check pronunciation.` });
      }
    }
  }

  return {
    segmentId: seg.id,
    take,
    verdict: verdictOf(issues.filter((i) => i.severity !== "info")),
    metrics: {
      durationSec: a.durationSec,
      peakDbfs: a.peakDbfs,
      clipEvents: a.clipEvents,
      flatTopPct: a.flatTopPct,
      speechRmsDbfs: a.speechRmsDbfs,
      wpm,
      targetWpm: seg.pace.rangeWpm,
      leadingSilenceSec: a.leadingSilenceSec,
      trailingSilenceSec: a.trailingSilenceSec,
      pausesMs: a.pauses.map((p) => p.ms),
      voiceSimilarity: sim,
      wer,
    },
    issues,
    transcript: opts.transcript,
  };
}

// ---------- Cross-segment continuity ----------

export interface ContinuityIssue extends QcIssue {
  between: [string, string] | [string];
}

export function checkContinuity(items: { seg: Segment; qc: SegmentQc; fingerprint: number[] }[]): ContinuityIssue[] {
  const issues: ContinuityIssue[] = [];
  const T = THRESHOLDS;
  // Session centroid: flags a take whose timbre is an outlier even without a reference.
  const dims = items[0]?.fingerprint.length ?? 0;
  const centroid = Array.from({ length: dims }, (_, k) => items.reduce((s, it) => s + (it.fingerprint[k] ?? 0), 0) / Math.max(1, items.length));
  if (items.length >= 3) {
    for (const it of items) {
      const sim = cosine(it.fingerprint, centroid);
      if (sim < T.voiceWarnSim) issues.push({ check: "voice-consistency", severity: sim < T.voiceFailSim ? "fail" : "warn", between: [it.seg.id], message: `${it.seg.id} timbre is an outlier vs. the session (similarity ${sim}).` });
    }
  }
  for (let i = 1; i < items.length; i++) {
    const p = items[i - 1]!, c = items[i]!;
    const between: [string, string] = [p.seg.id, c.seg.id];
    const dl = Math.abs(p.qc.metrics.speechRmsDbfs - c.qc.metrics.speechRmsDbfs);
    if (dl > T.loudnessJumpWarnDb) issues.push({ check: "loudness", severity: dl > T.loudnessJumpFailDb ? "fail" : "warn", between, message: `Loudness jumps ${dl.toFixed(1)} dB between ${p.seg.id} and ${c.seg.id}.` });
    if (p.seg.emotion === c.seg.emotion && p.qc.metrics.wpm && c.qc.metrics.wpm) {
      const r = Math.max(p.qc.metrics.wpm, c.qc.metrics.wpm) / Math.min(p.qc.metrics.wpm, c.qc.metrics.wpm);
      if (r > T.paceJumpWarnRatio) issues.push({ check: "continuity", severity: "warn", between, message: `Pace changes ${Math.round((r - 1) * 100)}% between consecutive ${c.seg.emotion} segments ${p.seg.id}→${c.seg.id}.` });
    }
    const sim = cosine(p.fingerprint, c.fingerprint);
    if (sim < T.voiceFailSim) issues.push({ check: "voice-consistency", severity: "warn", between, message: `Timbre changes between ${p.seg.id} and ${c.seg.id} (similarity ${sim}).` });
  }
  return issues;
}
