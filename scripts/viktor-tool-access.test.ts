import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  convexAuthServerMock,
  generatedApiMock,
  generatedServerMock,
} from "./module-mocks";

const realConvexAuthServer = { ...(await import("@convex-dev/auth/server")) };

mock.module("../convex/_generated/api", () =>
  generatedApiMock({
    api: {},
    internal: {
      viktorMembership: { viktorAccountsForUser: "membership-ref" },
      viktorToolAccess: {
        authAccountsForUser: "accounts-ref",
        appSeatForUser: "seat-ref",
      },
    },
  }),
);
mock.module("../convex/_generated/server", () => generatedServerMock());
mock.module("@convex-dev/auth/server", () =>
  convexAuthServerMock(realConvexAuthServer, {
    authTables: {},
    getAuthUserId: async (ctx: { userId?: string | null }) =>
      ctx.userId ?? null,
  }),
);

const { defineSchema, defineTable } = await import("convex/server");
const { v } = await import("convex/values");

const {
  APP_SEAT_DEACTIVATED_MESSAGE,
  BILLED_TOOL_REFUSED_MESSAGE,
  appSeatFromRows,
  billedToolAccessDecision,
  billedToolAccessForUser,
  billedToolAction,
  hasAppSeats,
  makeBilledToolAction,
  schemaIndexes,
  UNSUPPORTED_SCHEMA,
  viktorUserIdsFrom,
} = await import("../convex/viktorToolAccess");

async function refusalData(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: unknown }).data;
  }
  throw new Error("expected a refusal");
}

type Account = { provider: string; providerAccountId: string };
type Handler = (
  ctx: unknown,
  args: Record<string, unknown>,
) => Promise<unknown>;

const viktor = (id: string): Account => ({
  provider: "viktor",
  providerAccountId: id,
});
const password: Account = { provider: "password", providerAccountId: "a@b.c" };
const platform: Account = {
  provider: "space_session",
  providerAccountId: "viktor:u_owner",
};

describe("billedToolAccessDecision", () => {
  test("a confirmed workspace member is admitted", () => {
    expect(
      billedToolAccessDecision([viktor("u1")], { status: "allowed" }),
    ).toEqual({ allowed: true, via: "workspace_member" });
  });

  test("platform automation is admitted without a member check", () => {
    expect(
      billedToolAccessDecision([platform], { status: "not_applicable" }),
    ).toEqual({ allowed: true, via: "platform_session" });
  });

  test("an email/password account is refused by default", () => {
    expect(
      billedToolAccessDecision([password], { status: "not_applicable" }),
    ).toMatchObject({ allowed: false });
  });

  test("an email/password account is admitted only with the opt-in", () => {
    expect(
      billedToolAccessDecision(
        [password],
        { status: "not_applicable" },
        { allowPasswordAccounts: true },
      ),
    ).toEqual({ allowed: true, via: "password_opt_in" });
  });

  test("the opt-in does not admit an account that is not a password one", () => {
    expect(
      billedToolAccessDecision(
        [viktor("u1")],
        { status: "denied", reason: "not_member" },
        { allowPasswordAccounts: true },
      ),
    ).toMatchObject({ allowed: false });
  });

  test("a removed member is refused", () => {
    expect(
      billedToolAccessDecision([viktor("u1")], {
        status: "denied",
        reason: "not_member",
      }),
    ).toEqual({ allowed: false, reason: "not_a_member:not_member" });
  });

  test("an unverifiable member check is refused (fails closed)", () => {
    expect(
      billedToolAccessDecision([viktor("u1")], {
        status: "indeterminate",
        reason: "http_503",
      }),
    ).toEqual({ allowed: false, reason: "membership_unverified:http_503" });
  });

  test("a deactivated app seat is refused even for a confirmed member", () => {
    expect(
      billedToolAccessDecision(
        [viktor("u1")],
        { status: "allowed" },
        {},
        {
          active: false,
        },
      ),
    ).toEqual({ allowed: false, reason: "app_seat_deactivated" });
  });

  test("a deactivated app seat is refused for platform automation too", () => {
    expect(
      billedToolAccessDecision(
        [platform],
        { status: "not_applicable" },
        {},
        {
          active: false,
        },
      ),
    ).toMatchObject({ allowed: false });
  });

  test("an active app seat changes nothing", () => {
    expect(
      billedToolAccessDecision(
        [viktor("u1")],
        { status: "allowed" },
        {},
        {
          active: true,
        },
      ),
    ).toEqual({ allowed: true, via: "workspace_member" });
    expect(
      billedToolAccessDecision(
        [viktor("u1")],
        { status: "denied", reason: "not_member" },
        {},
        { active: true },
      ),
    ).toMatchObject({ allowed: false });
  });

  test("only viktor accounts are sent to the member check", () => {
    expect(viktorUserIdsFrom([password, viktor("u1"), platform])).toEqual([
      "u1",
    ]);
  });
});

