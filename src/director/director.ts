/**
 * Voice Director: turns a narration script into a reviewable direction sheet.
 *
 * Script markup (all optional; plain prose works):
 *
 *   # Episode title                  first H1 becomes the sheet title
 *   <!-- note -->                    comments are ignored
 *   [mysterious] Paragraph text…     emotion tag at paragraph start pins the paragraph
 *   …sentence. [dramatic] Next…      emotion tag at a sentence start switches mid-paragraph
 *   *word*                           explicit emphasis
 *   [pause] / [pause 1.5s] / [pause 800ms]   explicit pause (max 3s per ElevenLabs break)
 *   {Kaelith|KAY-lith}               inline pronunciation override (written|spoken)
 *
 * Blank lines separate paragraphs. Segments never cross paragraph boundaries.
 */
import { createHash } from "node:crypto";
import { EMOTIONS, isEmotion, type DirectedPause, type DirectionSheet, type Emotion, type Lexicon, type PronunciationFlag, type Segment } from "../types.js";
import { inferEmotion } from "./emotion.js";
import { EMOTION_PROFILES } from "./profiles.js";
import { analysePronunciation } from "./pronunciation.js";

export interface DirectorOptions {
  identityId: string;
  lexicon: Lexicon;
  /** Soft max characters of clean text per segment. ElevenLabs quality is best on short requests. */
  maxSegmentChars?: number;
  maxSentencesPerSegment?: number;
  /** Inferred emotions below this confidence fall back to the previous segment's emotion. */
  minInferenceConfidence?: number;
  defaultEmotion?: Emotion;
}

const MAX_BREAK_MS = 3000; // ElevenLabs <break> limit
const MAX_BREAKS_PER_SEGMENT = 4; // more than this tends to destabilise v2 models
const ABBREVIATIONS = /\b(Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|e\.g|i\.e|No|Prof|Mt|approx)\.$/i;
const SUGGEST_EMPHASIS = ["never", "only", "every", "nothing", "everything", "first", "last", "always", "no one", "everyone", "forever"];
const EMOTION_TAG = new RegExp(`^\\s*\\[(${EMOTIONS.join("|")})\\]\\s*`, "i");

interface Sentence {
  raw: string;
  tag: Emotion | null;
}

interface ParsedSentence {
  clean: string;
  words: string[];
  emphasis: string[];
  /** Pauses relative to this sentence's words. */
  pauses: { afterWordIndex: number; ms: number }[];
  /** Explicit pause at the very end of the sentence, if any. */
  trailingPauseMs: number;
  inline: Record<string, string>;
  warnings: string[];
}

function parsePauseMs(spec: string | undefined): number {
  if (!spec) return 600;
  const m = /^([\d.]+)\s*(ms|s)?$/.exec(spec.trim());
  if (!m) return 600;
  const v = parseFloat(m[1]!);
  return Math.round(m[2] === "ms" ? v : v * 1000);
}

const wordsOf = (s: string) => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];

/** Split a paragraph into sentences, honouring inline emotion tags and common abbreviations. */
export function splitSentences(paragraph: string): Sentence[] {
  const pieces = paragraph.split(/(?<=[.!?…]["”’)]*)\s+(?=\S)/u);
  const merged: string[] = [];
  for (const p of pieces) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && ABBREVIATIONS.test(prev)) merged[merged.length - 1] = `${prev} ${p}`;
    else merged.push(p);
  }
  // An emotion tag can also appear mid-sentence-run without terminal punctuation before it.
  // A pause written right after terminal punctuation ("dark. [pause] And…") belongs to
  // the end of the previous sentence, not the start of the next.
  for (let i = 1; i < merged.length; i++) {
    const lead = /^(\s*\[pause[^\]]*\]\s*)+/i.exec(merged[i]!);
    if (lead) {
      merged[i - 1] = `${merged[i - 1]} ${lead[0].trim()}`;
      merged[i] = merged[i]!.slice(lead[0].length);
    }
  }
  const out: Sentence[] = [];
  for (const m of merged) {
    for (const part of m.split(/(?=\[(?:curious|mysterious|cinematic|serious|reflective|surprised|dramatic|melancholic)\])/i)) {
      if (!part.trim()) continue;
      const t = EMOTION_TAG.exec(part);
      out.push({ raw: t ? part.slice(t[0].length).trim() : part.trim(), tag: t ? (t[1]!.toLowerCase() as Emotion) : null });
    }
  }
  return out.filter((s) => s.raw.length > 0);
}

