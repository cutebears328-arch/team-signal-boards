// The seat check bundled the way Livebase deploys it: Livebase's own alias
// map, Livebase's `convex/server`, the real handlers. The upstream Convex
// tests (viktor-tool-access.test.ts) cannot catch a Livebase-only shape: the
// seat check of template v31-v36 crashed only here. Skips in a Space's own
// folder; see livebase-bundle.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  importLivebaseBundle,
  livebaseAliases,
  livebaseSourceDir,
} from "./livebase-bundle";

const root = join(import.meta.dir, "..");
const source = livebaseSourceDir(root);

const ENTRY = `
  export * from "./convex/viktorToolAccess";
  export { default as schema } from "./convex/schema";
  export { functionPath } from "convex/server";
`;

const schemaWith = (members: string) => `
  import { authTables } from "@convex-dev/auth/server";
  import { defineSchema, defineTable } from "convex/server";
  import { v } from "convex/values";
  export default defineSchema({ ...authTables, ${members} });
`;

const FIXTURES: Record<string, { schema: string | undefined; seats: boolean }> =
  {
    "the template's own schema (no members table)": {
      schema: schemaWith(""),
      seats: false,
    },
    "members read by user": {
      schema: schemaWith(
        `members: defineTable({ userId: v.id("users"), active: v.boolean() })
           .index("by_userId", ["userId"]),`,
      ),
      seats: true,
    },
    "members under another index name": {
      schema: schemaWith(
        `members: defineTable({ userId: v.id("users"), active: v.boolean() })
           .index("by_user", ["userId"]),`,
      ),
      seats: false,
    },
    "by_userId on another first field": {
      schema: schemaWith(
        `members: defineTable({ userId: v.id("users"), active: v.boolean() })
           .index("by_userId", ["active", "userId"]),`,
      ),
      seats: false,
    },
  };

type App = Record<string, any>;
type Row = { active?: unknown };

/** A ctx whose db serves the given seat rows and records each read. */
function seatCtx(app: App, rows: Row[] | "no-table") {
  const reads: { table: string; index: string }[] = [];
  const ctx = {
    db: {
      query: (table: string) => {
        if (rows === "no-table") {
          throw new Error(`no ${table} table: the check must not read it`);
        }
        return {
          withIndex: (index: string, range?: (q: unknown) => unknown) => {
            reads.push({ table, index });
            range?.({ eq: () => ({}) });
            return { take: async () => rows };
          },
        };
      },
    },
    runQuery: async (ref: unknown, args: unknown) => {
      switch (app.functionPath(ref)) {
        case "viktorToolAccess:authAccountsForUser":
          return [{ provider: "viktor", providerAccountId: "u_member" }];
        case "viktorToolAccess:appSeatForUser":
          return app.appSeatForUser.handler(ctx, args);
        default:
          throw new Error(`unexpected query ${app.functionPath(ref)}`);
      }
    },
  };
  return { ctx, reads };
}

const aliases = source ? await livebaseAliases(source) : {};
const bundles = new Map<string, App>();
if (source) {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    bundles.set(
      name,
      await importLivebaseBundle(root, aliases, ENTRY, fixture.schema),
    );
  }
}

