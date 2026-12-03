import { ElevenLabsError, ElevenLabsTimeoutError } from "@elevenlabs/elevenlabs-js";

export type TtsErrorKind =
  | "missing-key"
  | "auth"
  | "quota"
  | "rate-limit"
  | "voice-not-found"
  | "invalid-request"
  | "server"
  | "timeout"
  | "network"
  | "unknown";

/** A pipeline error that is safe to print: it never carries the API key or request headers. */
export class TtsError extends Error {
  constructor(
    readonly kind: TtsErrorKind,
    message: string,
    readonly retryable: boolean,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = "TtsError";
  }
}

const KEY_LIKE = /(sk_[A-Za-z0-9]{8,}|xi-api-key[^,}\n]*)/g;
export const redact = (s: string) => s.replace(KEY_LIKE, "[redacted]");

function bodyDetail(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object") {
    const d = detail as { status?: string; message?: string };
    return [d.status, d.message].filter(Boolean).join(": ");
  }
  return "";
}

export function classifyError(err: unknown): TtsError {
  if (err instanceof TtsError) return err;
  if (err instanceof ElevenLabsTimeoutError) return new TtsError("timeout", "ElevenLabs request timed out.", true);
  if (err instanceof ElevenLabsError) {
    const code = err.statusCode;
    const detail = redact(bodyDetail(err.body) || err.message);
    const lower = detail.toLowerCase();
    if (code === 401) {
      if (lower.includes("quota")) return new TtsError("quota", `Character quota exceeded: ${detail}`, false, code);
      return new TtsError("auth", `ElevenLabs rejected the API key (401). Check ELEVENLABS_API_KEY. ${detail}`, false, code);
    }
    if (code === 402 || lower.includes("quota_exceeded")) return new TtsError("quota", `Quota/plan limit: ${detail}`, false, code);
    if (code === 404) return new TtsError("voice-not-found", `Voice or model not found (404). Check config/voice-identity.json. ${detail}`, false, code);
    if (code === 400 || code === 422) return new TtsError("invalid-request", `Request rejected (${code}): ${detail}`, false, code);
    if (code === 429) return new TtsError("rate-limit", `Rate limited / too many concurrent requests (429). ${detail}`, true, code);
    if (code && code >= 500) return new TtsError("server", `ElevenLabs server error (${code}). ${detail}`, true, code);
    return new TtsError("unknown", `ElevenLabs error${code ? ` (${code})` : ""}: ${detail}`, false, code);
  }
  const msg = redact(err instanceof Error ? err.message : String(err));
  if (/ECONNRESET|ENOTFOUND|ETIMEDOUT|fetch failed|socket/i.test(msg)) return new TtsError("network", `Network error: ${msg}`, true);
  return new TtsError("unknown", msg, false);
}

/** Retry retryable failures with exponential backoff + jitter. */
export async function withRetry<T>(fn: () => Promise<T>, opts: { attempts?: number; baseMs?: number; onRetry?: (e: TtsError, attempt: number, waitMs: number) => void } = {}): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const base = opts.baseMs ?? 1000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (raw) {
      const e = classifyError(raw);
      if (!e.retryable || attempt >= attempts) throw e;
      const wait = Math.round(base * 2 ** (attempt - 1) * (0.8 + Math.random() * 0.4));
      opts.onRetry?.(e, attempt, wait);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
