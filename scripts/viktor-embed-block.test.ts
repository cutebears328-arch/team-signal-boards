import { describe, expect, test } from "bun:test";
import {
  blockTarget,
  headingMatches,
  normalizedText,
} from "../src/lib/viktor-embed/block";

describe("block mode target", () => {
  test("reads the block id and the anchor from the frame URL", () => {
    expect(
      blockTarget("?viktor-block=cash-today&viktor-anchor=Cash%20today"),
    ).toEqual({
      id: "cash-today",
      anchor: "Cash today",
    });
    expect(blockTarget("?viktor-anchor=+Run++rate+")).toEqual({
      id: null,
      anchor: "Run rate",
    });
  });

  test("asks for nothing without either, and never takes an id that is not one", () => {
    expect(blockTarget("")).toBeNull();
    expect(blockTarget("?tab=2")).toBeNull();
    expect(blockTarget('?viktor-block="]%20body%20[x')).toBeNull();
    expect(blockTarget(`?viktor-block=${"a".repeat(65)}`)).toBeNull();
  });

  test("matches a heading regardless of case and spacing", () => {
    expect(headingMatches("  Cash\n today ", "cash today")).toBe(true);
    expect(headingMatches("Cash today (beta)", "Cash today")).toBe(false);
    expect(normalizedText(" a \t b ")).toBe("a b");
  });
});
