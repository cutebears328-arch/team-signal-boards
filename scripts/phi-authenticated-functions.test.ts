/**
 * Unit tests for the PHI authenticated-functions deploy check
 * (scripts/check-phi-authenticated-functions.ts): raw `query` / `mutation` /
 * `action` registrations from "./_generated/server" are flagged, code using
 * the template's authenticated builders from "./functions" passes.
 *
 * Run with: bun test scripts/phi-authenticated-functions.test.ts
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALLOWED_ROOT_MODULES,
  appAccessMode,
  checkConvexDir,
  findRawRegistrations,
  isAllowedRootModule,
  SHOWN_VIOLATIONS,
  violationCheckName,
  violationLine,
  violationLines,
} from "./check-phi-authenticated-functions";

describe("findRawRegistrations", () => {
  test("flags a raw query registration from ./_generated/server", () => {
    const violations = findRawRegistrations(`
      import { query } from "./_generated/server";
      export const listRecords = query({
        args: {},
        handler: async ctx => ctx.db.query("records").collect(),
      });
    `);
    expect(violations).toEqual([
      { registrar: "query", localName: "query", line: 3 },
    ]);
  });

  test("passes code using the authenticated builders from ./functions", () => {
    const violations = findRawRegistrations(`
      import { v } from "convex/values";
      import {
        authenticatedAction,
        authenticatedMutation,
        authenticatedQuery,
      } from "./functions";
      export const listRecords = authenticatedQuery({
        args: {},
        handler: async ctx => ctx.db.query("records").collect(),
      });
      export const addRecord = authenticatedMutation({
        args: { title: v.string() },
        handler: async (ctx, args) => ctx.db.insert("records", args),
      });
      export const syncRecords = authenticatedAction({
        args: {},
        handler: async () => {},
      });
    `);
    expect(violations).toEqual([]);
  });

  test("flags mutation and action registrations too", () => {
    const violations = findRawRegistrations(`
      import { action, mutation } from "./_generated/server";
      export const addRecord = mutation({ handler: async () => {} });
      export const syncRecords = action({ handler: async () => {} });
    `);
    expect(violations.map(v => v.registrar)).toEqual(["mutation", "action"]);
  });

  test("flags aliased imports", () => {
    const violations = findRawRegistrations(`
      import { query as rawQuery } from "./_generated/server";
      export const listRecords = rawQuery({ handler: async () => {} });
    `);
    expect(violations).toEqual([
      { registrar: "query", localName: "rawQuery", line: 3 },
    ]);
  });

  test("flags namespace-import registrations", () => {
    const violations = findRawRegistrations(`
      import * as server from "./_generated/server";
      export const listRecords = server.query({ handler: async () => {} });
    `);
    expect(violations).toEqual([
      { registrar: "query", localName: "server.query", line: 3 },
    ]);
  });

  test("flags imports from ../_generated/server in subdirectory files", () => {
    const violations = findRawRegistrations(`
      import { query } from "../_generated/server";
      export const listRecords = query({ handler: async () => {} });
    `);
    expect(violations.map(v => v.registrar)).toEqual(["query"]);
  });

  test("does not flag internal builders", () => {
    const violations = findRawRegistrations(`
      import {
        internalAction,
        internalMutation,
        internalQuery,
      } from "./_generated/server";
      export const backfill = internalMutation({ handler: async () => {} });
      export const audit = internalQuery({ handler: async () => {} });
      export const sweep = internalAction({ handler: async () => {} });
    `);
    expect(violations).toEqual([]);
  });

  test("does not flag `query` imported from other modules", () => {
    const violations = findRawRegistrations(`
      import { query } from "./myHelpers";
      export const listRecords = query({ handler: async () => {} });
    `);
    expect(violations).toEqual([]);
  });
});

describe("isAllowedRootModule", () => {
  // Pinned: the template's audited root plumbing, and nothing else.
  test("allows exactly the template's own root modules", () => {
    expect([...ALLOWED_ROOT_MODULES].sort()).toEqual([
      "auth.ts",
      "functions.ts",
      "http.ts",
    ]);
    for (const name of ALLOWED_ROOT_MODULES) {
      expect(isAllowedRootModule(name)).toBe(true);
    }
  });

  test("does not allow the same names in subdirectories", () => {
    expect(isAllowedRootModule(join("records", "functions.ts"))).toBe(false);
    expect(isAllowedRootModule(join("records", "auth.ts"))).toBe(false);
    expect(isAllowedRootModule("records.ts")).toBe(false);
  });
});

describe("checkConvexDir", () => {
  test("reports raw registrations outside allowlisted root modules", () => {
    const convexDir = mkdtempSync(join(tmpdir(), "phi-fn-check-"));
    writeFileSync(
      join(convexDir, "functions.ts"),
      `import { query } from "./_generated/server";
       export const whoami = query({ handler: async () => null });`,
    );
    writeFileSync(
      join(convexDir, "records.ts"),
      `import { query } from "./_generated/server";
       export const listRecords = query({ handler: async () => {} });`,
    );
    writeFileSync(
      join(convexDir, "clean.ts"),
      `import { authenticatedQuery } from "./functions";
       export const listClean = authenticatedQuery({ handler: async () => {} });`,
    );
    mkdirSync(join(convexDir, "_generated"));
    writeFileSync(
      join(convexDir, "_generated", "server.ts"),
      `import { query } from "./raw";
       export const ignored = query({});`,
    );
    const violations = checkConvexDir(convexDir);
    expect(violations).toEqual([
      { registrar: "query", localName: "query", line: 2, file: "records.ts" },
    ]);
  });
});

const projectRoot = join(import.meta.dir, "..");
const appViolations = checkConvexDir(join(projectRoot, "convex"));
const accessMode = appAccessMode(projectRoot);

describe("app Convex functions in convex/ require a signed-in user", () => {
  test(violationCheckName(appViolations, accessMode), () => {
    expect(violationLines(appViolations, accessMode)).toEqual([]);
  });
});

describe("what a failing convex/ check prints", () => {
  const violation = {
    registrar: "query",
    localName: "query",
    line: 5,
    file: "entries.ts",
  };

  test("clean source prints nothing and keeps a passing name", () => {
    expect(violationLines([])).toEqual([]);
    expect(violationCheckName([])).not.toMatch(/:\d+ /);
  });

  test("one violation names its file, line, builder and the fix", () => {
    const lines = violationLines([violation]);
    expect(lines).toHaveLength(1);
    for (const part of [
      "convex/entries.ts:5",
      "`query`",
      "authenticatedQuery",
    ]) {
      expect(lines[0]).toContain(part);
    }
    expect(violationCheckName([violation])).toBe(lines[0]);
  });

  test("an authenticated Space is told the builder and what it does signed out", () => {
    const [line] = violationLines([violation], "authenticated");
    expect(line).toContain("authenticatedQuery");
    expect(line).toContain("Not authenticated");
    expect(line).not.toContain("keep `query`");
  });

  test("a public Space is told to keep the raw builder", () => {
    const lines = violationLines([violation], "public");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("convex/entries.ts:5");
    expect(lines[0]).toContain("keep `query`");
    expect(lines[0]).toContain("no passing form");
    expect(violationCheckName([violation], "public")).toBe(lines[0]);
    expect(violationLines([], "public")).toEqual([]);
  });

  test("a missing or unreadable viktor.space.json reads as authenticated", () => {
    const root = mkdtempSync(join(tmpdir(), "phi-fn-mode-"));
    expect(appAccessMode(root)).toBe("authenticated");
    writeFileSync(join(root, "viktor.space.json"), "{ not json");
    expect(appAccessMode(root)).toBe("authenticated");
    writeFileSync(
      join(root, "viktor.space.json"),
      JSON.stringify({ auth: { mode: "public" } }),
    );
    expect(appAccessMode(root)).toBe("public");
  });

  test("the deploy check keeps its PHI wording", () => {
    expect(violationLine(violation, "On PHI deployments use")).toContain(
      "On PHI deployments use authenticatedQuery",
    );
  });

  test("many violations print the first few and a count", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      ...violation,
      line: i + 1,
    }));
    const lines = violationLines(many);
    expect(lines).toHaveLength(SHOWN_VIOLATIONS + 1);
    expect(lines[0]).toContain("convex/entries.ts:1 ");
    expect(lines.at(-1)).toContain(`${200 - SHOWN_VIOLATIONS} more`);
    expect(violationCheckName(many)).toBe(`${lines[0]} (1 of 200)`);
  });

  test("a fixture convex/ dir passes or fails the same as before", () => {
    const convexDir = mkdtempSync(join(tmpdir(), "phi-fn-lines-"));
    writeFileSync(
      join(convexDir, "clean.ts"),
      `import { authenticatedQuery } from "./functions";
       export const listClean = authenticatedQuery({ handler: async () => {} });`,
    );
    expect(violationLines(checkConvexDir(convexDir))).toEqual([]);
    writeFileSync(
      join(convexDir, "records.ts"),
      `import { query } from "./_generated/server";
       export const listRecords = query({ handler: async () => {} });`,
    );
    const lines = violationLines(checkConvexDir(convexDir));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("convex/records.ts:2");
  });
});
