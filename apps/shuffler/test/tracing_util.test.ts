import { commonAttributesToSpanAttributes } from "../src/tracing_util.js";

describe("commonAttributesToSpanAttributes", () => {
  it("lowercases table.name so the same table doesn't fragment by casing", () => {
    const attrs = commonAttributesToSpanAttributes({ tableName: "Kitchen Table" });
    expect(attrs["table.name"]).toBe("kitchen table");
  });

  it("does not alter player.name casing", () => {
    const attrs = commonAttributesToSpanAttributes({ tableName: "muegge", playerName: "Jess" });
    expect(attrs["player.name"]).toBe("Jess");
  });

  it("leaves table.name undefined when not supplied", () => {
    const attrs = commonAttributesToSpanAttributes({ playerName: "Jess" });
    expect(attrs["table.name"]).toBeUndefined();
  });

  it("stamps seat.id, the name the Tabletop uses for the same seat", () => {
    const attrs = commonAttributesToSpanAttributes({ tableName: "muegge", playerName: "Jess", seatId: "a1b2c3d4" });
    expect(attrs["seat.id"]).toBe("a1b2c3d4");
  });

  it("leaves seat.id undefined for a solo game", () => {
    const attrs = commonAttributesToSpanAttributes({ playerName: "Jess" });
    expect(attrs["seat.id"]).toBeUndefined();
  });
});