describe.skipIf(source === null)("seat check on Livebase", () => {
  const seated = bundles.get("members read by user")!;
  const seatless = bundles.get("the template's own schema (no members table)")!;

  const originalFetch = globalThis.fetch;
  const env = process.env;
  let membershipCalls = 0;
  beforeEach(() => {
    membershipCalls = 0;
    process.env = {
      ...env,
      VIKTOR_SPACES_API_URL: "https://no-network.invalid",
      VIKTOR_SPACES_PROJECT_NAME: "livebase-test",
      VIKTOR_SPACES_PROJECT_SECRET: "test-only",
    };
    globalThis.fetch = (async (input: unknown) => {
      expect(String(input)).toContain("/membership-check");
      membershipCalls += 1;
      return Response.json({ status: "allowed" });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = env;
  });

  test("the bundle really is Livebase's schema shape", () => {
    for (const app of bundles.values()) {
      expect(app.schema.json?.tables).toBeDefined();
    }
  });

  test.each(Object.keys(FIXTURES))("seat rule: %s", async name => {
    const app = bundles.get(name)!;
    const { seats } = FIXTURES[name];
    expect(app.hasAppSeats(app.schema)).toBe(seats);
    const { ctx, reads } = seatCtx(app, seats ? [] : "no-table");
    expect(await app.appSeatForUser.handler(ctx, { userId: "users:1" })).toBe(
      null,
    );
    expect(await app.seatSchemaCheck.handler(ctx, {})).toEqual({ seats });
    expect(reads.length).toBe(seats ? 2 : 0);
  });

  test("a seatless Space's billed call reaches the member check", async () => {
    const { ctx } = seatCtx(seatless, "no-table");
    expect(await seatless.billedToolAccessForUser(ctx, "users:1")).toEqual({
      allowed: true,
      via: "workspace_member",
    });
    expect(membershipCalls).toBe(1);
  });

  test("an active seat is admitted through the member check", async () => {
    const { ctx, reads } = seatCtx(seated, [{ active: true }]);
    expect(
      await seated.appSeatForUser.handler(ctx, { userId: "users:1" }),
    ).toEqual({ active: true });
    expect(await seated.billedToolAccessForUser(ctx, "users:1")).toEqual({
      allowed: true,
      via: "workspace_member",
    });
    expect(reads[0]).toEqual({ table: "members", index: "by_userId" });
  });

  test("a deactivated seat is refused before the member check", async () => {
    const { ctx } = seatCtx(seated, [{ active: false }]);
    expect(
      await seated.appSeatForUser.handler(ctx, { userId: "users:1" }),
    ).toEqual({ active: false });
    expect(await seated.billedToolAccessForUser(ctx, "users:1")).toEqual({
      allowed: false,
      reason: seated.APP_SEAT_DEACTIVATED,
    });
    expect(membershipCalls).toBe(0);
  });

  test("an unknown schema shape refuses the call, never no seats", async () => {
    const odd = await importLivebaseBundle(
      root,
      aliases,
      ENTRY,
      "export default { json: { version: 2 } };",
    );
    const { ctx } = seatCtx(odd, "no-table");
    expect(() => odd.hasAppSeats(odd.schema)).toThrow(odd.UNSUPPORTED_SCHEMA);
    await expect(
      odd.appSeatForUser.handler(ctx, { userId: "users:1" }),
    ).rejects.toThrow(odd.UNSUPPORTED_SCHEMA);
    await expect(odd.seatSchemaCheck.handler(ctx, {})).rejects.toThrow(
      odd.UNSUPPORTED_SCHEMA,
    );
    await expect(odd.billedToolAccessForUser(ctx, "users:1")).rejects.toThrow(
      odd.UNSUPPORTED_SCHEMA,
    );
    expect(membershipCalls).toBe(0);
  });

  test("upstream Convex schemas get the same answers as Livebase's", async () => {
    const upstream = await import("convex/server");
    const { v } = await import("convex/values");
    const members = (index: string, fields: string[]) =>
      upstream.defineSchema({
        members: upstream
          .defineTable({ userId: v.string(), active: v.boolean() })
          .index(index, fields),
      });
    const cases: [string, unknown][] = [
      [
        "the template's own schema (no members table)",
        upstream.defineSchema({}),
      ],
      ["members read by user", members("by_userId", ["userId"])],
      ["members under another index name", members("by_user", ["userId"])],
      [
        "by_userId on another first field",
        members("by_userId", ["active", "userId"]),
      ],
    ];
    for (const [name, schema] of cases) {
      expect([name, seated.hasAppSeats(schema)]).toEqual([
        name,
        FIXTURES[name].seats,
      ]);
    }
  });
});
