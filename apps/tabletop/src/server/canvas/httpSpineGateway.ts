import type { SpineAnswer, SpineGateway } from "./spineOutbox.js";

/** What the Spine says about an event it will never take. */
const NEVER = new Set([400, 404, 422]);

/** Longer than the outbox waits: a late yes still counts, and saves the next try. */
const HANG_UP_AFTER_MS = 30_000;

/** The Spine over HTTP. The trace crosses in the `traceparent` header that fetch's instrumentation adds, so the caller's span has to be active. */
export function httpSpineGateway(baseUrl: string = process.env.SPINE_URL || "http://localhost:4600"): SpineGateway {
  async function post(envelope: { tableId: string }): Promise<SpineAnswer> {
    try {
      const response = await fetch(`${baseUrl}/tables/${encodeURIComponent(envelope.tableId)}/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(HANG_UP_AFTER_MS),
      });
      const body = await response.text();
      if (response.ok) return { kind: "heard" };
      return NEVER.has(response.status) ? { kind: "refused", status: response.status, body } : { kind: "unreachable", reason: "non_2xx" };
    } catch {
      return { kind: "unreachable", reason: "network_error" };
    }
  }
  return { tell: (envelope, answered) => void post(envelope).then(answered) };
}