/** Template v31-v36's check, frozen: v37 must answer the same on Convex. */
function hasAppSeatsV36(
  tables: Record<
    string,
    { " indexes"?: () => { indexDescriptor: string; fields: string[] }[] }
  >,
): boolean {
  const table = tables.members;
  const indexes = table?.[" indexes"]?.() ?? [];
  return indexes.some(
    index =>
      index.indexDescriptor === "by_userId" && index.fields[0] === "userId",
  );
}

/** Livebase's serialised schema: `json.tables`, indexes as `{name, fields}`. */
function livebaseShape(
  tables: Record<string, { name: string; fields: string[] }[]>,
) {
  return {
    json: {
      tables: Object.fromEntries(
        Object.entries(tables).map(([name, indexes]) => [
          name,
          { validator: {}, indexes, searchIndexes: [], vectorIndexes: [] },
        ]),
      ),
      schemaValidation: true,
    },
  };
}

describe("app seats", () => {
  const members = (index: string, field: string) =>
    defineSchema({
      members: defineTable({
        userId: v.optional(v.id("users")),
        active: v.boolean(),
      }).index(index, [field]),
    });

  test("an app with a members table read by user keeps seats", () => {
    expect(hasAppSeats(members("by_userId", "userId"))).toBe(true);
  });

  test("a Space without that table or index has no seat rule", () => {
    expect(hasAppSeats(defineSchema({}))).toBe(false);
    expect(hasAppSeats(members("by_userId", "active"))).toBe(false);
    expect(hasAppSeats(members("by_user", "userId"))).toBe(false);
    expect(
      hasAppSeats(
        defineSchema({
          other: defineTable({ userId: v.string() }).index("by_userId", [
            "userId",
          ]),
        }),
      ),
    ).toBe(false);
  });

  const upstreamCases: [string, ReturnType<typeof defineSchema>][] = [
    ["no tables", defineSchema({})],
    [
      "auth-like tables only",
      defineSchema({ users: defineTable({ name: v.string() }) }),
    ],
    ["members, by_userId on userId", members("by_userId", "userId")],
    ["members, by_userId on active", members("by_userId", "active")],
    ["members, by_user on userId", members("by_user", "userId")],
    [
      "members without indexes",
      defineSchema({ members: defineTable({ userId: v.string() }) }),
    ],
    [
      "members, compound by_userId",
      defineSchema({
        members: defineTable({ userId: v.string(), active: v.boolean() }).index(
          "by_userId",
          ["userId", "active"],
        ),
      }),
    ],
    [
      "members, several indexes",
      defineSchema({
        members: defineTable({ userId: v.string(), email: v.string() })
          .index("by_email", ["email"])
          .index("by_userId", ["userId"]),
      }),
    ],
    [
      "by_userId on another table",
      defineSchema({
        other: defineTable({ userId: v.string() }).index("by_userId", [
          "userId",
        ]),
      }),
    ],
    [
      "members with search and vector indexes",
      defineSchema({
        members: defineTable({
          userId: v.string(),
          bio: v.string(),
          embedding: v.array(v.float64()),
        })
          .index("by_userId", ["userId"])
          .searchIndex("search_bio", { searchField: "bio" })
          .vectorIndex("by_embedding", {
            vectorField: "embedding",
            dimensions: 2,
          }),
      }),
    ],
  ];
  test.each(
    upstreamCases,
  )("upstream Convex answers as v36 did: %s", (_, schema) => {
    expect(hasAppSeats(schema)).toBe(
      hasAppSeatsV36(
        schema.tables as unknown as Parameters<typeof hasAppSeatsV36>[0],
      ),
    );
  });

  test("Livebase's serialised schema keeps the same seat rules", () => {
    expect(hasAppSeats(livebaseShape({}))).toBe(false);
    expect(
      hasAppSeats(
        livebaseShape({ members: [{ name: "by_userId", fields: ["userId"] }] }),
      ),
    ).toBe(true);
    expect(
      hasAppSeats(
        livebaseShape({ members: [{ name: "by_userId", fields: ["active"] }] }),
      ),
    ).toBe(false);
    expect(
      hasAppSeats(
        livebaseShape({ members: [{ name: "by_user", fields: ["userId"] }] }),
      ),
    ).toBe(false);
    expect(hasAppSeats(livebaseShape({ members: [] }))).toBe(false);
    expect(
      hasAppSeats(
        livebaseShape({ other: [{ name: "by_userId", fields: ["userId"] }] }),
      ),
    ).toBe(false);
  });

  test("a Livebase schema that also exposes Convex's tables reads the same", () => {
    const upstream = members("by_userId", "userId");
    const both = {
      ...livebaseShape({
        members: [{ name: "by_userId", fields: ["userId"] }],
      }),
    };
    Object.defineProperty(both, "tables", {
      value: upstream.tables,
      enumerable: false,
    });
    expect(hasAppSeats(both)).toBe(true);
    expect(schemaIndexes(both, "members")).toEqual(
      schemaIndexes(
        livebaseShape({ members: [{ name: "by_userId", fields: ["userId"] }] }),
        "members",
      ),
    );
  });

  test("an unknown schema shape throws instead of reading as no seats", () => {
    for (const schema of [
      undefined,
      null,
      "schema",
      {},
      { tables: null },
      { tables: [] },
      { json: {} },
      { json: { tables: "members" } },
      { tables: { members: {} } },
      { tables: { members: { " indexes": [] } } },
      { json: { tables: { members: {} } } },
      { json: { tables: { members: { indexes: {} } } } },
      { json: { tables: { members: { indexes: [null] } } } },
      { json: { tables: { members: { indexes: [{ name: "by_userId" }] } } } },
      {
        json: {
          tables: { members: { indexes: [{ name: 1, fields: ["userId"] }] } },
        },
      },
      {
        json: {
          tables: {
            members: { indexes: [{ name: "by_userId", fields: [1] }] },
          },
        },
      },
      {
        tables: {
          members: {
            " indexes": () => [{ name: "by_userId", fields: ["userId"] }],
          },
        },
      },
      { tables: { members: { " indexes": () => "by_userId" } } },
    ]) {
      expect(() => hasAppSeats(schema)).toThrow(UNSUPPORTED_SCHEMA);
    }
  });

  test("an absent table is null, not a throw, on both shapes", () => {
    expect(schemaIndexes(defineSchema({}), "members")).toBeNull();
    expect(schemaIndexes(livebaseShape({}), "members")).toBeNull();
    expect(schemaIndexes(defineSchema({}), "constructor")).toBeNull();
    expect(schemaIndexes(livebaseShape({}), "toString")).toBeNull();
  });

  test("both shapes normalise to the same index list", () => {
    expect(schemaIndexes(members("by_userId", "userId"), "members")).toEqual([
      { name: "by_userId", fields: ["userId"] },
    ]);
    expect(
      schemaIndexes(
        livebaseShape({ members: [{ name: "by_userId", fields: ["userId"] }] }),
        "members",
      ),
    ).toEqual([{ name: "by_userId", fields: ["userId"] }]);
  });

  test("rows add up to a seat: any active row keeps it", () => {
    expect(appSeatFromRows([])).toBeNull();
    expect(appSeatFromRows([{ active: false }])).toEqual({ active: false });
    expect(appSeatFromRows([{ active: false }, { active: true }])).toEqual({
      active: true,
    });
    // A Space's own members table without the flag is never read as off.
    expect(appSeatFromRows([{}])).toEqual({ active: true });
  });
});

