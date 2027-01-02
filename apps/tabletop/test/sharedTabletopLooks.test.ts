import { describe, expect, it } from "vitest";
import { contrast, matWithNoPicture, titleLook } from "../src/client/sharedTabletop/seatLook";

const SHADES = ["00", "40", "80", "c0", "ff"];
const COLORS = SHADES.flatMap((r) => SHADES.flatMap((g) => SHADES.map((b) => `#${r}${g}${b}`)));

describe("a seat's title, in two of the deck's colors", () => {
  const look = (primaryColor: string | null, secondaryColor: string | null) => titleLook({ primaryColor, secondaryColor });

  it("the darker one on the lighter one, whichever comes first", () => {
    for (const pair of [["#101040", "#f0c010"], ["#f0c010", "#101040"]] as const) expect(look(...pair)).toEqual({ color: "#101040", background: "#f0c010" });
  });
  it("a pair too close to read keeps its hues: the text goes darker, as little as it can", () => {
    const { color, background } = look("#d04070", "#00a090");
    expect([color, background]).toEqual([expect.stringMatching(/^rgb\(\d+, \d+, \d+\)$/), "#00a090"]);
    const [red, green, blue] = color.match(/\d+/g)!.map(Number);
    expect(red).toBeGreaterThan(blue);
    expect(blue).toBeGreaterThan(green);
    expect(contrast(color, background)).toBeLessThan(4.8);
  });
  it("two dark colors: the lighter one goes paler, on the darker", () => expect(look("#101040", "#702030")).toMatchObject({ background: "#101040" }));
  it("any two colors can be read, and one color twice", () => {
    for (const a of COLORS) for (const b of COLORS) {
      const { color, background } = look(a, b);
      if (contrast(color, background) < 4.5) expect.fail(`${a} and ${b}: ${color} on ${background}`);
    }
  });
  it("the fleet's own colors, when the Shuffler didn't send both", () => {
    for (const pair of [[null, null], ["#101040", null], [null, "#101040"]] as const) expect(look(...pair)).toEqual({ color: "var(--deep-space)", background: "var(--light-pink)" });
  });
});

describe("a mat with no picture of its own", () => {
  const mat = (sleeveColor: string | null, secondaryColor: string | null) => matWithNoPicture({ sleeveColor, secondaryColor });

  it("has the default picture, for a card back or a pale sleeve", () => {
    expect(mat(null, "#f0c010").showsDefault).toBe(true);
    expect(mat("#dfc976", "#702030").showsDefault).toBe(true);
  });
  it("has the deck's other color, for a sleeve that the picture would hide", () => expect(mat("#304070", "#b0d070")).toEqual({ showsDefault: false, color: "#b0d070" }));
  it("is black or white, when the deck's other color would hide the sleeve too", () => {
    expect(mat("#304070", "#702030")).toEqual({ showsDefault: false, color: "#ffffff" });
    expect(mat("#304070", null)).toEqual({ showsDefault: false, color: "#ffffff" });
    expect(mat("#dfc976", "#f0e0b0").color).toBe("#000000");
  });
  it("its color stands out from every sleeve", () => {
    for (const sleeve of COLORS) for (const other of COLORS) expect(contrast(sleeve, mat(sleeve, other).color)).toBeGreaterThanOrEqual(3);
  });
});