function parseSentenceMarkup(raw: string): ParsedSentence {
  const warnings: string[] = [];
  const emphasis: string[] = [];
  const pauses: { afterWordIndex: number; ms: number }[] = [];
  const inline: Record<string, string> = {};
  let clean = "";
  let trailingPauseMs = 0;
  const tokenRe = /\[pause(?:\s+([^\]]+))?\]|\*([^*]+)\*|\{([^|}]+)\|([^}]+)\}|\[([a-z]+)\]/gi;
  let last = 0;
  for (const m of raw.matchAll(tokenRe)) {
    clean += raw.slice(last, m.index);
    last = m.index! + m[0].length;
    if (m[0].toLowerCase().startsWith("[pause")) {
      let ms = parsePauseMs(m[1]);
      if (ms > MAX_BREAK_MS) {
        warnings.push(`Pause of ${ms}ms clamped to ${MAX_BREAK_MS}ms (ElevenLabs break limit); use a segment pause for longer silence.`);
        ms = MAX_BREAK_MS;
      }
      const idx = wordsOf(clean).length - 1;
      if (raw.slice(last).trim() === "") trailingPauseMs = ms;
      else pauses.push({ afterWordIndex: idx, ms });
    } else if (m[2]) {
      emphasis.push(m[2].trim());
      clean += m[2];
    } else if (m[3]) {
      inline[m[3].trim()] = m[4]!.trim();
      clean += m[3];
    } else {
      warnings.push(`Unknown tag "${m[0]}" left out of the narration.`);
    }
  }
  clean += raw.slice(last);
  clean = clean.replace(/\s+/g, " ").replace(/\s+([,.!?;:…])/g, "$1").trim();
  return { clean, words: wordsOf(clean), emphasis, pauses, trailingPauseMs, inline, warnings };
}

const breakTag = (ms: number) => `<break time="${(ms / 1000).toFixed(2).replace(/0$/, "")}s" />`;

/**
 * Build the engine text: inline + lexicon respellings, emphasis micro-pauses,
 * explicit pauses and emotion-specific sentence breaks.
 */
function renderTts(sentences: ParsedSentence[], emotion: Emotion, lexicon: Lexicon, flags: PronunciationFlag[]): { tts: string; pauses: DirectedPause[]; warnings: string[] } {
  const warnings: string[] = [];
  const profile = EMOTION_PROFILES[emotion];
  const pauses: DirectedPause[] = [];
  const parts: string[] = [];
  let wordOffset = 0;

  sentences.forEach((s, si) => {
    const inlineLex: Lexicon = Object.fromEntries(Object.entries(s.inline).map(([w, alias]) => [w, { alias, status: "approved" as const }]));
    const pr = analysePronunciation(s.clean, { ...lexicon, ...inlineLex }, [0]);
    flags.push(...pr.flags.filter((f) => !flags.some((g) => g.kind === f.kind && g.word.toLowerCase() === f.word.toLowerCase())));
    let text = pr.rendered;

    // Emphasis: a short break before the word is the most reliable cue for v2 models.
    if (profile.emphasisBreakMs > 0) {
      for (const w of s.emphasis) {
        const re = new RegExp(`(?<![\\w-])(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w-])`);
        if (re.test(text)) text = text.replace(re, `${breakTag(profile.emphasisBreakMs)} $1`);
        const idx = s.words.findIndex((x) => x.toLowerCase() === w.split(/\s+/)[0]!.toLowerCase());
        if (idx > 0) pauses.push({ afterWordIndex: wordOffset + idx - 1, ms: profile.emphasisBreakMs, source: "emphasis" });
      }
    }
    // Explicit mid-sentence pauses: insert after the Nth word of the rendered text.
    for (const p of [...s.pauses].sort((a, b) => b.afterWordIndex - a.afterWordIndex)) {
      if (p.afterWordIndex < 0) continue;
      const target = s.words[p.afterWordIndex]!;
      const occurrence = s.words.slice(0, p.afterWordIndex + 1).filter((w) => w === target).length;
      let seen = 0;
      text = text.replace(new RegExp(`(?<![\\w-])${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])[,.;:!?…]*`, "g"), (match) => (++seen === occurrence ? `${match} ${breakTag(p.ms)}` : match));
      if (seen < occurrence) warnings.push(`Pause after "${target}" could not be placed (word was respelled by the lexicon); move the [pause] tag.`);
      pauses.push({ afterWordIndex: wordOffset + p.afterWordIndex, ms: p.ms, source: "explicit" });
    }
    parts.push(text);

    const isLast = si === sentences.length - 1;
    if (!isLast) {
      const ms = Math.max(s.trailingPauseMs, profile.sentenceBreakMs);
      if (ms > 0) {
        parts.push(breakTag(ms));
        pauses.push({ afterWordIndex: wordOffset + s.words.length - 1, ms, source: s.trailingPauseMs ? "explicit" : "sentence" });
      }
    }
    wordOffset += s.words.length;
  });
  return { tts: parts.join(" ").replace(/\s+/g, " ").trim(), pauses, warnings };
}

