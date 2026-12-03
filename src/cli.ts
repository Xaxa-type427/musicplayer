#!/usr/bin/env -S npx tsx
/**
 * LeoVerse voice production CLI.
 *
 *   voice direct <script.md>                       analyse script -> <script>.direction.json
 *   voice voices [--search text]                   list ElevenLabs voices on the account
 *   voice audition --voices id1,id2                same test lines across emotions per voice
 *   voice identity show | set-voice <id> | approve --reference <file> --by <name> | reset --confirm
 *   voice generate <sheet.json> [--segments s001,s002] [--regenerate ids|all|failed|rejected] [--force] [--stt]
 *   voice qc <sheet.json> [--stt]
 *   voice take approve|reject <sheet.json> <segmentId> <take> [--note text]
 *   voice assemble <sheet.json> [--fps 30] [--normalize] [--require-approved]
 *
 * Add --mock to any command to use the offline MockEngine (no API key, no credits).
 */
import { parseArgs } from "node:util";
import { getPaths, loadDotEnv } from "./config.js";
import { EMOTION_PROFILES } from "./director/profiles.js";
import { VoiceProduction } from "./pipeline/production.js";
import { writeReviewPage } from "./pipeline/review.js";
import { TakeStore } from "./tts/cache.js";
import { ElevenLabsEngine, MockEngine, type TtsEngine } from "./tts/engine.js";
import { TtsError, redact } from "./tts/errors.js";
import type { Emotion } from "./types.js";

