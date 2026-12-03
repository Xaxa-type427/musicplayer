import type { Lexicon, PronunciationFlag } from "../types.js";

/** Words spelled the same but pronounced differently by meaning. The model guesses from context. */
const HETERONYMS = new Set([
  "read", "lead", "live", "wind", "tear", "bow", "close", "record", "present", "object",
  "minute", "wound", "desert", "row", "bass", "content", "produce", "refuse", "invalid",
  "project", "conduct", "subject", "polish", "dove", "sow", "moped", "entrance", "permit",
]);

/** Common capitalised words that are not proper nouns needing review. */
const COMMON_CAPS = new Set([
  "I", "I'm", "I've", "I'd", "I'll", "OK", "TV", "AM", "PM",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December", "God", "Earth",
]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface PronunciationResult {
  /** Text with lexicon aliases substituted (no SSML yet). */
  rendered: string;
  flags: PronunciationFlag[];
}

/**
 * Apply the lexicon and flag words that are likely to be mispronounced.
 * `sentenceStarts` holds character offsets where sentences begin, so a
 * capitalised first word is not mistaken for a proper noun.
 */
export function analysePronunciation(text: string, lexicon: Lexicon, sentenceStarts: number[] = [0]): PronunciationResult {
  const flags: PronunciationFlag[] = [];
  const seen = new Set<string>();
  const add = (f: PronunciationFlag) => {
    const key = `${f.kind}:${f.word.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      flags.push(f);
    }
  };

  // 1. Lexicon: longest terms first so "LeoVerse Prime" wins over "LeoVerse".
  let rendered = text;
  const terms = Object.keys(lexicon).sort((a, b) => b.length - a.length);
  const lexiconHits = new Set<string>();
  for (const term of terms) {
    const entry = lexicon[term]!;
    const re = new RegExp(`(?<![\\w-])${escapeRe(term)}(?![\\w-])`, "g");
    if (re.test(rendered)) {
      rendered = rendered.replace(re, entry.alias);
      lexiconHits.add(term.toLowerCase());
      add({
        word: term,
        kind: "lexicon",
        rendered: entry.alias,
        advice: entry.status === "approved" ? "Approved lexicon respelling applied." : `Proposed respelling applied: confirm "${entry.alias}" in the test take.${entry.note ? ` (${entry.note})` : ""}`,
        severity: entry.status === "approved" ? "info" : "review",
      });
    }
  }

  // 2. Scan the original text for risky tokens not already covered by the lexicon.
  const wordRe = /[\p{L}\p{N}][\p{L}\p{N}'’.,-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu;
  for (const m of text.matchAll(wordRe)) {
    const raw = m[0];
    const word = raw.replace(/[.,]+$/, "");
    const lower = word.toLowerCase();
    if (lexiconHits.has(lower)) continue;
    if ([...lexiconHits].some((t) => t.split(/\s+/).includes(lower))) continue;
    const atSentenceStart = sentenceStarts.includes(m.index!);

    if (/\d/.test(word)) {
      add({
        word,
        kind: "number",
        advice: /^(1[0-9]|20)\d\d$/.test(word)
          ? "Year: confirm it is read as a year (e.g. 'nineteen forty-seven'), or write it out."
          : "Number/date/unit: write it out in words if the reading matters.",
        severity: "review",
      });
    } else if (/^[A-Z]{2,}s?$/.test(word) && !COMMON_CAPS.has(word)) {
      add({ word, kind: "acronym", advice: "Acronym: decide spelled (U.N.) vs. spoken as a word, and add to lexicon.", severity: "review" });
    } else if (/[^\x00-\x7F]/.test(word.replace(/[’]/g, ""))) {
      add({ word, kind: "non-ascii", advice: "Accented/foreign word: verify in the test take; add a respelling if wrong.", severity: "review" });
    } else if (HETERONYMS.has(lower)) {
      add({ word, kind: "heteronym", advice: "Heteronym: meaning decides pronunciation; listen for the correct reading.", severity: "info" });
    } else if (/^[A-Z]/.test(word) && !atSentenceStart && !COMMON_CAPS.has(word)) {
      add({ word, kind: "proper-noun", advice: "Proper noun not in lexicon: confirm pronunciation, then add it to config/lexicon.json.", severity: "review" });
    } else if (word.length >= 14 || /[bcdfghjklmnpqrstvwxz]{5,}/i.test(word)) {
      add({ word, kind: "complex-word", advice: "Long/complex word: check articulation in the test take.", severity: "info" });
    }
  }
  return { rendered, flags };
}
