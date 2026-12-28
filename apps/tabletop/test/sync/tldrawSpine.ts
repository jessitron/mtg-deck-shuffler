import { getOrCreateRoom, getRoomRegistry } from "../../src/server/rooms";
import { EDITOR_PLAYER } from "./domainCommands";
import { startRecordingSpine, type RecordingSpine } from "./recordingSpine";
import { startSimulatedHttp, type ReturnHandler, type SimulatedHttp } from "./simulatedHttp";
import { flushMicrotasks, type SimulatedTable } from "./simulatedTable";
import { FRAME_MS } from "./simulatedTime";
import type { Simulation } from "./simulation";
import { startSpineHears, type CardReturn, type SpineHears, type SpineReport } from "./spineHears";
import { SEATED } from "./tableCommands";
import { instanceId, seatId } from "./tableSetting";
import { projectRecords } from "./tableState";

/**
 * A Spine for the simulated table, and the way the Tabletop reaches it today: a tab asks its
 * server, and the server tells the Spine. Only a card dropped on its owner's library does.
 */
export interface SpineSide {
  readonly spine: RecordingSpine;
  readonly http: SimulatedHttp;
  readonly hears: SpineHears;
  /** What the Spine heard, in the table's words. */
  heard(): CardReturn[];
  report(): SpineReport;
  /** Moves the clock with promises running between frames, as they do in a browser and a server. */
  advance(ms: number): Promise<void>;
  /** Runs until no request, animation or frame is left. False if that never comes. */
  quiesce(): Promise<boolean>;
  end(): void;
}

const SLUG = "simulated-table";
/** A failed swallow animates the card back; a finished one deletes it. Both are over by then. */
const AFTER_THE_ANSWER_MS = 1_000;
const QUIESCE_ROUNDS = 20;

/** Call it once the table is set and its players have joined. */
export function startSpineSide(sim: Simulation, table: SimulatedTable, { returnHandler }: { returnHandler?: ReturnHandler } = {}): SpineSide {
  const room = getOrCreateRoom(SLUG);
  room.syncTable = table.syncTable;
  room.spineTableId = SLUG;
  SEATED.forEach((playerName, seatIndex) => room.seats.set(seatId(seatIndex), { seatIndex, playerName, graveyardCount: 0, commanderNames: [], damageCounterCount: 0 }));

  const spine = startRecordingSpine();
  const hears = startSpineHears();
  const cardOf = (seat: string, gameCardIndex: number) => instanceId(Number(seat.replace("seat-", "")), gameCardIndex);
  const swallowed: CardReturn[] = [];
  const http = startSimulatedHttp(sim, table, {
    slug: SLUG,
    spine,
    player: EDITOR_PLAYER,
    tagOf: (body) => hears.arrivalOf(cardOf(body.seatId, body.gameCardIndex)),
    onYes: (body, tag) => swallowed.push({ player: EDITOR_PLAYER, card: cardOf(body.seatId, body.gameCardIndex), arrival: tag as number }),
    returnHandler,
  });
  const observe = () => hears.observe(Object.keys(projectRecords(table.syncTable.records()).cards));
  observe();
  let watching = true;
  sim.time.afterEachStep(() => watching && observe());

  const heard = () =>
    spine.heard().map(({ envelope, sentWith }) => ({
      player: envelope.initiator.playerName,
      card: cardOf(envelope.payload.seat, envelope.payload.gameCardIndex),
      arrival: sentWith as number,
    }));

  async function advance(ms: number) {
    await flushMicrotasks();
    for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) {
      table.advance(Math.min(FRAME_MS, ms - elapsed));
      await flushMicrotasks();
    }
  }

  return {
    spine,
    http,
    hears,
    heard,
    report() {
      observe();
      return hears.check(heard(), swallowed);
    },
    advance,
    async quiesce() {
      for (let round = 0; round < QUIESCE_ROUNDS; round++) {
        await advance(AFTER_THE_ANSWER_MS);
        if (!table.quiesce()) return false;
        await flushMicrotasks();
        if (http.outstanding() === 0) {
          await advance(AFTER_THE_ANSWER_MS);
          if (table.quiesce() && http.outstanding() === 0) return true;
        }
      }
      return false;
    },
    end() {
      watching = false;
      http.end();
      getRoomRegistry().delete(SLUG);
    },
  };
}