const AUDITION_LINES: { emotion: Emotion; text: string }[] = [
  { emotion: "curious", text: "What if the stars above LeoVerse were not stars at all?" },
  { emotion: "mysterious", text: "Beneath the old city, something has been waiting. Quietly." },
  { emotion: "dramatic", text: "And in that moment, everything changed. Forever." },
];

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      mock: { type: "boolean", default: false },
      search: { type: "string" },
      voices: { type: "string" },
      segments: { type: "string" },
      regenerate: { type: "string" },
      force: { type: "boolean", default: false },
      stt: { type: "boolean", default: false },
      reference: { type: "string" },
      by: { type: "string" },
      note: { type: "string" },
      fps: { type: "string" },
      normalize: { type: "boolean", default: false },
      "require-approved": { type: "boolean", default: false },
      confirm: { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const [cmd, ...args] = positionals;
  const paths = getPaths();
  loadDotEnv(paths.root);

  // Engine is created lazily: `direct` and `take` never need a key.
  let engine: TtsEngine | null = null;
  const getEngine = (): TtsEngine => (engine ??= values.mock ? new MockEngine() : new ElevenLabsEngine());
  const prod = () => new VoiceProduction(paths, getEngine());
  const log = (m: string) => console.log(m);
  const list = (s?: string) => s?.split(",").map((x) => x.trim()).filter(Boolean);

  switch (cmd) {
    case "direct": {
      const script = args[0];
      if (!script) throw new Error("Usage: voice direct <script.md>");
      // Direction needs no engine; use the mock name only to construct the orchestrator.
      const p = new VoiceProduction(paths, new MockEngine());
      const { sheet, path } = p.direct(script, values.out);
      console.log(`Direction sheet: ${path}\n"${sheet.title}": ${sheet.segments.length} segments, ${sheet.totalChars} chars, ~${sheet.estimatedDurationSec}s\n`);
      for (const s of sheet.segments) {
        const prof = EMOTION_PROFILES[s.emotion];
        console.log(`${s.id} [${s.emotion}${s.emotionSource !== "tag" ? `/${s.emotionSource}${s.emotionSource === "inferred" ? " " + s.emotionConfidence : ""}` : ""}] ${prof.paceWpm.join("–")}wpm +${s.pauseAfterMs}ms  ${s.text}`);
        if (s.emphasis.length) console.log(`      emphasis: ${s.emphasis.join(", ")}`);
        for (const f of s.pronunciation.filter((f) => f.severity === "review")) console.log(`      ⚠ ${f.kind}: ${f.word}${f.rendered ? ` → ${f.rendered}` : ""}: ${f.advice}`);
        for (const w of s.warnings) console.log(`      ! ${w}`);
      }
      break;
    }
    case "voices": {
      const e = getEngine();
      if (!e.listVoices) throw new Error("This engine cannot list voices.");
      for (const v of await e.listVoices(values.search)) console.log(`${v.voiceId}  ${v.name}  ${v.category ?? ""}  ${Object.values(v.labels ?? {}).join(", ")}`);
      break;
    }
    case "audition": {
      const ids = list(values.voices);
      if (!ids?.length) throw new Error("Usage: voice audition --voices id1,id2");
      const res = await prod().audition(ids, AUDITION_LINES, log);
      for (const r of res) console.log(`${r.voiceId} [${r.emotion}] ${r.file}`);
      break;
    }
    case "identity": {
      const sub = args[0];
      if (sub === "show" || !sub) {
        const p = new VoiceProduction(paths, new MockEngine());
        const { reference, ...rest } = p.identity;
        console.log(JSON.stringify({ ...rest, reference: reference ? { ...reference, fingerprint: `[${reference.fingerprint.length} bands]` } : null }, null, 2));
      } else if (sub === "set-voice") {
        if (!args[1]) throw new Error("Usage: voice identity set-voice <voiceId>");
        const id = await prod().setVoice(args[1]);
        console.log(`Locked ${id.displayName} to ${id.voiceName} (${id.voiceId}). Status: auditioning — test batches only until approved.`);
      } else if (sub === "approve") {
        if (!values.reference || !values.by) throw new Error("Usage: voice identity approve --reference <approved take file> --by <name>");
        const id = new VoiceProduction(paths, new MockEngine()).approveIdentity(values.reference, values.by);
        console.log(`Approved ${id.displayName}: ${id.voiceName} (${id.voiceId}). Reference fingerprint stored. Full episodes are now unlocked.`);
      } else if (sub === "reset") {
        if (!values.confirm) throw new Error("Resetting the LeoVerse voice identity requires --confirm.");
        new VoiceProduction(paths, new MockEngine()).resetIdentity();
        console.log("Identity reset to unassigned.");
      } else throw new Error(`Unknown identity subcommand: ${sub}`);
      break;
    }
    case "generate":
    case "qc": {
      const sheetPath = args[0];
      if (!sheetPath) throw new Error(`Usage: voice ${cmd} <sheet.direction.json>`);
      const p = prod();
      const regen = values.regenerate;
      const report =
        cmd === "generate"
          ? await p.generate(sheetPath, {
              segments: list(values.segments),
              regenerate: regen === "all" || regen === "failed" || regen === "rejected" ? regen : list(regen),
              force: values.force,
              stt: values.stt,
              log,
            })
          : await p.qc(sheetPath, { stt: values.stt, segments: list(values.segments), log });
      for (const c of report.continuity) console.log(`  ${c.severity === "fail" ? "✗" : "!"} continuity: ${c.message}`);
      if (report.missing.length) console.log(`  missing takes: ${report.missing.join(", ")}`);
      const page = writeReviewPage(p.loadSheet(sheetPath), sheetPath, report, paths.reports);
      console.log(`\nQC verdict: ${report.verdict.toUpperCase()}\nReview page: ${page}`);
      if (report.verdict === "fail") process.exitCode = 2;
      break;
    }
    case "take": {
      const [action, sheetPath, segId, takeStr] = args;
      if (!["approve", "reject"].includes(action ?? "") || !sheetPath || !segId || !takeStr) throw new Error("Usage: voice take approve|reject <sheet.json> <segmentId> <take> [--note text]");
      const t = new TakeStore(paths.takes, sheetPath).setStatus(segId, Number(takeStr), action === "approve" ? "approved" : "rejected", values.note);
      console.log(`${segId} take ${t.take}: ${t.status}${t.note ? ` (${t.note})` : ""}`);
      break;
    }
    case "assemble": {
      const sheetPath = args[0];
      if (!sheetPath) throw new Error("Usage: voice assemble <sheet.json>");
      // Assembly only reads cached takes; it never calls the API.
      const p = new VoiceProduction(paths, values.mock ? new MockEngine() : ({ name: "elevenlabs", synthesize: async () => { throw new Error("assemble does not synthesise"); } } as TtsEngine));
      const r = p.assemble(sheetPath, { fps: values.fps ? Number(values.fps) : 30, normalize: values.normalize, requireApproved: values["require-approved"] });
      console.log(`Narration: ${r.audio}\nTimeline:  ${r.manifestPath}\n${r.manifest.segments.length} segments, ${r.manifest.totalSec}s (${r.manifest.totalFrames} frames @${r.manifest.fps}fps)`);
      break;
    }
    default:
      console.log(readUsage());
  }
}

function readUsage() {
  return `LeoVerse voice production
  direct <script.md>                 analyse script into a direction sheet
  voices [--search q]                list ElevenLabs voices
  audition --voices id1,id2          render audition lines per candidate voice
  identity show|set-voice <id>|approve --reference f --by name|reset --confirm
  generate <sheet> [--segments ..] [--regenerate ids|all|failed|rejected] [--force] [--stt]
  qc <sheet> [--stt]
  take approve|reject <sheet> <segment> <take> [--note ..]
  assemble <sheet> [--fps 30] [--normalize] [--require-approved]
  --mock                             offline engine, no key/credits`;
}

main().catch((e) => {
  const msg = redact(e instanceof Error ? e.message : String(e));
  console.error(`✗ ${e instanceof TtsError ? `[${e.kind}] ` : ""}${msg}`);
  process.exitCode = 1;
});
