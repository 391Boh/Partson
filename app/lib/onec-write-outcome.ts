// How a failed 1C write ended, from the result oneCRequest returns.
//
// "not_sent": our own gate refused it before it reached 1C (circuit breaker
// open or no free slot, 503 "1C Service busy/unavailable"): nothing was
// written and the admin may simply try again.
// "unknown": it was sent, then timed out or the connection dropped. 1C may
// already have committed it, so it must be checked by reading, never resent.
// null: a success, or a failure 1C itself answered (a real error message).
export type OneCWriteFailure = "not_sent" | "unknown" | null;

export function classifyOneCWriteFailure(result: { status: number; text: string }): OneCWriteFailure {
  if (result.status >= 200 && result.status < 300) return null;
  let error = "";
  let details = "";
  try {
    const parsed = JSON.parse(result.text) as { error?: unknown; details?: unknown };
    error = typeof parsed.error === "string" ? parsed.error : "";
    details = typeof parsed.details === "string" ? parsed.details : "";
  } catch {
    return null;
  }
  if (result.status === 503 && /1C Service (busy|unavailable)/.test(error)) return "not_sent";
  if (error === "1C Service unreachable" && /timeout|socket hang up|ECONNRESET/i.test(details)) return "unknown";
  return null;
}

// 1C's price directory refuses a sell price below the purchase price unless
// ДозволитиНижчеЗакупки is set; its message names the purchase price.
export function isBelowCostRefusal(message: string) {
  return /закуп/i.test(message) && /нижч|менш|below/i.test(message);
}
