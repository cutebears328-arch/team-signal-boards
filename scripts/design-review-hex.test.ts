import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  exemptSourceFiles,
  hexCheckName,
  hexColorFindings,
  hexFindingLines,
  SHOWN_HEX_FINDINGS,
} from "./design-review-hex";

const projectRoot = join(import.meta.dir, "..");

const exempt = exemptSourceFiles(
  readFileSync(join(projectRoot, "viktor.template.json"), "utf8"),
);
const appFindings = readdirSync(join(projectRoot, "src"), { recursive: true })
  .map(entry => `src/${String(entry)}`)
  .filter(file => /\.(tsx?|css)$/.test(file) && !exempt.has(file))
  .flatMap(file =>
    hexColorFindings(file, readFileSync(join(projectRoot, file), "utf8")),
  );

describe("app code in src/ takes colours from src/index.css tokens", () => {
  test(hexCheckName(appFindings), () => {
    expect(exempt.has("src/components/ViktorSpacePreviewBadge.tsx")).toBe(true);
    expect(hexFindingLines(appFindings)).toEqual([]);
  });
});

test("app code with a hardcoded color is still flagged", () => {
  expect(
    hexColorFindings(
      "src/pages/Home.tsx",
      'const x = 1;\n<div className="bg-[#1B182A]" />',
    ),
  ).toEqual([{ file: "src/pages/Home.tsx", line: 2, match: "#1B182A" }]);
});

test("comment lines are skipped", () => {
  expect(hexColorFindings("src/a.ts", "  // brand blue #150079")).toEqual([]);
});

test("a missing template manifest exempts only the token file", () => {
  expect([...exemptSourceFiles(null)]).toEqual(["src/index.css"]);
});

describe("what a failing token check prints", () => {
  const finding = { file: "src/pages/Home.tsx", line: 2, match: "#1B182A" };

  test("clean source prints nothing and keeps a passing name", () => {
    expect(hexFindingLines([])).toEqual([]);
    expect(hexCheckName([])).not.toMatch(/:\d+ /);
  });

  test("one finding names its file, line, colour and the fix", () => {
    const lines = hexFindingLines([finding]);
    expect(lines).toHaveLength(1);
    for (const part of ["src/pages/Home.tsx:2", "#1B182A", "src/index.css"]) {
      expect(lines[0]).toContain(part);
    }
    expect(hexCheckName([finding])).toBe(lines[0]);
  });

  test("many findings print the first few and a count", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      ...finding,
      line: i + 1,
    }));
    const lines = hexFindingLines(many);
    expect(lines).toHaveLength(SHOWN_HEX_FINDINGS + 1);
    expect(lines[0]).toContain("src/pages/Home.tsx:1 ");
    expect(lines.at(-1)).toContain(`${200 - SHOWN_HEX_FINDINGS} more`);
    expect(hexCheckName(many)).toBe(`${lines[0]} (1 of 200)`);
  });
});
