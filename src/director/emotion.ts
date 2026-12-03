import { EMOTIONS, type Emotion } from "../types.js";

/**
 * Heuristic emotion inference for untagged narration.
 *
 * This is a first-pass suggestion for a human director, not ground truth: every
 * inferred emotion lands in the direction sheet with its confidence, and the
 * writer can pin any paragraph with an explicit [emotion] tag.
 */
const CUES: Record<Emotion, string[]> = {
  curious: ["what if", "wonder", "why", "how", "imagine", "perhaps", "maybe", "discover", "question", "explore", "could it", "ever"],
  mysterious: ["shadow", "secret", "hidden", "unknown", "strange", "whisper", "dark", "nobody knows", "no one knows", "vanished", "silence", "fog", "beneath", "forgotten", "riddle"],
  cinematic: ["across", "world", "universe", "legend", "rise", "journey", "horizon", "vast", "galaxy", "empire", "begins", "epic", "ages", "kingdom"],
  serious: ["must", "fact", "important", "warning", "responsibility", "consequence", "danger", "truth", "evidence", "law", "cost", "risk"],
  reflective: ["remember", "once", "looking back", "used to", "years", "memory", "learned", "think about", "perhaps", "time", "quietly", "still"],
  surprised: ["suddenly", "unexpected", "wait", "incredible", "unbelievable", "out of nowhere", "no one expected", "astonishing", "turns out", "actually"],
  dramatic: ["everything", "never", "forever", "battle", "fight", "destroy", "final", "last chance", "fate", "betray", "collapse", "only one", "war", "now or never"],
  melancholic: ["lost", "gone", "alone", "goodbye", "tears", "grief", "empty", "faded", "mourn", "never again", "sorrow", "broken", "missing", "farewell"],
};

export interface EmotionGuess {
  emotion: Emotion | null;
  confidence: number;
  scores: Record<Emotion, number>;
}

export function inferEmotion(text: string): EmotionGuess {
  const t = ` ${text.toLowerCase().replace(/[“”"]/g, "")} `;
  const scores = Object.fromEntries(EMOTIONS.map((e) => [e, 0])) as Record<Emotion, number>;

  for (const e of EMOTIONS) {
    for (const cue of CUES[e]) {
      const re = new RegExp(`\\b${cue.replace(/ /g, "\\s+")}\\b`, "g");
      const hits = t.match(re)?.length ?? 0;
      // Multi-word cues are more specific than single words.
      scores[e] += hits * (cue.includes(" ") ? 1.5 : 1);
    }
  }

  const questions = (text.match(/\?/g) ?? []).length;
  const bangs = (text.match(/!/g) ?? []).length;
  const ellipses = (text.match(/\.\.\.|…/g) ?? []).length;
  scores.curious += questions * 1.2;
  scores.surprised += bangs * 1.0;
  scores.dramatic += bangs * 0.5;
  scores.mysterious += ellipses * 0.8;
  scores.reflective += ellipses * 0.4;

  const ranked = [...EMOTIONS].sort((a, b) => scores[b] - scores[a]);
  const top = ranked[0]!;
  const total = EMOTIONS.reduce((s, e) => s + scores[e], 0);
  if (scores[top] < 1) return { emotion: null, confidence: 0, scores };
  return { emotion: top, confidence: Math.round((scores[top] / total) * 100) / 100, scores };
}