export function directScript(script: string, scriptPath: string, opts: DirectorOptions): DirectionSheet {
  const maxChars = opts.maxSegmentChars ?? 280;
  const maxSentences = opts.maxSentencesPerSegment ?? 3;
  const minConf = opts.minInferenceConfidence ?? 0.35;
  const fallback = opts.defaultEmotion ?? "cinematic";

  const body = script.replace(/<!--[\s\S]*?-->/g, "");
  const title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? scriptPath;
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").filter((l) => !/^\s*#/.test(l)).join(" ").trim())
    .filter(Boolean);

  // 1. Group sentences into segment drafts.
  type Draft = { paragraph: number; tag: Emotion | null; sentences: ParsedSentence[] };
  const drafts: Draft[] = [];
  paragraphs.forEach((para, pi) => {
    let current: Draft | null = null;
    let paraTag: Emotion | null = null;
    for (const s of splitSentences(para)) {
      const parsed = parseSentenceMarkup(s.raw);
      if (!parsed.clean) continue;
      if (s.tag) paraTag = s.tag;
      const len = current ? current.sentences.reduce((n, x) => n + x.clean.length + 1, 0) : 0;
      const prevTrailing = current?.sentences[current.sentences.length - 1]?.trailingPauseMs ?? 0;
      const mustBreak = !current || s.tag !== null || current.sentences.length >= maxSentences || len + parsed.clean.length > maxChars || prevTrailing >= 1000;
      if (mustBreak) {
        current = { paragraph: pi, tag: paraTag, sentences: [] };
        drafts.push(current);
      }
      current!.sentences.push(parsed);
    }
  });

  // 2. Direct each segment.
  const segments: Segment[] = [];
  let previous: Emotion | null = null;
  drafts.forEach((d, i) => {
    const text = d.sentences.map((s) => s.clean).join(" ");
    let emotion: Emotion;
    let source: Segment["emotionSource"];
    let confidence = 1;
    if (d.tag) {
      emotion = d.tag;
      source = "tag";
    } else {
      const g = inferEmotion(text);
      if (g.emotion && g.confidence >= minConf) {
        emotion = g.emotion;
        source = "inferred";
        confidence = g.confidence;
      } else if (previous && drafts[i - 1]?.paragraph === d.paragraph) {
        emotion = previous;
        source = "carried";
        confidence = g.confidence;
      } else if (g.emotion) {
        emotion = g.emotion;
        source = "inferred";
        confidence = g.confidence;
      } else {
        emotion = previous ?? fallback;
        source = previous ? "carried" : "default";
        confidence = 0;
      }
    }
    previous = emotion;
    const profile = EMOTION_PROFILES[emotion];

    const flags: PronunciationFlag[] = [];
    const rendered = renderTts(d.sentences, emotion, opts.lexicon, flags);
    const { tts, pauses } = rendered;
    const warnings = [...d.sentences.flatMap((s) => s.warnings), ...rendered.warnings];
    const breakCount = (tts.match(/<break /g) ?? []).length;
    if (breakCount > MAX_BREAKS_PER_SEGMENT) warnings.push(`${breakCount} break tags in one request; ElevenLabs may speed up or add artefacts. Consider splitting the segment.`);
    if (text.length > maxChars * 1.5) warnings.push(`Single sentence of ${text.length} chars exceeds the segment budget; consider rewriting.`);
    if (source === "inferred" && confidence < 0.5) warnings.push(`Low-confidence emotion inference (${confidence}); pin it with a [tag] if it matters.`);

    const trailing = d.sentences[d.sentences.length - 1]!.trailingPauseMs;
    const emphasis = d.sentences.flatMap((s) => s.emphasis);
    const lowerText = ` ${text.toLowerCase()} `;
    const suggested = SUGGEST_EMPHASIS.filter((w) => new RegExp(`\\b${w}\\b`).test(lowerText) && !emphasis.some((e) => e.toLowerCase() === w));
    const wordCount = d.sentences.reduce((n, s) => n + s.words.length, 0);
    const targetWpm = Math.round((profile.paceWpm[0] + profile.paceWpm[1]) / 2);
    const breakMs = pauses.reduce((n, p) => n + p.ms, 0);

    segments.push({
      id: `s${String(i + 1).padStart(3, "0")}`,
      index: i,
      paragraph: d.paragraph,
      text,
      ttsText: tts,
      emotion,
      emotionSource: source,
      emotionConfidence: confidence,
      emphasis,
      suggestedEmphasis: suggested,
      pauses,
      pauseAfterMs: Math.max(trailing, profile.segmentPauseMs),
      wordCount,
      sentenceCount: d.sentences.length,
      pace: { targetWpm, rangeWpm: profile.paceWpm },
      estimatedDurationSec: Math.round(((wordCount / targetWpm) * 60 + breakMs / 1000) * 10) / 10,
      pronunciation: flags,
      warnings,
    });
  });

  return {
    version: 1,
    title,
    scriptPath,
    scriptHash: createHash("sha256").update(script).digest("hex").slice(0, 16),
    createdAt: new Date().toISOString(),
    identityId: opts.identityId,
    totalChars: segments.reduce((n, s) => n + s.text.length, 0),
    estimatedDurationSec: Math.round(segments.reduce((n, s) => n + s.estimatedDurationSec + s.pauseAfterMs / 1000, 0) * 10) / 10,
    segments,
  };
}
