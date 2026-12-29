import type { log } from "../log.js";

/** Where the shared tabletop reports trouble: `log` in the server, a list in tests. */
export type Reports = Pick<typeof log, "info" | "warn" | "error">;
