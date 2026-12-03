import { execFileSync } from "node:child_process";

export interface Pause {
  startSec: number;
  endSec: number;
  ms: number;
}

export interface AudioAnalysis {
  sampleRate: number;
  durationSec: number;
  peakDbfs: number;
  clippedSamples: number;
  /** Runs of >= 3 consecutive samples at/over full scale. Single overs after MP3 decode are tolerated. */
  clipEvents: number;
  /** Share of samples decoding above 1.0: heavy clipping of broadband audio re-emerges as overs after lossy coding. */
  overRatio: number;
  /**
   * % of loud samples (>= 30% of peak) that sit within 5% of the peak. Clean speech is spiky (~1% or less);
   * clipping that happened before MP3 encoding flattens tops into a pile-up near the peak without full-scale samples.
   */
  flatTopPct: number;
  speechRmsDbfs: number;
  silenceThresholdDbfs: number;
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  /** Internal silences >= minPauseMs between first and last speech frame. */
  pauses: Pause[];
  /** Duration between first and last speech frame. */
  voicedSpanSec: number;
  /** Normalised long-term average spectrum (log bands). Used as a voice-consistency proxy. */
  fingerprint: number[];
}

/** Decode any audio file to mono float32 PCM at its native sample rate. */
export function decodeAudio(file: string): { samples: Float32Array; sampleRate: number } {
  const probe = execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", file]).toString().trim();
  const sampleRate = parseInt(probe, 10);
  if (!sampleRate) throw new Error(`ffprobe could not read a sample rate from ${file}`);
  const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 30 });
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 4));
  return { samples: Float32Array.from(samples), sampleRate };
}

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -120);

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const BANDS = 24;
const FMIN = 80;
const FMAX = 8000;

function spectralFingerprint(samples: Float32Array, rate: number, voicedFrames: number[], frameLen: number): number[] {
  const N = 2048;
  const acc = new Float64Array(BANDS);
  let count = 0;
  const edges = Array.from({ length: BANDS + 1 }, (_, i) => FMIN * (FMAX / FMIN) ** (i / BANDS));
  const fmax = Math.min(FMAX, rate / 2);
  // Subsample frames to keep this cheap on long takes.
  const step = Math.max(1, Math.floor(voicedFrames.length / 300));
  for (let fi = 0; fi < voicedFrames.length; fi += step) {
    const start = voicedFrames[fi]! * frameLen;
    if (start + N > samples.length) continue;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = samples[start + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
    fft(re, im);
    const bandE = new Float64Array(BANDS);
    for (let k = 1; k < N / 2; k++) {
      const f = (k * rate) / N;
      if (f < FMIN || f >= fmax) continue;
      let b = 0;
      while (b < BANDS - 1 && f >= edges[b + 1]!) b++;
      bandE[b]! += re[k]! * re[k]! + im[k]! * im[k]!;
    }
    for (let b = 0; b < BANDS; b++) acc[b]! += Math.log10(bandE[b]! + 1e-12);
    count++;
  }
  if (!count) return new Array(BANDS).fill(0);
  const mean = Array.from(acc, (v) => v / count);
  const mu = mean.reduce((a, b) => a + b, 0) / BANDS;
  const centred = mean.map((v) => v - mu);
  const norm = Math.hypot(...centred) || 1;
  return centred.map((v) => Math.round((v / norm) * 1e4) / 1e4);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! ** 2;
    nb += b[i]! ** 2;
  }
  return na && nb ? Math.round((dot / Math.sqrt(na * nb)) * 1000) / 1000 : 0;
}

export function analyseSamples(samples: Float32Array, sampleRate: number, opts: { minPauseMs?: number } = {}): AudioAnalysis {
  const minPauseMs = opts.minPauseMs ?? 150;
  const frameLen = Math.round(sampleRate * 0.02);
  const frames = Math.floor(samples.length / frameLen);

  let peak = 0, clipped = 0, clipEvents = 0, run = 0, overs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]!);
    if (a > peak) peak = a;
    if (a > 1.0) overs++;
    if (a >= 0.999) {
      clipped++;
      if (++run === 3) clipEvents++;
    } else run = 0;
  }

  let nearPeak = 0, loud = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]!);
    if (a >= 0.95 * peak) nearPeak++;
    if (a >= 0.3 * peak) loud++;
  }

  const frameDb = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * frameLen; i < (f + 1) * frameLen; i++) s += samples[i]! ** 2;
    frameDb[f] = db(Math.sqrt(s / frameLen));
  }
  const sorted = Array.from(frameDb).sort((a, b) => a - b);
  const p90 = sorted[Math.floor(sorted.length * 0.9)] ?? -120;
  const threshold = Math.min(-35, Math.max(-60, p90 - 30));
  const voiced = Array.from(frameDb, (d) => d > threshold);
  const first = voiced.indexOf(true);
  const last = voiced.lastIndexOf(true);
  const frameSec = frameLen / sampleRate;

  const pauses: Pause[] = [];
  const voicedFrames: number[] = [];
  let speechEnergy = 0;
  if (first >= 0) {
    let silentStart = -1;
    for (let f = first; f <= last; f++) {
      if (voiced[f]) {
        voicedFrames.push(f);
        speechEnergy += 10 ** (frameDb[f]! / 10);
        if (silentStart >= 0) {
          const ms = (f - silentStart) * frameSec * 1000;
          if (ms >= minPauseMs) pauses.push({ startSec: +(silentStart * frameSec).toFixed(2), endSec: +(f * frameSec).toFixed(2), ms: Math.round(ms) });
          silentStart = -1;
        }
      } else if (silentStart < 0) silentStart = f;
    }
  }
  const durationSec = samples.length / sampleRate;
  return {
    sampleRate,
    durationSec: +durationSec.toFixed(3),
    peakDbfs: +db(peak).toFixed(2),
    clippedSamples: clipped,
    clipEvents,
    overRatio: samples.length ? overs / samples.length : 0,
    flatTopPct: loud ? +((100 * nearPeak) / loud).toFixed(3) : 0,
    speechRmsDbfs: voicedFrames.length ? +(10 * Math.log10(speechEnergy / voicedFrames.length)).toFixed(2) : -120,
    silenceThresholdDbfs: +threshold.toFixed(1),
    leadingSilenceSec: first >= 0 ? +(first * frameSec).toFixed(3) : durationSec,
    trailingSilenceSec: last >= 0 ? +(durationSec - (last + 1) * frameSec).toFixed(3) : 0,
    pauses,
    voicedSpanSec: first >= 0 ? +((last - first + 1) * frameSec).toFixed(3) : 0,
    fingerprint: spectralFingerprint(samples, sampleRate, voicedFrames, frameLen),
  };
}

export function analyseFile(file: string): AudioAnalysis {
  const { samples, sampleRate } = decodeAudio(file);
  return analyseSamples(samples, sampleRate);
}
