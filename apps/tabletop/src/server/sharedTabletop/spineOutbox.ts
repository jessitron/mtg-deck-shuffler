import { context, SpanKind, SpanStatusCode, trace, type Attributes, type Context } from "@opentelemetry/api";
import type { Envelope } from "../contractValidation.js";
import type { Reports } from "./reports.js";

/** The Spine's answer to one event, or the lack of one. */
export type SpineAnswer =
  /** It has the event, now or from an earlier try. */
  | { readonly kind: "heard" }
  /** It won't take this event, ever: 400, 404 or 422. */
  | { readonly kind: "refused"; readonly status: number; readonly body: string }
  /** Try again: it couldn't be reached, or said something else. */
  | { readonly kind: "unreachable"; readonly reason: "network_error" | "non_2xx" };

/** The port to the Spine. It answers by calling back, once or never: the outbox stops waiting for itself. */
export interface SpineGateway {
  tell(envelope: Envelope<object>, answered: (answer: SpineAnswer) => void): void;
}

/** One table's events on their way to the Spine: in order, each told again under the same id until the Spine answers. */
export interface SpineOutbox {
  /** `cause` is the trace context of the action, which every try joins. */
  add(envelope: Envelope<object>, cause: Context, settled: (outcome: "heard" | "refused") => void): void;
  waiting(): number;
}

interface Entry {
  readonly envelope: Envelope<object>;
  readonly cause: Context;
  readonly settled: (outcome: "heard" | "refused") => void;
  readonly addedAt: number;
  attempts: number;
  firstTriedAt: number;
  nextComplaintAt: number;
}

const ANSWER_WITHIN_MS = 5_000;
const FIRST_RETRY_MS = 500;
const SLOWEST_RETRY_MS = 5_000;
/** The players hear that the Spine is behind once something has waited this long, */
const BEHIND_AFTER_MS = 4_000;
/** and for this long at least, so the message doesn't blink. */
const BEHIND_FOR_MS = 3_000;
export const STUCK_AFTER_MS = 60_000;
export const STUCK_AGAIN_EVERY_MS = 300_000;

const tracer = trace.getTracer("mtg-tabletop");

export function startSpineOutbox(gateway: SpineGateway, reports: Reports, table: Attributes, onBehind: (behind: boolean) => void): SpineOutbox {
  const queue: Entry[] = [];
  let behind: { readonly entry: Entry; readonly since: number; caughtUpAt?: number } | undefined;
  let watching: ReturnType<typeof setTimeout> | undefined;

  const about = ({ envelope, attempts }: Entry): Attributes => ({
    ...table,
    "seat.id": envelope.initiator.seatId,
    "event.id": envelope.id,
    "event.name": envelope.name,
    "spine_send.attempt": attempts,
  });

  /** Whether the Spine is behind now. If only time will tell, it looks again then. */
  function watch() {
    clearTimeout(watching);
    const now = Date.now();
    const lookAgainIn = (ms: number) => void (watching = setTimeout(watch, ms));
    const [oldest] = queue;
    if (!behind) {
      if (!oldest) return;
      const waited = now - oldest.addedAt;
      if (waited < BEHIND_AFTER_MS) return lookAgainIn(BEHIND_AFTER_MS - waited);
      behind = { entry: oldest, since: now };
      context.with(oldest.cause, () => reports.warn("told the players the Spine is behind", { ...about(oldest), "outbox.depth": queue.length, "outbox.oldest_wait_ms": waited }));
      return onBehind(true);
    }
    if (oldest) return void (behind.caughtUpAt = undefined);
    behind.caughtUpAt ??= now;
    if (now - behind.since < BEHIND_FOR_MS) return lookAgainIn(BEHIND_FOR_MS - (now - behind.since));
    const { entry, caughtUpAt } = behind;
    behind = undefined;
    context.with(entry.cause, () => reports.info("told the players the Spine has caught up", { ...about(entry), "spine.behind_ms": caughtUpAt - entry.addedAt }));
    onBehind(false);
  }

  function tellNext() {
    const entry = queue[0];
    if (!entry) return;
    entry.attempts++;
    if (entry.attempts === 1) {
      entry.firstTriedAt = Date.now();
      entry.nextComplaintAt = entry.firstTriedAt + STUCK_AFTER_MS;
    }
    const span = tracer.startSpan("tell the Spine", { kind: SpanKind.INTERNAL, attributes: about(entry) }, entry.cause);
    /** What this try logs belongs to its span. */
    const inItsSpan = (work: () => void) => context.with(trace.setSpan(entry.cause, span), work);
    let over = false;

    function finish(failure?: string) {
      if (over) return;
      over = true;
      clearTimeout(givingUp);
      if (failure) {
        span.setAttributes({ "spine_send.send_failed": true, "spine_send.failure_reason": failure });
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      span.end();
    }

    function fail(reason: string) {
      if (over) return;
      finish(reason);
      if (queue[0] !== entry) return;
      inItsSpan(() => complain(entry, reason));
      setTimeout(() => queue[0] === entry && tellNext(), Math.min(FIRST_RETRY_MS * 2 ** (entry.attempts - 1), SLOWEST_RETRY_MS));
    }

    const givingUp = setTimeout(() => fail("timeout"), ANSWER_WITHIN_MS);
    inItsSpan(() =>
      gateway.tell(entry.envelope, (answer) => {
        if (answer.kind === "unreachable") return fail(answer.reason);
        // A yes or no counts even when it comes after we stopped waiting.
        finish(answer.kind === "refused" ? "refused" : undefined);
        if (queue[0] !== entry) return;
        const stuckMs = Date.now() - entry.firstTriedAt;
        if (answer.kind === "refused") {
          inItsSpan(() => reports.error("the Spine refused an event for good; it is lost", { ...about(entry), error: true, "http.response.status_code": answer.status, "spine_send.response_body": answer.body }));
        } else if (entry.attempts > 1) {
          inItsSpan(() => reports.info("the Spine heard an event after retries", { ...about(entry), "outbox.stuck_ms": stuckMs }));
        }
        queue.shift();
        entry.settled(answer.kind);
        tellNext();
        watch();
      })
    );
  }

  /** Quiet about each retry, which has its own span: one warning, then errors while the rest of the table waits behind it. */
  function complain(entry: Entry, reason: string) {
    const attributes = { ...about(entry), "spine_send.failure_reason": reason };
    if (entry.attempts === 1) reports.warn("the Spine didn't take an event; trying again", attributes);
    if (Date.now() < entry.nextComplaintAt) return;
    entry.nextComplaintAt += STUCK_AGAIN_EVERY_MS;
    reports.error("events for the Spine are stuck", { ...attributes, error: true, "outbox.depth": queue.length, "outbox.oldest_age_ms": Date.now() - entry.firstTriedAt });
  }

  return {
    add(envelope, cause, settled) {
      queue.push({ envelope, cause, settled, addedAt: Date.now(), attempts: 0, firstTriedAt: 0, nextComplaintAt: 0 });
      if (queue.length === 1) tellNext();
      watch();
    },
    waiting: () => queue.length,
  };
}
