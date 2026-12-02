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
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { httpActionGeneric, httpRouter } from "convex/server";
import { FakeDb, runStore, storeCtx } from "./fixtures/convex-auth-store";
import { generatedServerMock } from "./module-mocks";

mock.module("../convex/_generated/server", () => generatedServerMock());

type Provider = {
  userinfo: {
    request: (context: {
      tokens: { access_token?: string };
    }) => Promise<Record<string, unknown>>;
  };
  profile: (profile: never) => { id: string } & Record<string, unknown>;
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
type Variant = {
  createProvider: CreateProvider;
  mount: (http: ReturnType<typeof httpRouter>) => void;
  word: Record<string, unknown>;
  handoff: Record<string, unknown>;
};

const ADDRESS = "member@example.com";
const PROOF_PATH = "/api/viktor-spaces/viktor-email-proven-check";
const SESSION_PATH = "/api/viktor-auth/session";
const DESTINATION = "https://space.example/auth/callback";
const LEGACY = resolve(import.meta.dir, "../../legacy");
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
let proof: "proven" | "unproven" | 429;
let provenChecks = 0;
let viktorUserId: string;
let sessionWord: boolean | undefined;
let signatures = 0;

function legacyCopy(): string {
  const copy = mkdtempSync(
    join(import.meta.dir, "../node_modules/.legacy-unproven-"),
  );
  mkdirSync(join(copy, "convex/_generated"), { recursive: true });
  mkdirSync(join(copy, "src/lib/viktor-spaces-access"), { recursive: true });
  for (const name of [
    "viktorProvenWordCallback.ts",
    "viktorEdgeHandoffAuth.ts",
    "viktorEdgeHandoffWord.ts",
  ]) {
    cpSync(join(LEGACY, "convex", name), join(copy, "convex", name));
  }
  writeFileSync(
    join(copy, "convex/_generated/server.ts"),
    "const passthrough = (d: unknown) => d;\nexport const internalQuery = passthrough;\nexport const internalMutation = passthrough;\n",
  );
  mock.module(`${copy}/convex/_generated/server`, () => generatedServerMock());
  for (const name of ["authjs.ts", "constants.ts"]) {
    cpSync(
      join(LEGACY, "src/lib/viktor-spaces-access", name),
      join(copy, "src/lib/viktor-spaces-access", name),
    );
  }
  afterAll(() => rmSync(copy, { recursive: true, force: true }));
  return copy;
}

const variants: [string, () => Promise<Variant>][] = [
  [
    "base",
    async () => ({
      createProvider: (await import("../src/lib/viktor-spaces-access/authjs"))
        .createViktorAuthJsProvider as unknown as CreateProvider,
      mount: (await import("../convex/viktorAuthRedirect"))
        .addViktorAuthCallbackRoutes,
      word: await import("../convex/viktorEdgeHandoffWord"),
      handoff: await import("../convex/viktorEdgeHandoffAuth"),
    }),
  ],
];
if (existsSync(LEGACY)) {
  const copy = legacyCopy();
  variants.push([
    "legacy",
    async () => ({
      createProvider: (
        await import(`${copy}/src/lib/viktor-spaces-access/authjs.ts`)
      ).createViktorAuthJsProvider as CreateProvider,
      mount: (await import(`${copy}/convex/viktorProvenWordCallback.ts`))
        .addViktorProvenWordCallback,
      word: await import(`${copy}/convex/viktorEdgeHandoffWord.ts`),
      handoff: await import(`${copy}/convex/viktorEdgeHandoffAuth.ts`),
    }),
  ]);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  delete process.env.SITE_URL;
  process.env.VIKTOR_AUTH_RESOURCE_ID = "space_123";
  process.env.VIKTOR_SPACES_API_URL = "https://api.example";
  process.env.VIKTOR_SPACES_PROJECT_NAME = "space-app";
  process.env.VIKTOR_SPACES_PROJECT_SECRET = "space-secret";
  process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = "on";
  proof = "unproven";
  provenChecks = 0;
  sessionWord = false;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes(PROOF_PATH)) {
      provenChecks += 1;
      return typeof proof === "number"
        ? json({ detail: "no" }, proof)
        : json({ status: proof });
    }
    if (url.includes(SESSION_PATH)) {
      return json({
        status: "allowed",
        user: {
          id: viktorUserId,
          email: ADDRESS,
          display_name: "Member",
          ...(sessionWord === undefined ? {} : { email_proven: sessionWord }),
        },
        resource: {
          resource_type: "space",
          resource_id: "space_123",
          audience: "space:space_123",
          claims: { edge_handoff: true },
        },
      });
    }
    return json({
      sub: viktorUserId,
      email: ADDRESS,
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

function spaceCtx(db: FakeDb, variant: Variant, unreadable = false) {
  const run = (name: string, args: Record<string, unknown>) =>
    (variant.word[name] as Handler).handler(storeCtx(db), args);
  return {
    runQuery: async (ref: unknown, args: Record<string, unknown>) => {
      if (ref === "viktorEdgeHandoffWord:viktorAccountBound") {
        return run("viktorAccountBound", args);
      }
      if (ref === "viktorEdgeHandoffWord:handoffAddressHeld") {
        if (unreadable) throw new Error("no email index");
        return run("handoffAddressHeld", args);
      }
      throw new Error(`unexpected query ${String(ref)}`);
    },
    runMutation: async (ref: unknown, args: Record<string, unknown>) => {
      if (ref === "auth:store") {
        return runStore(db, args.args as Record<string, unknown>);
      }
      if (ref === "viktorEdgeHandoffWord:restampProvenHandoffUser") {
        return (variant.word.restampProvenHandoffUser as Handler).handler(
          storeCtx(db),
          args,
        );
      }
      throw new Error(`unexpected mutation ${String(ref)}`);
    },
  };
}

function routes(variant: Variant, db: FakeDb) {
  const http = httpRouter();
  const stock = httpActionGeneric(async () => {
    try {
      const viktor = variant.createProvider({
        clientId: "space-space_123",
        resourceId: "space_123",
        viktorAuthBaseUrl: "https://api.example",
      });
      const raw = await viktor.userinfo.request({
        tokens: { access_token: "space-access-token" },
      });
      const { id, ...profile } = viktor.profile(raw as never);
      const signature = `sig-${++signatures}`;
      db.seed("authVerifiers", { signature });
      await runStore(db, {
        type: "userOAuth",
        provider: "viktor",
        providerAccountId: id,
        profile,
        signature,
      });
      return new Response(null, {
        status: 302,
        headers: { Location: `${DESTINATION}?code=granted` },
      });
    } catch {
      return Response.redirect(DESTINATION);
    }
  });
  for (const method of ["GET", "POST"] as const) {
    http.route({ pathPrefix: "/api/auth/callback/", method, handler: stock });
  }
  variant.mount(http);
  return http;
}

async function signInWithViktor(
  variant: Variant,
  db: FakeDb,
  who: string,
  unreadable = false,
) {
  viktorUserId = who;
  const match = routes(variant, db).lookup("/api/auth/callback/viktor", "GET");
  const response = await (
    match![0] as unknown as { _handler: Callback }
  )._handler(
    spaceCtx(db, variant, unreadable),
    new Request("https://one.convex.site/api/auth/callback/viktor"),
  );
  return new URL(response.headers.get("Location") ?? "");
}

async function handOff(variant: Variant, db: FakeDb, who: string) {
  viktorUserId = who;
  const options = (
    variant.handoff.ViktorEdgeHandoffCredentials as {
      options: {
        authorize: (
          params: Record<string, unknown>,
          ctx: unknown,
        ) => Promise<{ userId: string }>;
      };
    }
  ).options;
  return options.authorize(
    { session_token: "HANDOFFtoken0123456789" },
    spaceCtx(db, variant),
  );
}

function earlierUser(db: FakeDb, verified: boolean): string {
  return db.seed("users", {
    email: ADDRESS,
    name: "Member",
    ...(verified ? { emailVerificationTime: 1 } : {}),
  });
}

function expectRefusedUnwritten(db: FakeDb, landed: URL, users: number) {
  expect(landed.searchParams.has("code")).toBe(false);
  expect(db.writes).toBe(0);
  expect(db.rows("users")).toHaveLength(users);
  expect(db.rows("authAccounts")).toHaveLength(0);
}

for (const [name, load] of variants) {
  describe(`${name}: an unproven first Sign in with Viktor beside an earlier user`, () => {
    test("a Slack-only member is refused with the way through, beside a verified user or an invite row, and nothing is written", async () => {
      const variant = await load();
      for (const verified of [true, false]) {
        const db = new FakeDb();
        earlierUser(db, verified);
        const landed = await signInWithViktor(variant, db, "viktor_slack_only");
        expectRefusedUnwritten(db, landed, 1);
        expect(landed.searchParams.get("viktor_sign_in")).toBe("unproven");
        expect(landed.origin + landed.pathname).toBe(DESTINATION);
      }
    });

    test("after a refused hand-off, the Sign in with Viktor fallback is refused too and no second user exists", async () => {
      const variant = await load();
      const db = new FakeDb();
      earlierUser(db, true);
      await expect(handOff(variant, db, "viktor_slack_only")).rejects.toThrow();
      const landed = await signInWithViktor(variant, db, "viktor_slack_only");
      expectRefusedUnwritten(db, landed, 1);
    });

    test("an address lookup that cannot be read refuses without writing and without the confirm words", async () => {
      const variant = await load();
      const db = new FakeDb();
      const landed = await signInWithViktor(
        variant,
        db,
        "viktor_slack_only",
        true,
      );
      expectRefusedUnwritten(db, landed, 0);
      expect(landed.searchParams.has("viktor_sign_in")).toBe(false);
    });

    test("with no earlier user at the address an unproven member gets their own unverified user", async () => {
      const variant = await load();
      const db = new FakeDb();
      const landed = await signInWithViktor(variant, db, "viktor_slack_only");
      expect(landed.searchParams.get("code")).toBe("granted");
      const account = db.viktorAccount("viktor_slack_only");
      expect(db.rows("users")).toHaveLength(1);
      expect(
        db.user(String(account?.userId))?.emailVerificationTime,
      ).toBeUndefined();
    });

    test("a member who always signs in with Viktor signs in on an unproven word", async () => {
      const variant = await load();
      const db = new FakeDb();
      const member = earlierUser(db, true);
      db.seed("authAccounts", {
        userId: member,
        provider: "viktor",
        providerAccountId: "viktor_member",
      });
      const landed = await signInWithViktor(variant, db, "viktor_member");
      expect(landed.searchParams.get("code")).toBe("granted");
      expect(db.rows("users")).toHaveLength(1);
      expect(db.viktorAccount("viktor_member")?.userId).toBe(member);
    });

    test("a builder whose address Viktor proved joins their earlier user", async () => {
      const variant = await load();
      proof = "proven";
      const db = new FakeDb();
      const builder = earlierUser(db, true);
      const landed = await signInWithViktor(variant, db, "viktor_builder");
      expect(landed.searchParams.get("code")).toBe("granted");
      expect(db.viktorAccount("viktor_builder")?.userId).toBe(builder);
      expect(db.rows("users")).toHaveLength(1);
    });

    test("with the switch not exactly on, the sign-in is main's join by address and asks nothing", async () => {
      const variant = await load();
      for (const value of ["off", "ON", ""]) {
        process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = value;
        const db = new FakeDb();
        const member = earlierUser(db, true);
        const landed = await signInWithViktor(variant, db, "viktor_other");
        expect(landed.searchParams.get("code")).toBe("granted");
        expect(landed.searchParams.has("viktor_sign_in")).toBe(false);
        expect(db.viktorAccount("viktor_other")?.userId).toBe(member);
      }
      expect(provenChecks).toBe(0);
    });
  });
}
