import { dirname, join, relative } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import type { DirectionSheet } from "../types.js";
import { EMOTION_PROFILES } from "../director/profiles.js";
import type { QcReport } from "./production.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Static review page: listen to each active take next to its direction and QC flags. */
export function writeReviewPage(sheet: DirectionSheet, sheetPath: string, report: QcReport, outDir: string): string {
  const name = sheetPath.split("/").pop()!.replace(/\.direction\.json$|\.json$/, "");
  const out = join(outDir, `${name}.${report.engine}.review.html`);
  mkdirSync(dirname(out), { recursive: true });
  const bySeg = new Map(report.segments.map((s) => [s.segmentId, s]));
  const mock = report.engine === "mock";

  const rows = sheet.segments.map((seg) => {
    const q = bySeg.get(seg.id);
    const p = EMOTION_PROFILES[seg.emotion];
    const issues = q?.issues.length
      ? `<ul class="issues">${q.issues.map((i) => `<li class="${i.severity}"><b>${i.check}</b> ${esc(i.message)}</li>`).join("")}</ul>`
      : q ? `<p class="ok">No issues detected.</p>` : `<p class="fail">No take generated.</p>`;
    const pron = seg.pronunciation.length
      ? `<ul class="pron">${seg.pronunciation.map((f) => `<li class="${f.severity}"><b>${esc(f.word)}</b>${f.rendered ? ` → “${esc(f.rendered)}”` : ""} <i>${f.kind}</i>: ${esc(f.advice)}</li>`).join("")}</ul>`
      : "";
    const audio = q ? `<audio controls preload="none" src="${esc(relative(dirname(out), q.file))}"></audio>` : "";
    return `<section class="seg ${q?.verdict ?? "fail"}">
  <header><span class="id">${seg.id}</span><span class="chip">${seg.emotion}</span><span class="src">${seg.emotionSource}${seg.emotionSource === "inferred" ? ` ${seg.emotionConfidence}` : ""}</span>
  <span class="verdict">${q ? `${q.verdict.toUpperCase()} · take ${q.take}` : "MISSING"}</span></header>
  <p class="text">${esc(seg.text)}</p>
  <details><summary>Direction</summary>
    <p><b>Engine text:</b> <code>${esc(seg.ttsText)}</code></p>
    <p><b>Delivery:</b> ${esc(p.description)} ${esc(p.deliveryNotes)}</p>
    <p><b>Pace:</b> target ${seg.pace.rangeWpm.join("–")} wpm${q ? `, measured ${q.metrics.wpm} wpm` : ""} · <b>Pause after:</b> ${seg.pauseAfterMs}ms
    ${seg.emphasis.length ? ` · <b>Emphasis:</b> ${seg.emphasis.map(esc).join(", ")}` : ""}${seg.suggestedEmphasis.length ? ` · <b>Suggested:</b> ${seg.suggestedEmphasis.map(esc).join(", ")}` : ""}</p>
    ${q ? `<p><b>Metrics:</b> ${q.metrics.durationSec}s · peak ${q.metrics.peakDbfs} dBFS · speech ${q.metrics.speechRmsDbfs} dBFS · pauses [${q.metrics.pausesMs.join(", ")}]ms${q.metrics.voiceSimilarity !== null ? ` · timbre sim ${q.metrics.voiceSimilarity}` : ""}${q.metrics.wer !== null ? ` · WER ${q.metrics.wer}` : ""}</p>` : ""}
    ${q?.transcript ? `<p><b>Heard:</b> ${esc(q.transcript)}</p>` : ""}
    ${seg.warnings.length ? `<ul class="issues">${seg.warnings.map((w) => `<li class="warn">${esc(w)}</li>`).join("")}</ul>` : ""}
  </details>
  ${audio}
  ${pron}
  ${issues}
  ${q ? `<pre>npm run voice -- take approve ${esc(sheetPath)} ${seg.id} ${q.take}
npm run voice -- take reject  ${esc(sheetPath)} ${seg.id} ${q.take} --note "…"
npm run voice -- generate ${esc(sheetPath)} --regenerate ${seg.id}</pre>` : ""}
</section>`;
  });

  const cont = report.continuity.length
    ? `<ul class="issues">${report.continuity.map((c) => `<li class="${c.severity}"><b>${c.check}</b> ${esc(c.message)}</li>`).join("")}</ul>`
    : "<p class='ok'>No continuity issues across segments.</p>";

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Voice Review</title>
<style>
:root{--bg:#0f1115;--card:#171a21;--fg:#e6e8ee;--muted:#9aa3b2;--ok:#3fb27f;--warn:#e0a526;--fail:#e5534b;--chip:#2a3140}
@media (prefers-color-scheme: light){:root:not([data-theme="dark"]){--bg:#f6f7f9;--card:#fff;--fg:#14171c;--muted:#5b6473;--chip:#e8ebf0}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:920px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 4px} .meta{color:var(--muted);margin:0 0 16px}
.banner{background:var(--fail);color:#fff;padding:10px 14px;border-radius:8px;margin-bottom:16px}
.seg{background:var(--card);border-radius:10px;padding:14px 16px;margin:12px 0;border-left:4px solid var(--ok)}
.seg.warn{border-left-color:var(--warn)} .seg.fail{border-left-color:var(--fail)}
header{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px}
.id{font-weight:700}.chip{background:var(--chip);padding:2px 8px;border-radius:99px}.src{color:var(--muted)}.verdict{margin-left:auto;font-weight:600}
.text{font-size:17px;margin:8px 0}
audio{width:100%;margin:6px 0}
code{white-space:pre-wrap;word-break:break-word;font-size:13px}
pre{background:var(--chip);padding:8px;border-radius:6px;font-size:12px;overflow-x:auto}
ul{margin:6px 0;padding-left:18px} li.warn{color:var(--warn)} li.fail{color:var(--fail)} li.review{color:var(--warn)} li.info{color:var(--muted)}
.ok{color:var(--ok)} p.fail{color:var(--fail)}
details{color:var(--muted);font-size:14px} details b{color:var(--fg)}
</style></head><body><main>
${mock ? `<div class="banner">MOCK ENGINE OUTPUT: tone bursts for pipeline testing only. Not a voice; do not review for performance.</div>` : ""}
<h1>${esc(sheet.title)}</h1>
<p class="meta">Verdict <b>${report.verdict.toUpperCase()}</b> · ${sheet.segments.length} segments · ~${sheet.estimatedDurationSec}s · voice ${esc(report.identity.voiceId ?? "none")} (${report.identity.status}) · model ${esc(report.identity.modelId)} · ${report.generatedAt}</p>
<h2>Continuity</h2>${cont}
${rows.join("\n")}
</main></body></html>`;
  writeFileSync(out, html);
  return out;
}
