import { TLRecord } from "@tldraw/tlschema";
import { SyncTable } from "../../src/server/syncTable.js";

/**
 * A server-originated write, as plain data, so it can cross a process boundary unchanged.
 * A patch is a shallow merge of top-level fields; to change one prop, send the whole `props`.
 */
export type ServerWrite =
  | { kind: "put"; record: TLRecord }
  | { kind: "patch"; id: string; changes: Record<string, unknown> }
  | { kind: "remove"; id: string };

/** Applies the writes in order, as one transaction: all land or none do. A patch of a missing record fails the whole write. */
export function applyServerWrites(table: SyncTable, writes: readonly ServerWrite[]): Promise<void> {
  return table.write((tx) => {
    for (const w of writes) {
      switch (w.kind) {
        case "put":
          tx.put(w.record);
          break;
        case "patch": {
          const before = tx.get(w.id);
          if (!before) throw new Error(`patch of missing record ${w.id}`);
          tx.put({ ...before, ...w.changes, id: before.id, typeName: before.typeName } as TLRecord);
          break;
        }
        case "remove":
          tx.delete(w.id);
          break;
      }
    }
  });
}
