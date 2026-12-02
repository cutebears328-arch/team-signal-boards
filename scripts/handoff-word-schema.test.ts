import { expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONVEX_GENERATED_STUBS } from "./fixtures/convex-generated";

const TEMPLATE = resolve(import.meta.dir, "..");
const TSC = join(TEMPLATE, "node_modules/.bin/tsc");

function usersSchema(index: string) {
  return `import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
export default defineSchema({
  ...authTables,
  users: defineTable({
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    image: v.optional(v.string()),
    isAnonymous: v.optional(v.boolean()),
  })${index},
});
`;
}

function typecheckWithUsersIndex(index: string) {
  const dir = mkdtempSync(join(tmpdir(), "handoff-word-schema-"));
  try {
    mkdirSync(join(dir, "convex/_generated"), { recursive: true });
    for (const name of ["tsconfig.json", "viktorEdgeHandoffWord.ts"]) {
      cpSync(join(TEMPLATE, "convex", name), join(dir, "convex", name));
    }
    symlinkSync(join(TEMPLATE, "node_modules"), join(dir, "node_modules"));
    for (const [name, body] of Object.entries(CONVEX_GENERATED_STUBS)) {
      writeFileSync(join(dir, "convex/_generated", name), body);
    }
    writeFileSync(join(dir, "convex/schema.ts"), usersSchema(index));
    writeFileSync(
      join(dir, "convex/typecheckProbe.ts"),
      'export const probe: number = "the typecheck ran";\n',
    );
    const run = Bun.spawnSync([TSC, "-p", "convex", "--noEmit"], { cwd: dir });
    return `${run.stdout.toString()}${run.stderr.toString()}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the hand-off word module typechecks against a users table without an email index", () => {
  expect(existsSync(TSC)).toBe(true);
  for (const index of ["", '.index("by_email", ["email"])']) {
    const output = typecheckWithUsersIndex(index);
    expect(output).toContain("typecheckProbe.ts");
    expect(output).not.toContain("viktorEdgeHandoffWord.ts");
  }
}, 240_000);
