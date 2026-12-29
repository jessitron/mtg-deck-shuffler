import { trace, type Attributes } from "@opentelemetry/api";
import { tableNameFromSlug } from "../../shared/slugify.js";
import { log } from "../log.js";
import { httpSpineGateway } from "./httpSpineGateway.js";
import { startSpineFeed, type Heard, type SpineFeed } from "./spineFeed.js";
import { startSharedTabletop, type SharedTabletop } from "./tableServer.js";

interface Entry {
  readonly table: SharedTabletop;
  readonly feed: SpineFeed;
}

/** Every shared tabletop this server holds, by slug. Like tldraw's rooms, they last until it restarts. */
const entries = new Map<string, Entry>();

const about = (slug: string): Attributes => ({ "table.name": tableNameFromSlug(slug), "table.slug": slug, "sync.kind": "shared-tabletop" });

function entryFor(slug: string): Entry {
  const existing = entries.get(slug);
  if (existing) return existing;
  const table = startSharedTabletop({
    slug,
    spine: httpSpineGateway(),
    onSessionRemoved: ({ sessionId, numSessionsRemaining }) =>
      log.info("shared tabletop session removed", { ...about(slug), "sync.session_id": sessionId, "room.sessions_remaining": numSessionsRemaining }),
  });
  const entry = { table, feed: startSpineFeed(slug, table) };
  entries.set(slug, entry);
  return entry;
}

export const sharedTabletopFor = (slug: string): SharedTabletop => entryFor(slug).table;

/**
 * Both tabletops hear each event of a table, each once, into its own copy: tldraw's page at /t/ and
 * this one at /tt/. Nothing that goes wrong here may reach tldraw. The Spine won't tell us
 * again, so a failure has to be loud.
 */
function feed(slug: string, event: unknown, how: (feed: SpineFeed) => Heard): void {
  const span = trace.getActiveSpan();
  const { id, name } = (event ?? {}) as { id?: string; name?: string };
  const which = { ...about(slug), "event.id": id, "event.name": name };
  try {
    const heard = how(entryFor(slug).feed);
    span?.setAttribute("shared_tabletop.outcome", heard.outcome);
    if (heard.outcome === "invalid") {
      span?.setAttribute("shared_tabletop.invalid_because", heard.why);
      log.warn("the shared tabletop can't use an event from the Spine", { ...which, "shared_tabletop.invalid_because": heard.why });
    } else if (heard.outcome === "no seat") {
      span?.setAttribute("error", true);
      log.error("a card came to the shared tabletop before its player's seat; it isn't on the table", { ...which, error: true });
    }
  } catch (error) {
    const { name: type, message } = error instanceof Error ? error : new Error(String(error));
    span?.setAttributes({ "shared_tabletop.outcome": "failed", error: true, "exception.type": type, "exception.message": message });
    log.error("the shared tabletop failed on an event from the Spine; its table is missing it", { ...which, error: true }, error);
  }
}

/** `seatIndex` is the seat's place at tldraw's table, so both tabletops seat everyone alike. */
export const seatJoinsSharedTabletop = (slug: string, event: unknown, seatIndex: number) => feed(slug, event, (f) => f.seatJoined(event, seatIndex));

export const sharedTabletopHears = (slug: string, event: unknown) => feed(slug, event, (f) => f.hear(event));

/** These events go down with the server. */
export function logWhatTheSpineHasNotHeard(): void {
  for (const [slug, { table }] of entries) {
    const untold = table.untold();
    if (untold > 0) log.error("shutting down with events the Spine hasn't heard; they are lost", { ...about(slug), error: true, "outbox.depth": untold });
  }
}
