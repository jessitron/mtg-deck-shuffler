import type { log } from "../log.js";

/** Where the canvas reports trouble: `log` in the server, a list in tests. */
export type Reports = Pick<typeof log, "info" | "warn" | "error">;
