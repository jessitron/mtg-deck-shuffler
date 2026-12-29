import { afterEach, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { httpSpineGateway } from "../src/server/sharedTabletop/httpSpineGateway";
import type { SpineAnswer } from "../src/server/sharedTabletop/spineOutbox";
import type { Envelope } from "../src/server/contractValidation";

let spine: http.Server | undefined;
afterEach(() => new Promise<void>((resolve) => (spine ? spine.close(() => resolve()) : resolve())));

const envelope = { id: "44444444-4444-4444-8444-444444444444", tableId: "kitchen-1a2b3c4d", name: "card.moved" } as Envelope<object>;

/** A Spine that answers every event this way. */
async function aSpine(status: number, body = "{}") {
  const heard: Array<{ method?: string; url?: string; contentType?: string; body: unknown }> = [];
  spine = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      heard.push({ method: req.method, url: req.url, contentType: req.headers["content-type"], body: JSON.parse(raw) });
      res.writeHead(status).end(body);
    });
  });
  await new Promise<void>((resolve) => spine!.listen(0, resolve));
  return { heard, url: `http://localhost:${(spine.address() as AddressInfo).port}/spine` };
}
const tell = (url: string) => new Promise<SpineAnswer>((resolve) => httpSpineGateway(url).tell(envelope, resolve));

it("posts the event to its table at the Spine", async () => {
  const { heard, url } = await aSpine(201);
  expect(await tell(url)).toEqual({ kind: "heard" });
  expect(heard).toEqual([{ method: "POST", url: "/spine/tables/kitchen-1a2b3c4d/events", contentType: "application/json", body: envelope }]);
});

it("an event the Spine already has counts as heard", async () => expect(await tell((await aSpine(200)).url)).toEqual({ kind: "heard" }));

it.each([400, 404, 422])("%i means never", async (status) => expect(await tell((await aSpine(status, "no such table")).url)).toEqual({ kind: "refused", status, body: "no such table" }));

it.each([429, 500, 503])("%i means try again", async (status) => expect(await tell((await aSpine(status)).url)).toEqual({ kind: "unreachable", reason: "non_2xx" }));

it("nobody there means try again", async () => expect(await tell("http://localhost:1")).toEqual({ kind: "unreachable", reason: "network_error" }));
