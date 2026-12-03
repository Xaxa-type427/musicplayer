export const EMOTIONS = [
  "curious",
  "mysterious",
  "cinematic",
  "serious",
  "reflective",
  "surprised",
  "dramatic",
  "melancholic",
] as const;
export type Emotion = (typeof EMOTIONS)[number];

export function isEmotion(x: string): x is Emotion {
  return (EMOTIONS as readonly string[]).includes(x);
}

/** ElevenLabs voice settings in SDK (camelCase) shape. */
export interface VoiceSettings {
  stability: number;
  similarityBoost: number;
  style: number;
  speed: number;
  useSpeakerBoost: boolean;
}

export interface EmotionProfile {
  id: Emotion;
  description: string;
  /** Deltas added to the identity's base settings, then clamped to identity guard rails. */
  settingsDelta: { stability: number; similarityBoost: number; style: number; speed: number };
  /** Natural speaking rate range for this delivery, words per minute. */
  paceWpm: [number, number];
  /** Break inserted between sentences inside one segment (ms). 0 = let the model phrase it. */
  sentenceBreakMs: number;
  /** Silence after the segment when assembling (ms). */
  segmentPauseMs: number;
  /** Micro-pause placed before explicitly emphasised words (ms). */
  emphasisBreakMs: number;
  deliveryNotes: string;
}

export type PronunciationKind =
  | "lexicon"
  | "proper-noun"
  | "number"
  | "acronym"
  | "heteronym"
  | "non-ascii"
  | "complex-word";

export interface PronunciationFlag {
  word: string;
  kind: PronunciationKind;
  /** What is actually sent to the TTS engine, if substituted. */
  rendered?: string;
  advice: string;
  severity: "info" | "review";
}

export interface DirectedPause {
  /** Index of the word (in the segment's clean text) the pause follows. */
  afterWordIndex: number;
  ms: number;
  source: "explicit" | "sentence" | "emphasis";
}

export interface Segment {
  id: string;
  index: number;
  paragraph: number;
  /** Clean narration text (what the listener should hear, as written). */
  text: string;
  /** Text actually sent to the engine: lexicon substitutions + SSML breaks. */
  ttsText: string;
  emotion: Emotion;
  emotionSource: "tag" | "inferred" | "carried" | "default";
  emotionConfidence: number;
  emphasis: string[];
  suggestedEmphasis: string[];
  pauses: DirectedPause[];
  pauseAfterMs: number;
  wordCount: number;
  sentenceCount: number;
  pace: { targetWpm: number; rangeWpm: [number, number] };
  estimatedDurationSec: number;
  pronunciation: PronunciationFlag[];
  warnings: string[];
}

export interface DirectionSheet {
  version: 1;
  title: string;
  scriptPath: string;
  scriptHash: string;
  createdAt: string;
  identityId: string;
  totalChars: number;
  estimatedDurationSec: number;
  segments: Segment[];
}

export interface VoiceIdentity {
  id: string;
  displayName: string;
  /** unassigned -> auditioning (voice chosen, test samples only) -> approved (production). */
  status: "unassigned" | "auditioning" | "approved";
  voiceId: string | null;
  voiceName: string | null;
  modelId: string;
  outputFormat: string;
  baseSettings: VoiceSettings;
  /** Hard bounds every emotion-adjusted setting is clamped into. Protects identity. */
  guardRails: {
    stability: [number, number];
    similarityBoost: [number, number];
    style: [number, number];
    speed: [number, number];
  };
  seedBase: number;
  /** Until approved, a single generate run is limited to this many segments/characters. */
  testLimits: { maxSegments: number; maxChars: number };
  reference: {
    takePath: string;
    fingerprint: number[];
    approvedBy: string;
    approvedAt: string;
  } | null;
}

export interface LexiconEntry {
  /** Respelling sent to the engine instead of the written word. */
  alias: string;
  note?: string;
  /** "approved" entries are applied silently; "proposed" ones are applied but flagged for review. */
  status: "approved" | "proposed";
}
export type Lexicon = Record<string, LexiconEntry>;
