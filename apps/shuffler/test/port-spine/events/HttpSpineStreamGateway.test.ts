import { afterEach, describe, expect, test } from "@jest/globals";
import http from "node:http";
import { AddressInfo } from "node:net";
import { HttpSpineStreamGateway, OpenSpineStream } from "../../../src/port-spine/events/HttpSpineStreamGateway.js";
import { waitUntil } from "./FakeSpineTable.js";

describe("HttpSpineStreamGateway", () => {
  let server: http.Server;
  let stream: OpenSpineStream;

  afterEach(() => {
    stream.close();
    server.closeAllConnections();
    server.close();
  });

  test("sends its cursor, even zero, and says when the replay is over: at the first heartbeat, once", async () => {
    const cursorsSeen: unknown[] = [];
    server = http.createServer((req, res) => {
      cursorsSeen.push(req.headers["last-event-id"]);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const frame = (seq: number) => `data: ${JSON.stringify({ event: { seq } })}\n\n`;
      res.write(frame(1) + frame(2) + ": heartbeat\n\n" + frame(3) + ": heartbeat\n\n" + frame(4));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));

    const heard: unknown[] = [];
    const baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    stream = new HttpSpineStreamGateway(baseUrl).openStream("table-1", 0, {
      onCaughtUp: () => heard.push("caught up"),
      onFrame: ({ event }) => heard.push((event as { seq: number }).seq),
      onEnd: () => {},
      onDrop: () => {},
    });

    await waitUntil(() => heard.length === 5);
    expect(heard).toEqual([1, 2, "caught up", 3, 4]);
    expect(cursorsSeen).toEqual(["0"]);
  });
});
