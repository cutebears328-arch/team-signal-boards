import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { httpActionGeneric, httpRouter, queryGeneric } from "convex/server";
import { FakeDb, storeCtx } from "./fixtures/convex-auth-store";
import { generatedServerMock } from "./module-mocks";

mock.module("../convex/_generated/server", () =>
  generatedServerMock({ query: queryGeneric }),
);

type ProvenRoute = "proven" | 429;
type Provider = {
  userinfo: {
    request: (context: {
      tokens: { access_token?: string };
    }) => Promise<Record<string, unknown>>;
  };
};
type CreateProvider = (config: {
  clientId: string;
  resourceId: string;
  viktorAuthBaseUrl: string;
}) => Provider;
type Handler = {
  handler: (ctx: unknown, args: Record<string, unknown>) => Promise<unknown>;
};
type Callback = (ctx: unknown, request: Request) => Promise<Response>;

const PROOF_PATH = "/api/viktor-spaces/viktor-email-proven-check";
const CALLBACK_URL = "https://one.convex.site/api/auth/callback/viktor";
const LEGACY = resolve(import.meta.dir, "../../legacy");
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
let route: ProvenRoute;
let viktorUserId: string;

const { viktorAccountBound } = await import("../convex/viktorEdgeHandoffWord");

beforeEach(() => {
  delete process.env.SITE_URL;
  process.env.VIKTOR_SPACES_API_URL = "https://api.example";
  process.env.VIKTOR_SPACES_PROJECT_NAME = "space-app";
  process.env.VIKTOR_SPACES_PROJECT_SECRET = "space-secret";
  process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = "on";
  route = 429;
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).includes(PROOF_PATH)) {
      if (typeof route === "number") {
        return Response.json({ detail: "no" }, { status: route });
      }
      return Response.json({ status: route });
    }
    return Response.json({
      sub: viktorUserId,
      email: "member@example.com",
      name: "Member",
      resource_type: "space",
      resource_id: "space_123",
      aud: "space:space_123",
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

function stockRoutes(createProvider: CreateProvider) {
  const http = httpRouter();
  const stock = httpActionGeneric(async () => {
    try {
      await createProvider({
        clientId: "space-space_123",
        resourceId: "space_123",
        viktorAuthBaseUrl: "https://api.example",
      }).userinfo.request({ tokens: { access_token: "space-access-token" } });
      return new Response("signed in");
    } catch {
      return new Response("refused", { status: 400 });
    }
  });
  for (const method of ["GET", "POST"] as const) {
    http.route({ pathPrefix: "/api/auth/callback/", method, handler: stock });
  }
  return http;
}

function space(db: FakeDb) {
  const queries: unknown[] = [];
  return {
    queries,
    ctx: {
      runQuery: async (ref: unknown, args: Record<string, unknown>) => {
        queries.push(ref);
        return (viktorAccountBound as unknown as Handler).handler(
          storeCtx(db),
          args,
        );
      },
    },
  };
}

async function callback(
  http: ReturnType<typeof httpRouter>,
  db: FakeDb,
  method: "GET" | "POST",
) {
  const match = http.lookup("/api/auth/callback/viktor", method);
  expect(match?.[2]).toBe("/api/auth/callback/viktor");
  const { ctx, queries } = space(db);
  const response = await (
    match![0] as unknown as { _handler: Callback }
  )._handler(ctx, new Request(CALLBACK_URL, { method }));
  return { status: response.status, queries };
}

function memberBoundTo(db: FakeDb, id: string) {
  const member = db.seed("users", {
    email: "member@example.com",
    emailVerificationTime: 1,
  });
  db.seed("authAccounts", {
    userId: member,
    provider: "viktor",
    providerAccountId: id,
  });
}

function legacyCopy() {
  const copy = mkdtempSync(
    join(import.meta.dir, "../node_modules/.legacy-callback-"),
  );
  mkdirSync(join(copy, "convex"));
  mkdirSync(join(copy, "src/lib/viktor-spaces-access"), { recursive: true });
  cpSync(
    join(LEGACY, "convex/viktorProvenWordCallback.ts"),
    join(copy, "convex/viktorProvenWordCallback.ts"),
  );
  for (const name of ["authjs.ts", "constants.ts"]) {
    cpSync(
      join(LEGACY, "src/lib/viktor-spaces-access", name),
      join(copy, "src/lib/viktor-spaces-access", name),
    );
  }
  afterAll(() => rmSync(copy, { recursive: true, force: true }));
  return copy;
}

const variants: [
  string,
  () => Promise<
    [CreateProvider, (http: ReturnType<typeof httpRouter>) => void]
  >,
][] = [
  [
    "base",
    async () => [
      (await import("../src/lib/viktor-spaces-access/authjs"))
        .createViktorAuthJsProvider as unknown as CreateProvider,
      (await import("../convex/viktorAuthRedirect"))
        .addViktorAuthCallbackRoutes,
    ],
  ],
];
if (existsSync(LEGACY)) {
  const copy = legacyCopy();
  variants.push([
    "legacy",
    async () => [
      (await import(`${copy}/src/lib/viktor-spaces-access/authjs.ts`))
        .createViktorAuthJsProvider as CreateProvider,
      (await import(`${copy}/convex/viktorProvenWordCallback.ts`))
        .addViktorProvenWordCallback,
    ],
  ]);
}

for (const [variant, load] of variants) {
  describe(`${variant}: the Viktor callback route reads who is already bound`, () => {
    test.each([
      "GET",
      "POST",
    ] as const)("%s: with no proof answer a bound member signs in and a first entry is refused", async method => {
      const [createProvider, wrap] = await load();
      const http = stockRoutes(createProvider);
      wrap(http);
      const db = new FakeDb();
      memberBoundTo(db, "viktor_member");

      viktorUserId = "viktor_member";
      const bound = await callback(http, db, method);
      expect(bound.status).toBe(200);
      expect(bound.queries).toEqual([
        "viktorEdgeHandoffWord:viktorAccountBound",
      ]);

      viktorUserId = "viktor_stranger";
      expect((await callback(http, db, method)).status).toBe(400);
    });

    test("with the switch off the route reads nothing and the stock callback runs", async () => {
      const [createProvider, wrap] = await load();
      process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = "off";
      const http = stockRoutes(createProvider);
      wrap(http);
      viktorUserId = "viktor_stranger";
      const result = await callback(http, new FakeDb(), "GET");
      expect(result.status).toBe(200);
      expect(result.queries).toEqual([]);
    });
  });
}

if (existsSync(LEGACY)) {
  test("legacy: the Space's http router mounts the bound-account read", () => {
    const http = readFileSync(join(LEGACY, "convex/http.ts"), "utf8");
    expect(http).toContain(
      "auth.addHttpRoutes(http);\naddViktorProvenWordCallback(http);",
    );
  });
}