describe("billedToolAction", () => {
  const originalFetch = globalThis.fetch;
  const env = process.env;
  let membershipCalls: string[] = [];
  let membershipAnswer: { status: number; body: unknown } = {
    status: 200,
    body: { status: "allowed" },
  };

  beforeEach(() => {
    membershipCalls = [];
    membershipAnswer = { status: 200, body: { status: "allowed" } };
    process.env = {
      ...env,
      VIKTOR_SPACES_API_URL: "https://api.example",
      VIKTOR_SPACES_PROJECT_NAME: "demo",
      VIKTOR_SPACES_PROJECT_SECRET: "secret",
    };
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      expect(String(input)).toBe(
        "https://api.example/api/viktor-spaces/membership-check",
      );
      membershipCalls.push(JSON.parse(String(init?.body)).viktor_user_id);
      return new Response(JSON.stringify(membershipAnswer.body), {
        status: membershipAnswer.status,
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = env;
  });

  function wrapped(builder: typeof billedToolAction): Handler {
    const definition = builder({
      args: {},
      handler: async (ctx: { userId: string }) => `ran for ${ctx.userId}`,
    }) as unknown as { handler: Handler };
    return definition.handler;
  }

  function ctx(
    userId: string | null,
    accounts: Account[],
    seat: { active: boolean } | null = null,
  ) {
    return {
      userId,
      runQuery: async (ref: string, args: { userId: string }) => {
        expect(args.userId).toBe(userId as string);
        if (ref === "seat-ref") return seat;
        expect(ref).toBe("accounts-ref");
        return accounts;
      },
    };
  }

  test("runs the tool for a member the backend confirms", async () => {
    const result = await wrapped(billedToolAction)(
      ctx("user_1", [viktor("u1")]),
      {},
    );
    expect(result).toBe("ran for user_1");
    expect(membershipCalls).toEqual(["u1"]);
  });

  test("refuses an email/password user without calling the tool", async () => {
    await expect(
      wrapped(billedToolAction)(ctx("user_2", [password]), {}),
    ).rejects.toThrow("limited to members of the owner's workspace");
    expect(membershipCalls).toEqual([]);
  });

  test("refuses when the member check is unreachable", async () => {
    membershipAnswer = { status: 503, body: {} };
    await expect(
      wrapped(billedToolAction)(ctx("user_1", [viktor("u1")]), {}),
    ).rejects.toThrow("limited to members");
  });

  test("refuses a signed-out caller", async () => {
    await expect(wrapped(billedToolAction)(ctx(null, []), {})).rejects.toThrow(
      "Not authenticated",
    );
  });

  test("an app that opts in lets email/password users run it", async () => {
    const result = await wrapped(
      makeBilledToolAction({ allowPasswordAccounts: true }),
    )(ctx("user_2", [password]), {});
    expect(result).toBe("ran for user_2");
  });

  test("a refusal reaches the browser as ConvexError data", async () => {
    expect(
      await refusalData(
        wrapped(billedToolAction)(ctx("user_2", [password]), {}),
      ),
    ).toEqual({ kind: "refused", message: BILLED_TOOL_REFUSED_MESSAGE });
  });

  test("a removed member is refused, not told to retry", async () => {
    membershipAnswer = {
      status: 200,
      body: { status: "denied", reason: "not_member" },
    };
    expect(
      await refusalData(
        wrapped(billedToolAction)(ctx("user_1", [viktor("u1")]), {}),
      ),
    ).toEqual({ kind: "refused", message: BILLED_TOOL_REFUSED_MESSAGE });
  });

  test("an unconfirmable member check reads as unreachable, so the client retries", async () => {
    membershipAnswer = { status: 503, body: {} };
    expect(
      await refusalData(
        wrapped(billedToolAction)(ctx("user_1", [viktor("u1")]), {}),
      ),
    ).toEqual({ kind: "unreachable", message: BILLED_TOOL_REFUSED_MESSAGE });
  });

  test("refuses a member whose app seat is deactivated, before any check or tool call", async () => {
    expect(
      await refusalData(
        wrapped(billedToolAction)(
          ctx("user_1", [viktor("u1")], { active: false }),
          {},
        ),
      ),
    ).toEqual({ kind: "refused", message: APP_SEAT_DEACTIVATED_MESSAGE });
    expect(membershipCalls).toEqual([]);
  });

  test("runs the tool for a member whose app seat is active", async () => {
    const result = await wrapped(billedToolAction)(
      ctx("user_1", [viktor("u1")], { active: true }),
      {},
    );
    expect(result).toBe("ran for user_1");
    expect(membershipCalls).toEqual(["u1"]);
  });

  test("billedToolAccessForUser checks a user who is not the caller", async () => {
    expect(
      await billedToolAccessForUser(
        ctx("user_1", [viktor("u1")]) as never,
        "user_1" as never,
      ),
    ).toEqual({ allowed: true, via: "workspace_member" });
    expect(
      await billedToolAccessForUser(
        ctx("user_2", [password]) as never,
        "user_2" as never,
      ),
    ).toMatchObject({ allowed: false });
    expect(membershipCalls).toEqual(["u1"]);
  });
});

describe("startTranscription", () => {
  const originalFetch = globalThis.fetch;
  const env = process.env;
  let calls: string[] = [];
  let member = true;

  beforeEach(() => {
    calls = [];
    member = true;
    process.env = {
      ...env,
      VIKTOR_SPACES_API_URL: "https://api.example",
      VIKTOR_SPACES_PROJECT_NAME: "demo",
      VIKTOR_SPACES_PROJECT_SECRET: "secret",
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path.endsWith("/membership-check")) {
        return Response.json(
          member
            ? { status: "allowed" }
            : { status: "denied", reason: "not_member" },
        );
      }
      return Response.json({ ticket: "t", ws_path: "/ws" });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = env;
  });

  async function start(accounts: Account[]) {
    const { startTranscription } = await import("../convex/viktorSpeech");
    const handler = (startTranscription as unknown as { handler: Handler })
      .handler;
    return handler(
      {
        userId: "user_1",
        runQuery: async (ref: string) => (ref === "seat-ref" ? null : accounts),
      },
      {},
    );
  }

  test("a password user mints no billed session", async () => {
    expect(await refusalData(start([password]))).toMatchObject({
      kind: "refused",
    });
    expect(calls).toEqual([]);
  });

  test("a removed member mints no billed session", async () => {
    member = false;
    expect(await refusalData(start([viktor("u1")]))).toMatchObject({
      kind: "refused",
    });
    expect(calls).toEqual(["/api/viktor-spaces/membership-check"]);
  });

  test("a member mints a session", async () => {
    expect(await start([viktor("u1")])).toEqual({
      url: expect.stringContaining("/ws?ticket=t"),
    });
    expect(calls).toEqual([
      "/api/viktor-spaces/membership-check",
      "/api/viktor-spaces/realtime-transcription/sessions",
    ]);
  });
});

describe("viktorTools: a deactivated member", () => {
  const originalFetch = globalThis.fetch;
  const env = process.env;
  let calls: string[] = [];

  beforeEach(() => {
    calls = [];
    process.env = {
      ...env,
      VIKTOR_SPACES_API_URL: "https://api.example",
      VIKTOR_SPACES_PROJECT_NAME: "demo",
      VIKTOR_SPACES_PROJECT_SECRET: "secret",
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path.endsWith("/membership-check")) {
        return Response.json({ status: "allowed" });
      }
      return Response.json({
        success: true,
        result: { search_response: "answer", response_text: "image" },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = env;
  });

  async function call(
    name: "generateImage" | "quickAiSearch",
    seat: { active: boolean } | null,
  ) {
    const tools = await import("../convex/viktorTools");
    const handler = (tools[name] as unknown as { handler: Handler }).handler;
    return handler(
      {
        userId: "user_1",
        runQuery: async (ref: string) =>
          ref === "seat-ref" ? seat : [viktor("u1")],
      },
      name === "generateImage" ? { prompt: "a cat" } : { query: "news" },
    );
  }

  test.each([
    "generateImage",
    "quickAiSearch",
  ] as const)("is refused on %s and nothing reaches the proxy", async name => {
    expect(await refusalData(call(name, { active: false }))).toEqual({
      kind: "refused",
      message: APP_SEAT_DEACTIVATED_MESSAGE,
    });
    expect(calls).toEqual([]);
  });

  test.each([
    "generateImage",
    "quickAiSearch",
  ] as const)("an active member still reaches the proxy on %s", async name => {
    await call(name, { active: true });
    expect(calls).toEqual([
      "/api/viktor-spaces/membership-check",
      "/api/viktor-spaces/tools/call",
    ]);
  });
});

describe("viktorTools.ts", () => {
  const source = readFileSync(
    join(import.meta.dir, "../convex/viktorTools.ts"),
    "utf8",
  );

  test.each([
    "quickAiSearch",
    "generateImage",
  ])("the template's %s wrapper is a billed-tool action", name => {
    expect(source).toContain(`export const ${name} = billedToolAction(`);
  });
});

test("loads schemas importing modules with internal and HTTP functions", async () => {
  const { default: schema } = await import("./fixtures/server-builders/schema");
  expect(schema.tables.fixture).toBeDefined();
});
