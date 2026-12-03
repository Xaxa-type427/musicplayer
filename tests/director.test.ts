import { describe, expect, it } from "vitest";
import { directScript, splitSentences } from "../src/director/director.js";
import { inferEmotion } from "../src/director/emotion.js";
import { settingsFor } from "../src/director/profiles.js";
import { analysePronunciation } from "../src/director/pronunciation.js";
import { EMOTIONS, type VoiceIdentity } from "../src/types.js";

const lexicon = { LeoVerse: { alias: "Leo-verse", status: "approved" as const } };
const direct = (s: string) => directScript(s, "t.md", { identityId: "leo", lexicon });

const identity: VoiceIdentity = {
  id: "leo", displayName: "x", status: "approved", voiceId: "v", voiceName: "v", modelId: "eleven_multilingual_v2", outputFormat: "mp3_44100_128",
  baseSettings: { stability: 0.5, similarityBoost: 0.8, style: 0.15, speed: 1, useSpeakerBoost: true },
  guardRails: { stability: [0.35, 0.75], similarityBoost: [0.7, 0.95], style: [0, 0.45], speed: [0.85, 1.1] },
  seedBase: 1, testLimits: { maxSegments: 10, maxChars: 1200 }, reference: null,
};

describe("segmentation", () => {
  it("splits sentences but respects abbreviations", () => {
    const s = splitSentences("Dr. Vale opened the door. It was dark! Was it?");
    expect(s.map((x) => x.raw)).toEqual(["Dr. Vale opened the door.", "It was dark!", "Was it?"]);
  });

  it("never crosses paragraphs and respects the char budget", () => {
    const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} keeps the story moving forward.`).join(" ");
    const sheet = direct(`First paragraph.\n\n${long}`);
    expect(sheet.segments[0]!.text).toBe("First paragraph.");
    for (const seg of sheet.segments) {
      expect(seg.text.length).toBeLessThanOrEqual(280);
      expect(seg.sentenceCount).toBeLessThanOrEqual(3);
    }
    expect(new Set(sheet.segments.slice(1).map((s) => s.paragraph)).size).toBe(1);
  });

  it("inline emotion tags split a paragraph", () => {
    const sheet = direct("[curious] What is that? [surprised] It moved!");
    expect(sheet.segments.map((s) => [s.emotion, s.emotionSource])).toEqual([["curious", "tag"], ["surprised", "tag"]]);
  });
});

describe("pauses and emphasis", () => {
  it("renders explicit pauses as SSML breaks after the right word", () => {
    const seg = direct("[serious] The door opened [pause 1.2s] and then closed.").segments[0]!;
    expect(seg.ttsText).toBe('The door opened <break time="1.2s" /> and then closed.');
    expect(seg.pauses).toContainEqual({ afterWordIndex: 2, ms: 1200, source: "explicit" });
  });

  it("keeps a pause written after terminal punctuation", () => {
    const seg = direct("[mysterious] It went dark. [pause 0.8s] Nobody spoke.").segments[0]!;
    expect(seg.ttsText).toContain('dark. <break time="0.8s" /> Nobody');
  });

  it("clamps pauses to the 3s ElevenLabs limit and warns", () => {
    const seg = direct("[serious] Wait [pause 5s] now.").segments[0]!;
    expect(seg.ttsText).toContain('<break time="3.0s" />');
    expect(seg.warnings.join()).toMatch(/clamped/);
  });

  it("long trailing pause ends the segment and becomes the segment gap", () => {
    const sheet = direct("[reflective] It was over. [pause 2s] We went home.");
    expect(sheet.segments).toHaveLength(2);
    expect(sheet.segments[0]!.pauseAfterMs).toBe(2000);
  });

  it("emphasis inserts a micro-break before the word and strips markup", () => {
    const seg = direct("[dramatic] We lose *everything* tonight.").segments[0]!;
    expect(seg.text).toBe("We lose everything tonight.");
    expect(seg.emphasis).toEqual(["everything"]);
    expect(seg.ttsText).toBe('We lose <break time="0.25s" /> everything tonight.');
  });
});

describe("emotion inference", () => {
  it("infers plausible emotions from cues", () => {
    expect(inferEmotion("Nobody knows what is hidden in the shadow.").emotion).toBe("mysterious");
    expect(inferEmotion("She was gone, and he was alone. Goodbye.").emotion).toBe("melancholic");
    expect(inferEmotion("What if we could explore it? Why not?").emotion).toBe("curious");
    expect(inferEmotion("The table is brown.").emotion).toBeNull();
  });

  it("carries the previous emotion within a paragraph when inference is weak", () => {
    const sheet = directScript("[mysterious] The fog rolled in. " + "A cart went by. ".repeat(1) + "The bell rang. The road ended. A man stood there.", "t", { identityId: "leo", lexicon, maxSentencesPerSegment: 2 });
    expect(sheet.segments.every((s) => s.emotion === "mysterious")).toBe(true);
  });
});

describe("pronunciation", () => {
  it("applies lexicon and flags risky words", () => {
    const r = analysePronunciation("In 1947 the NASA probe met Kaelith near Zürich in LeoVerse.", lexicon, [0]);
    expect(r.rendered).toContain("Leo-verse");
    const kinds = Object.fromEntries(r.flags.map((f) => [f.word, f.kind]));
    expect(kinds).toMatchObject({ LeoVerse: "lexicon", "1947": "number", NASA: "acronym", Kaelith: "proper-noun", Zürich: "non-ascii" });
  });

  it("does not flag the capitalised first word of a sentence", () => {
    const r = analysePronunciation("Lanterns glow.", {}, [0]);
    expect(r.flags).toHaveLength(0);
  });

  it("inline overrides win", () => {
    const seg = direct("[curious] Who is {Kaelith|KAY-lith}?").segments[0]!;
    expect(seg.text).toBe("Who is Kaelith?");
    expect(seg.ttsText).toBe("Who is KAY-lith?");
  });
});

describe("voice identity guard rails", () => {
  it("every emotion stays inside the identity's bounds", () => {
    for (const e of EMOTIONS) {
      const s = settingsFor({ ...identity, baseSettings: { ...identity.baseSettings, stability: 0.36, style: 0.44, speed: 1.09 } }, e);
      expect(s.stability).toBeGreaterThanOrEqual(0.35);
      expect(s.style).toBeLessThanOrEqual(0.45);
      expect(s.speed).toBeLessThanOrEqual(1.1);
      expect(s.speed).toBeGreaterThanOrEqual(0.85);
    }
  });
});
