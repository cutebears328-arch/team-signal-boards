// Template runtime code must not read a schema object's internals directly:
// upstream Convex keeps `tables` with a `" indexes"()` reader, Livebase keeps
// only `json.tables`, and code written against one shape breaks on the other
// (the seat check of template v31-v36 crashed on every Livebase Space). Read
// indexes through `schemaIndexes` in convex/viktorToolAccess.ts instead.
// Runs on the template tree in the zeta repo; skips in a Space's own folder.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const base = join(import.meta.dir, "..");
const tree = resolve(base, "..");
const inRepo =
  resolve(base).endsWith(["templates", "viktor-spaces", "base"].join(sep)) &&
  existsSync(join(tree, "kit"));
if (!inRepo && process.env.VIKTOR_SPACES_TEMPLATE_CI === "1") {
  throw new Error(`Viktor Spaces template tree not found beside ${base}`);
}

/** Files that read schema internals on purpose, each handling both shapes. */
const ALLOWED = new Set([
  "base/convex/viktorToolAccess.ts", // schemaIndexes, the shared helper
  "kit/core/convex/kit/trash.ts", // tablesOf (kit undo); moves onto it later
  "kit/core/convex/kit/entities.ts", // checkRegistry, test time only
]);

const PATTERNS = [/" indexes"/, /\bschema\??\.tables\b/, /\bjson\??\.tables\b/];
const SKIP_DIRS = new Set([
  "node_modules",
  "_generated",
  "dist",
  ".git",
  ".convex",
]);
const SOURCE = /\.(ts|tsx|js|mjs)(\.template)?$/;

function* runtimeFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* runtimeFiles(path);
    else if (SOURCE.test(name) && !/\.test\./.test(name)) {
      const rel = relative(tree, path).split(sep).join("/");
      // Backend code only: what Convex or Livebase runs.
      if (rel.split("/").includes("convex")) yield rel;
    }
  }
}

describe.skipIf(!inRepo)("schema internals", () => {
  test("only the shared helper and the kit's copies read them", () => {
    const offenders = [...runtimeFiles(tree)].filter(
      rel =>
        !ALLOWED.has(rel) &&
        PATTERNS.some(p => p.test(readFileSync(join(tree, rel), "utf8"))),
    );
    expect(offenders).toEqual([]);
  });

  test("every allowed file still exists and still reads them", () => {
    for (const rel of ALLOWED) {
      const text = readFileSync(join(tree, rel), "utf8");
      expect([rel, PATTERNS.some(p => p.test(text))]).toEqual([rel, true]);
    }
  });

  test("the check catches the v36 seat-check read", () => {
    const v36 =
      "if (!hasAppSeats(schema.tables as unknown as SchemaTables)) return null;";
    expect(PATTERNS.some(p => p.test(v36))).toBe(true);
  });
});
