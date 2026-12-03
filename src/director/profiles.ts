import type { Emotion, EmotionProfile, VoiceIdentity, VoiceSettings } from "../types.js";

/**
 * Emotional delivery profiles.
 *
 * Emotions never pick a different voice or model. They nudge the locked identity's
 * base settings by small deltas, and the result is clamped to the identity's guard
 * rails, so "dramatic" and "melancholic" are recognisably the same narrator.
 *
 * Lower stability = more expressive / variable. Higher style = more exaggerated.
 * speed is ElevenLabs' 0.7–1.2 multiplier.
 */
export const EMOTION_PROFILES: Record<Emotion, EmotionProfile> = {
  curious: {
    id: "curious",
    description: "Open, inviting, light lift at phrase ends; leaning in with the audience.",
    settingsDelta: { stability: -0.05, similarityBoost: 0, style: 0.05, speed: 0.02 },
    paceWpm: [145, 175],
    sentenceBreakMs: 0,
    segmentPauseMs: 450,
    emphasisBreakMs: 120,
    deliveryNotes: "Questions should rise. Keep energy forward; no breathiness.",
  },
  mysterious: {
    id: "mysterious",
    description: "Hushed, withholding, deliberate; lets silence do the work.",
    settingsDelta: { stability: 0.05, similarityBoost: 0, style: 0.1, speed: -0.08 },
    paceWpm: [115, 145],
    sentenceBreakMs: 450,
    segmentPauseMs: 800,
    emphasisBreakMs: 250,
    deliveryNotes: "Lower intensity, longer gaps. Never rush the reveal word.",
  },
  cinematic: {
    id: "cinematic",
    description: "Trailer-grade authority: measured, resonant, wide.",
    settingsDelta: { stability: 0.05, similarityBoost: 0.05, style: 0.1, speed: -0.05 },
    paceWpm: [125, 155],
    sentenceBreakMs: 300,
    segmentPauseMs: 700,
    emphasisBreakMs: 200,
    deliveryNotes: "Land each sentence. Strong, controlled endings; no up-talk.",
  },
  serious: {
    id: "serious",
    description: "Grounded and factual; calm weight without melodrama.",
    settingsDelta: { stability: 0.1, similarityBoost: 0, style: -0.05, speed: -0.03 },
    paceWpm: [135, 160],
    sentenceBreakMs: 200,
    segmentPauseMs: 600,
    emphasisBreakMs: 150,
    deliveryNotes: "Even pitch, clear consonants, falling sentence endings.",
  },
  reflective: {
    id: "reflective",
    description: "Thoughtful and warm; speaking as if remembering.",
    settingsDelta: { stability: 0.05, similarityBoost: 0, style: 0.05, speed: -0.07 },
    paceWpm: [120, 145],
    sentenceBreakMs: 400,
    segmentPauseMs: 800,
    emphasisBreakMs: 180,
    deliveryNotes: "Soft attack, unhurried. Allow a breath between ideas.",
  },
  surprised: {
    id: "surprised",
    description: "Sudden lift in energy and pitch; genuine discovery.",
    settingsDelta: { stability: -0.12, similarityBoost: 0, style: 0.15, speed: 0.06 },
    paceWpm: [150, 185],
    sentenceBreakMs: 0,
    segmentPauseMs: 400,
    emphasisBreakMs: 100,
    deliveryNotes: "Short, punchy. A beat before the surprising word helps.",
  },
  dramatic: {
    id: "dramatic",
    description: "High stakes, heightened contrast between loud and quiet beats.",
    settingsDelta: { stability: -0.1, similarityBoost: 0.05, style: 0.2, speed: -0.04 },
    paceWpm: [125, 160],
    sentenceBreakMs: 350,
    segmentPauseMs: 750,
    emphasisBreakMs: 250,
    deliveryNotes: "Build through the segment; hit the final emphasis hardest.",
  },
  melancholic: {
    id: "melancholic",
    description: "Heavy, quiet, slower; a sense of loss.",
    settingsDelta: { stability: 0.08, similarityBoost: 0, style: 0.05, speed: -0.1 },
    paceWpm: [105, 135],
    sentenceBreakMs: 500,
    segmentPauseMs: 900,
    emphasisBreakMs: 200,
    deliveryNotes: "Low energy but never mumbled. Let phrase endings fall away.",
  },
};

const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Resolve the concrete voice settings for an emotion, bounded by the identity's guard rails. */
export function settingsFor(identity: VoiceIdentity, emotion: Emotion): VoiceSettings {
  const b = identity.baseSettings;
  const d = EMOTION_PROFILES[emotion].settingsDelta;
  const g = identity.guardRails;
  return {
    stability: round(clamp(b.stability + d.stability, g.stability)),
    similarityBoost: round(clamp(b.similarityBoost + d.similarityBoost, g.similarityBoost)),
    style: round(clamp(b.style + d.style, g.style)),
    speed: round(clamp(b.speed + d.speed, g.speed)),
    useSpeakerBoost: b.useSpeakerBoost,
  };
}
