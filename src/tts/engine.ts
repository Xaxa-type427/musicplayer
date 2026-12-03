import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import type { VoiceSettings } from "../types.js";
import { TtsError, withRetry } from "./errors.js";

export interface SynthesisRequest {
  voiceId: string;
  modelId: string;
  outputFormat: string;
  text: string;
  settings: VoiceSettings;
  seed: number;
  previousText?: string;
  nextText?: string;
}

export interface SynthesisResult {
  audio: Buffer;
  /** File extension matching outputFormat. */
  ext: string;
  requestId?: string;
  characterCost?: number;
}

export interface TranscriptWord {
  text: string;
  start?: number;
  end?: number;
}

export interface VoiceSummary {
  voiceId: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
}

export interface TtsEngine {
  /** Engine name participates in cache keys so mock audio can never be mistaken for real takes. */
  readonly name: string;
  synthesize(req: SynthesisRequest): Promise<SynthesisResult>;
  transcribe?(audio: Buffer, filename: string, keyterms: string[]): Promise<{ text: string; words: TranscriptWord[] }>;
  listVoices?(search?: string): Promise<VoiceSummary[]>;
  getVoice?(voiceId: string): Promise<VoiceSummary>;
}

export const extForFormat = (fmt: string) => (fmt.startsWith("mp3") ? "mp3" : fmt.startsWith("wav") ? "wav" : fmt.startsWith("opus") ? "opus" : fmt.startsWith("pcm") ? "pcm" : "bin");

async function streamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Real ElevenLabs engine using the official SDK. The key comes only from the environment. */
export class ElevenLabsEngine implements TtsEngine {
  readonly name = "elevenlabs";
  private client: ElevenLabsClient;

  constructor(apiKey = process.env.ELEVENLABS_API_KEY) {
    if (!apiKey) {
      throw new TtsError(
        "missing-key",
        "ELEVENLABS_API_KEY is not set. Put it in your shell, CI secret store, or a git-ignored .env file (see .env.example). Use --mock to run the pipeline offline.",
        false,
      );
    }
    // SDK-level retries are disabled; withRetry() owns retry policy so it is logged and bounded.
    this.client = new ElevenLabsClient({ apiKey, maxRetries: 0, timeoutInSeconds: 120 });
  }

  async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
    return withRetry(
      async () => {
        const { data, rawResponse } = await this.client.textToSpeech
          .convert(req.voiceId, {
            text: req.text,
            modelId: req.modelId,
            outputFormat: req.outputFormat as never,
            voiceSettings: req.settings,
            seed: req.seed,
            previousText: req.previousText,
            nextText: req.nextText,
          })
          .withRawResponse();
        const audio = await streamToBuffer(data);
        if (audio.length < 512) throw new TtsError("invalid-request", `ElevenLabs returned only ${audio.length} bytes of audio.`, true);
        const cost = rawResponse.headers.get("x-character-count");
        return {
          audio,
          ext: extForFormat(req.outputFormat),
          requestId: rawResponse.headers.get("request-id") ?? undefined,
          characterCost: cost ? Number(cost) : undefined,
        };
      },
      { onRetry: (e, n, ms) => console.warn(`  ↻ ${e.kind} (attempt ${n}); retrying in ${ms}ms`) },
    );
  }

  async transcribe(audio: Buffer, filename: string, keyterms: string[]) {
    return withRetry(async () => {
      const res = await this.client.speechToText.convert({
        modelId: "scribe_v2",
        file: { data: audio, filename },
        languageCode: "en",
        tagAudioEvents: false,
        timestampsGranularity: "word",
        ...(keyterms.length ? { keyterms: keyterms.slice(0, 50) } : {}),
      });
      const r = res as { text?: string; words?: { text: string; start?: number; end?: number; type: string }[] };
      return { text: r.text ?? "", words: (r.words ?? []).filter((w) => w.type === "word").map((w) => ({ text: w.text, start: w.start, end: w.end })) };
    });
  }

  async listVoices(search?: string): Promise<VoiceSummary[]> {
    const res = await withRetry(() => this.client.voices.search({ search, pageSize: 100, includeTotalCount: false }));
    return res.voices.map((v) => ({ voiceId: v.voiceId, name: v.name ?? "(unnamed)", category: v.category, labels: v.labels }));
  }

  async getVoice(voiceId: string): Promise<VoiceSummary> {
    const v = await withRetry(() => this.client.voices.get(voiceId));
    return { voiceId: v.voiceId, name: v.name ?? "(unnamed)", category: v.category, labels: v.labels };
  }
}

/**
 * Offline stand-in for pipeline tests and dry runs. It produces speech-shaped audio
 * (one tone burst per word, real silence for <break> tags, pace driven by `speed`)
 * so segmentation, caching, QC and assembly can be exercised with zero API cost.
 * It is NOT a voice and its output must never be reviewed as narration.
 */
export class MockEngine implements TtsEngine {
  readonly name = "mock";
  calls = 0;
  constructor(private opts: { clipping?: boolean; wpm?: number; stallMs?: number } = {}) {}

  async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
    this.calls++;
    const wpm = (this.opts.wpm ?? 150) * req.settings.speed;
    const wordSec = 60 / wpm;
    const tokens = req.text.split(/(<break time="[\d.]+s" \/>)/).flatMap((t) => {
      const b = /<break time="([\d.]+)s" \/>/.exec(t);
      if (b) return [{ silence: parseFloat(b[1]!) }];
      return (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).map(() => ({ silence: 0 }));
    });
    const rate = 22050;
    const samples: number[] = [];
    const pushSilence = (sec: number) => { for (let i = 0; i < Math.round(sec * rate); i++) samples.push(0); };
    pushSilence(0.08);
    // Deterministic per seed so cache tests are meaningful.
    let rnd = req.seed % 2147483647 || 1;
    const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
    for (const tok of tokens) {
      if (tok.silence) { pushSilence(tok.silence); continue; }
      const dur = wordSec * 0.78;
      const f0 = 140 + rand() * 40;
      const amp = this.opts.clipping ? 1.4 : 0.35;
      const n = Math.round(dur * rate);
      for (let i = 0; i < n; i++) {
        const env = Math.sin((Math.PI * i) / n);
        const t = i / rate;
        const v = env * amp * (0.6 * Math.sin(2 * Math.PI * f0 * t) + 0.25 * Math.sin(2 * Math.PI * 2 * f0 * t) + 0.15 * Math.sin(2 * Math.PI * 3.1 * f0 * t));
        samples.push(v);
      }
      pushSilence(wordSec * 0.22);
    }
    if (this.opts.stallMs) pushSilence(this.opts.stallMs / 1000);
    pushSilence(0.12);

    const dir = mkdtempSync(join(tmpdir(), "leo-mock-"));
    try {
      const raw = join(dir, "a.f32");
      // When simulating clipping, hard-limit at full scale like an overdriven converter would.
      writeFileSync(raw, Buffer.from(new Float32Array(samples.map((s) => Math.max(-1, Math.min(1, s)))).buffer));
      const out = join(dir, "a.mp3");
      execFileSync("ffmpeg", ["-v", "error", "-f", "f32le", "-ar", String(rate), "-ac", "1", "-i", raw, "-c:a", "libmp3lame", "-b:a", "128k", out]);
      return { audio: readFileSync(out), ext: "mp3", requestId: `mock-${this.calls}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async transcribe(_audio: Buffer, _filename: string, _keyterms: string[]): Promise<{ text: string; words: TranscriptWord[] }> {
    throw new TtsError("invalid-request", "MockEngine cannot transcribe; pronunciation QC needs the real engine (--stt without --mock).", false);
  }
}

