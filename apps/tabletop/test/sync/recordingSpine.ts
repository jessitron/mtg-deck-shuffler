import { validateIncomingEvent, type Envelope } from "../../src/server/contractValidation";

/**
 * A Spine that keeps what it hears. It holds events to the contracts and drops a repeated event
 * id, as the real one does. (`test/verification/support/fakeSpine.ts` is Playwright's: an HTTP
 * server that accepts anything.)
 */
export type SpineMood =
  | "listening"
  /** Refuses connections. */
  | "down"
  /** Keeps the event, and its answer never arrives. */
  | "answers get lost";

export interface HeardEvent {
  envelope: Envelope<any>;
  /** What the harness knew when the tab sent it; the event doesn't carry it. */
  sentWith: unknown;
}

export interface RecordingSpine {
  mood: SpineMood;
  /** Returns the HTTP status the Spine answers with. */
  receive(envelope: unknown, sentWith: unknown): { status: number; body: unknown };
  heard(): HeardEvent[];
}

export function startRecordingSpine(): RecordingSpine {
  const log: HeardEvent[] = [];
  return {
    mood: "listening",
    receive(body, sentWith) {
      const name = (body as { name?: string } | null)?.name ?? "";
      const result = validateIncomingEvent<any>(body, name);
      if (!result.ok) return { status: 422, body: { error: result.error } };
      if (log.some((h) => h.envelope.id === result.envelope.id)) return { status: 200, body: { duplicate: true } };
      log.push({ envelope: result.envelope, sentWith });
      return { status: 201, body: { duplicate: false } };
    },
    heard: () => [...log],
  };
}
