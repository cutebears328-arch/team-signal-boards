import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { FakeDb, runStore, storeCtx } from "./fixtures/convex-auth-store";
import { generatedServerMock } from "./module-mocks";

mock.module("../convex/_generated/server", () => generatedServerMock());

type CreateProvider = (config: {
  clientId: string;
  resourceId: string;
  viktorAuthBaseUrl: string;
}) => {
  userinfo: {
    request: (context: {
      tokens: { access_token?: string };
    }) => Promise<Record<string, unknown>>;
  };
  profile: (profile: never) => Record<string, unknown>;
};
type WithLookups = <T>(
  lookups: {
    bound: (viktorUserId: string) => Promise<boolean>;
    addressHeld: (email: string) => Promise<boolean>;
  },
  run: () => Promise<T>,
) => Promise<T>;
type Handler = {
  handler: (ctx: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

const { handoffAddressHeld, viktorAccountBound } = await import(
  "../convex/viktorEdgeHandoffWord"
);

const VIKTOR_EMAIL_PROVEN_CHECK_PATH =
  "/api/viktor-spaces/viktor-email-proven-check";
const LEGACY_AUTHJS = resolve(
  import.meta.dir,
  "../../legacy/src/lib/viktor-spaces-access/authjs.ts",
);
type AuthJs = {
  createViktorAuthJsProvider: unknown;
  markViktorProvenWordMounted: unknown;
  withViktorSignInLookups: unknown;
};
const variants: [string, AuthJs][] = [
  ["base", await import("../src/lib/viktor-spaces-access/authjs")],
];
if (existsSync(LEGACY_AUTHJS)) {
  variants.push(["legacy", await import(LEGACY_AUTHJS)]);
}

type ProvenRoute = "proven" | "unproven" | 404 | 429 | 503 | "unreachable";

const ADDRESS = "member@example.com";
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
let route: ProvenRoute;
let userinfo: Record<string, unknown>;
let provenChecks: Record<string, unknown>[];
let signatures = 0;

function switchTo(value: string | undefined) {
  if (value === undefined) delete process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
  else process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = value;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  process.env.VIKTOR_SPACES_API_URL = "https://api.example";
  process.env.VIKTOR_SPACES_PROJECT_NAME = "space-app";
  process.env.VIKTOR_SPACES_PROJECT_SECRET = "space-secret";
  switchTo("on");
  route = "unproven";
  provenChecks = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes(VIKTOR_EMAIL_PROVEN_CHECK_PATH)) {
      provenChecks.push(JSON.parse(String(init?.body)));
      if (route === "unreachable") throw new TypeError("fetch failed");
      if (typeof route === "number") return json({ detail: "no" }, route);
      return json({ status: route });
    }
    return json(userinfo);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

function verifiedMember(db: FakeDb): string {
  return db.seed("users", {
    email: ADDRESS,
    name: "Member",
    emailVerificationTime: 1,
  });
}

function boundMember(db: FakeDb, viktorUserId: string, email = ADDRESS) {
  const member = db.seed("users", {
    email,
    name: "Member",
    emailVerificationTime: 1,
  });
  db.seed("authAccounts", {
    userId: member,
    provider: "viktor",
    providerAccountId: viktorUserId,
  });
  return member;
}

for (const [variant, authjs] of variants) {
  (authjs.markViktorProvenWordMounted as () => void)();
  const createProvider = authjs.createViktorAuthJsProvider as CreateProvider;
  const withLookups = authjs.withViktorSignInLookups as WithLookups;
  let lookup: "space" | "none" | "throws";
  beforeEach(() => {
    lookup = "space";
  });
  const provider = () =>
    createProvider({
      clientId: "space-space_123",
      resourceId: "space_123",
      viktorAuthBaseUrl: "https://api.example",
    });

  async function signInWithViktor(
    db: FakeDb,
    viktorUserId: string,
    email: string | null = ADDRESS,
  ) {
    userinfo = {
      sub: viktorUserId,
      email,
      name: "Member",
      resource_type: "space",
      resource_id: "space_123",
      aud: "space:space_123",
    };
    const viktor = provider();
    const request = () =>
      viktor.userinfo.request({
        tokens: { access_token: "space-access-token" },
      });
    const raw =
      lookup === "none"
        ? await request()
        : await withLookups(
            {
              bound: async providerAccountId => {
                if (lookup === "throws") throw new Error("lookup failed");
                return (await (
                  viktorAccountBound as unknown as Handler
                ).handler(storeCtx(db), { providerAccountId })) as boolean;
              },
              addressHeld: async email =>
                (await (handoffAddressHeld as unknown as Handler).handler(
                  storeCtx(db),
                  { email },
                )) as boolean,
            },
            request,
          );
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
    return String(db.viktorAccount(viktorUserId)?.userId);
  }

  describe(`${variant}: Sign in with Viktor with the proven word on`, () => {
    test("a member whose address Viktor never proved does not land on the verified member's user", async () => {
      const db = new FakeDb();
      const member = verifiedMember(db);

      await expect(signInWithViktor(db, "viktor_slack_only")).rejects.toThrow();

      expect(db.writes).toBe(0);
      expect(db.viktorAccount("viktor_slack_only")).toBeUndefined();
      expect(db.user(member)).toEqual({
        _id: member,
        email: ADDRESS,
        name: "Member",
        emailVerificationTime: 1,
      });
    });

    test("an unavailable proof check fails the sign-in with nothing bound, so a retry joins", async () => {
      for (const unread of [429, 503, 404, "unreachable"] as const) {
        route = unread;
        const db = new FakeDb();
        const member = verifiedMember(db);
        await expect(signInWithViktor(db, "viktor_member")).rejects.toThrow();
        expect(db.writes).toBe(0);
        expect(db.rows("authAccounts")).toHaveLength(0);
        expect(db.rows("users")).toHaveLength(1);

        route = "proven";
        expect(await signInWithViktor(db, "viktor_member")).toBe(member);
        expect(db.rows("users")).toHaveLength(1);
      }
    });

    test("a member already bound to their Viktor account signs in when the proof check gives no answer", async () => {
      for (const unread of [
        404,
        429,
        503,
        "unreachable",
        "no-secret",
      ] as const) {
        route = unread === "no-secret" ? "proven" : unread;
        if (unread === "no-secret") {
          delete process.env.VIKTOR_SPACES_PROJECT_SECRET;
        }
        const db = new FakeDb();
        const member = boundMember(db, "viktor_member");
        expect(await signInWithViktor(db, "viktor_member")).toBe(member);
        expect(db.rows("users")).toHaveLength(1);
        expect(db.user(member)?.emailVerificationTime).toBe(1);
        process.env.VIKTOR_SPACES_PROJECT_SECRET = "space-secret";
      }
    });

    test("a spent proof budget refuses only first entries, never members already bound", async () => {
      let checks = 0;
      const answering = globalThis.fetch;
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        if (
          String(input).includes(VIKTOR_EMAIL_PROVEN_CHECK_PATH) &&
          ++checks > 30
        ) {
          return json({ detail: "too many proven checks" }, 429);
        }
        return answering(input as never, init);
      }) as unknown as typeof fetch;
      route = "proven";
      const db = new FakeDb();
      const busy = boundMember(db, "viktor_busy", "busy@example.com");
      for (let i = 0; i < 30; i++) {
        expect(
          await signInWithViktor(db, "viktor_busy", "busy@example.com"),
        ).toBe(busy);
      }
      for (let i = 0; i < 5; i++) {
        const email = `member${i}@example.com`;
        const member = boundMember(db, `viktor_${i}`, email);
        expect(await signInWithViktor(db, `viktor_${i}`, email)).toBe(member);
      }
      const member = verifiedMember(db);
      const writes = db.writes;
      await expect(signInWithViktor(db, "viktor_member")).rejects.toThrow();
      expect(db.writes).toBe(writes);
      expect(db.viktorAccount("viktor_member")).toBeUndefined();
      expect(db.user(member)?.emailVerificationTime).toBe(1);
    });

    test("without a readable account lookup a sign-in with no answer is refused", async () => {
      route = 429;
      for (const unread of ["none", "throws"] as const) {
        lookup = unread;
        const db = new FakeDb();
        boundMember(db, "viktor_member");
        const writes = db.writes;
        await expect(signInWithViktor(db, "viktor_member")).rejects.toThrow();
        expect(db.writes).toBe(writes);
      }
    });

    test("a Space without its project secret asks nothing and binds nothing", async () => {
      route = "proven";
      delete process.env.VIKTOR_SPACES_PROJECT_SECRET;
      const db = new FakeDb();
      verifiedMember(db);
      await expect(signInWithViktor(db, "viktor_member")).rejects.toThrow();
      expect(provenChecks).toHaveLength(0);
      expect(db.rows("authAccounts")).toHaveLength(0);
    });

    test("a proof check that never answers fails the sign-in instead of hanging", async () => {
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        if (String(input).includes(VIKTOR_EMAIL_PROVEN_CHECK_PATH)) {
          return await new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          });
        }
        return json(userinfo);
      }) as unknown as typeof fetch;
      const db = new FakeDb();
      verifiedMember(db);
      await expect(signInWithViktor(db, "viktor_member")).rejects.toThrow();
      expect(db.rows("authAccounts")).toHaveLength(0);
    }, 15_000);

    test("Viktor's proven word joins the verified member as today", async () => {
      route = "proven";
      const db = new FakeDb();
      const member = verifiedMember(db);
      expect(await signInWithViktor(db, "viktor_member")).toBe(member);
      expect(provenChecks.at(-1)).toEqual({
        project_name: "space-app",
        project_secret: "space-secret",
        access_token: "space-access-token",
        user_id: "viktor_member",
        email: ADDRESS,
      });
    });

    test("a member who always signs in with Viktor keeps their own user on an answered word", async () => {
      for (const word of ["unproven", "proven"] as const) {
        route = word;
        const db = new FakeDb();
        const member = verifiedMember(db);
        db.seed("authAccounts", {
          userId: member,
          provider: "viktor",
          providerAccountId: "viktor_member",
        });
        expect(await signInWithViktor(db, "viktor_member")).toBe(member);
        expect(db.user(member)?.emailVerificationTime).toBeNumber();
        expect(db.rows("users")).toHaveLength(1);
      }
    });

    test("a later proven sign-in stamps the member's own user", async () => {
      const db = new FakeDb();
      const first = await signInWithViktor(db, "viktor_member");
      expect(db.user(first)?.emailVerificationTime).toBeUndefined();

      route = "proven";
      expect(await signInWithViktor(db, "viktor_member")).toBe(first);
      expect(db.user(first)?.emailVerificationTime).toBeNumber();
    });

    test("no address, no check and no stamp", async () => {
      route = "proven";
      const db = new FakeDb();
      const userId = await signInWithViktor(db, "viktor_member", null);
      expect(provenChecks).toHaveLength(0);
      expect(db.user(userId)?.emailVerificationTime).toBeUndefined();
    });
  });

  describe(`${variant}: Sign in with Viktor with the proven word off`, () => {
    test("every value but exactly on keeps today's join by address and asks nothing", async () => {
      for (const value of [undefined, "", "true", "ON", "1", "off"]) {
        switchTo(value);
        for (const word of ["unproven", 429, "unreachable"] as const) {
          route = word;
          const db = new FakeDb();
          const member = verifiedMember(db);
          expect(await signInWithViktor(db, "viktor_other")).toBe(member);
        }
      }
      expect(provenChecks).toHaveLength(0);
    });

    test("the profile is main's mapping", () => {
      switchTo(undefined);
      expect(
        provider().profile({
          sub: "viktor_member",
          email: ADDRESS,
          name: "Member",
          resource_type: "space",
          resource_id: "space_123",
          aud: "space:space_123",
          email_proven: true,
        } as never),
      ).toEqual({ id: "viktor_member", email: ADDRESS, name: "Member" });
    });
  });
}
