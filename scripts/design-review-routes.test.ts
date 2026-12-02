import { describe, expect, test } from "bun:test";
import { landedOnRoute } from "./design-review-routes";

describe("landedOnRoute", () => {
  test("same path, no query", () => {
    expect(landedOnRoute("/dashboard", "http://x/dashboard")).toBe(true);
  });
  test("query params the route names must survive", () => {
    expect(
      landedOnRoute(
        "/dashboard?view=deals",
        "http://x/dashboard?view=deals&record=1",
      ),
    ).toBe(true);
    expect(landedOnRoute("/dashboard?view=deals", "http://x/dashboard")).toBe(
      false,
    );
    expect(
      landedOnRoute("/dashboard?view=deals", "http://x/dashboard?view=board"),
    ).toBe(false);
  });
  test("a different path fails", () => {
    expect(landedOnRoute("/settings", "http://x/")).toBe(false);
  });
});
