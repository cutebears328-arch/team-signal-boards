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
import { FakeDb, runStore, storeCtx } from "./fixtures/convex-auth-store";
import { generatedServerMock } from "./module-mocks";

mock.module("../convex/_generated/server", () => generatedServerMock());

const LEGACY_CONVEX = resolve(import.meta.dir, "../../legacy/convex");
const variantDirs: [string, string][] = [
  ["base", resolve(import.meta.dir, "../convex")],
];
if (existsSync(LEGACY_CONVEX)) {
  const copy = mkdtempSync(
    join(import.meta.dir, "../node_modules/.legacy-handoff-"),
  );
  for (const name of ["viktorEdgeHandoffAuth.ts", "viktorEdgeHandoffWord.ts"]) {
    cpSync(join(LEGACY_CONVEX, name), join(copy, name));
  }
  mkdirSync(join(copy, "_generated"));
  writeFileSync(
    join(copy, "_generated/server.ts"),
    "const passthrough = (d: unknown) => d;\nexport const internalQuery = passthrough;\nexport const internalMutation = passthrough;\n",
  );
  mock.module(`${copy}/_generated/server`, () => generatedServerMock());
  variantDirs.push(["legacy", copy]);
  afterAll(() => rmSync(copy, { recursive: true, force: true }));
}
let variantDir = variantDirs[0][1];

type Handler = {
  handler: (ctx: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

function spaceCtx(db: FakeDb) {
  const word = () => import(`${variantDir}/viktorEdgeHandoffWord.ts`);
  return {
    runMutation: async (ref: unknown, args: Record<string, unknown>) => {
      if (ref === "auth:store") {
        return runStore(db, args.args as Record<string, unknown>);
      }
      if (ref === "viktorEdgeHandoffWord:restampProvenHandoffUser") {
        const { restampProvenHandoffUser } = await word();
        return (restampProvenHandoffUser as unknown as Handler).handler(
          storeCtx(db),
          args,
        );
      }
      throw new Error(`unexpected mutation ${String(ref)}`);
    },
    runQuery: async (ref: unknown, args: Record<string, unknown>) => {
      if (ref === "viktorEdgeHandoffWord:handoffAddressHeld") {
        const { handoffAddressHeld } = await word();
        return (handoffAddressHeld as unknown as Handler).handler(
          storeCtx(db),
          args,
        );
      }
      throw new Error(`unexpected query ${String(ref)}`);
    },
  };
}

const ADDRESS = "member@example.com";
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
let answer: Record<string, unknown>;

function sessionAnswer(
  viktorUserId: string,
  email: string | null,
  word?: boolean | null,
): Record<string, unknown> {
  const user: Record<string, unknown> = {
    id: viktorUserId,
    email,
    display_name: "Member",
  };
  if (word !== undefined) user.email_proven = word;
  return {
    status: "allowed",
    user,
    resource: {
      resource_type: "space",
      resource_id: "space_123",
      audience: "space:space_123",
      claims: { edge_handoff: true },
    },
  };
}

async function handOff(db: FakeDb, body: Record<string, unknown>) {
  answer = body;
  const { ViktorEdgeHandoffCredentials } = await import(
    `${variantDir}/viktorEdgeHandoffAuth.ts`
  );
  const options = (
    ViktorEdgeHandoffCredentials as unknown as {
      options: {
        authorize: (
          params: Record<string, unknown>,
          ctx: unknown,
        ) => Promise<{ userId: string }>;
      };
    }
  ).options;
  const result = await options.authorize(
    { session_token: "HANDOFFtoken0123456789" },
    spaceCtx(db),
  );
  return result.userId;
}

function seededMember(db: FakeDb, verified: boolean): string {
  return db.seed("users", {
    email: ADDRESS,
    name: "Member",
    ...(verified ? { emailVerificationTime: 1 } : {}),
  });
}

function switchTo(value: string | undefined) {
  if (value === undefined) delete process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
  else process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = value;
}

beforeEach(() => {
  process.env.VIKTOR_AUTH_RESOURCE_ID = "space_123";
  process.env.VIKTOR_SPACES_API_URL = "https://api.example";
  switchTo("on");
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(answer), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

for (const [variant, dir] of variantDirs) {
  describe(`${variant}: hand-off with the proven word on`, () => {
    beforeEach(() => {
      variantDir = dir;
    });

    test("an unproven address never signs in as the verified member holding it", async () => {
      const db = new FakeDb();
      const member = seededMember(db, true);

      const outcome = await handOff(
        db,
        sessionAnswer("viktor_other", ADDRESS, false),
      ).catch(() => null);

      expect(outcome).not.toBe(member);
      expect(db.user(member)).toEqual({
        _id: member,
        email: ADDRESS,
        name: "Member",
        emailVerificationTime: 1,
      });
      expect(db.viktorAccount("viktor_other")?.userId).not.toBe(member);
    });

    test("an answered false beside an earlier user is refused before any write", async () => {
      for (const verified of [true, false]) {
        const db = new FakeDb();
        seededMember(db, verified);
        await expect(
          handOff(db, sessionAnswer("viktor_other", ADDRESS, false)),
        ).rejects.toThrow("not accepted");
        expect(db.writes).toBe(0);
        expect(db.rows("authAccounts")).toHaveLength(0);
      }
    });

    test("no word is refused before any write, with or without an earlier user", async () => {
      for (const word of [undefined, null]) {
        for (const earlier of [true, false]) {
          const db = new FakeDb();
          if (earlier) seededMember(db, true);
          await expect(
            handOff(db, sessionAnswer("viktor_member", ADDRESS, word)),
          ).rejects.toThrow("not accepted");
          expect(db.writes).toBe(0);
          expect(db.rows("authAccounts")).toHaveLength(0);
        }
      }
    });

    test("an answered false with no earlier user makes an unverified user the proven owner never joins", async () => {
      const db = new FakeDb();
      const planted = await handOff(
        db,
        sessionAnswer("viktor_other", ADDRESS, false),
      );
      expect(db.user(planted)?.email).toBe(ADDRESS);
      expect(db.user(planted)?.emailVerificationTime).toBeUndefined();
      expect(db.viktorAccount("viktor_other")?.emailVerified).toBeUndefined();

      const owner = await handOff(
        db,
        sessionAnswer("viktor_owner", ADDRESS, true),
      );
      expect(owner).not.toBe(planted);
      expect(db.user(owner)?.emailVerificationTime).toBeNumber();
      expect(db.user(planted)?.emailVerificationTime).toBeUndefined();
    });

    test("a proven first hand-off joins the verified member, and stamps a new user", async () => {
      const db = new FakeDb();
      const member = seededMember(db, true);
      expect(
        await handOff(db, sessionAnswer("viktor_member", ADDRESS, true)),
      ).toBe(member);

      const fresh = new FakeDb();
      const created = await handOff(
        fresh,
        sessionAnswer("viktor_member", ADDRESS, true),
      );
      expect(fresh.user(created)?.emailVerificationTime).toBeNumber();
    });

    test("a returning account signs straight in whatever the word, writing nothing unproven", async () => {
      for (const word of [undefined, null, false]) {
        const db = new FakeDb();
        const user = seededMember(db, false);
        db.seed("authAccounts", {
          userId: user,
          provider: "viktor",
          providerAccountId: "viktor_member",
        });
        expect(
          await handOff(db, sessionAnswer("viktor_member", ADDRESS, word)),
        ).toBe(user);
        expect(db.writes).toBe(0);
        expect(db.user(user)?.emailVerificationTime).toBeUndefined();
      }
    });

    test("a later proven hand-off of the same account at the same address re-stamps its user", async () => {
      const db = new FakeDb();
      const user = await handOff(
        db,
        sessionAnswer("viktor_member", ADDRESS, false),
      );
      expect(db.user(user)?.emailVerificationTime).toBeUndefined();

      expect(
        await handOff(db, sessionAnswer("viktor_member", ADDRESS, true)),
      ).toBe(user);
      expect(db.user(user)?.emailVerificationTime).toBeNumber();
    });

    test("no re-stamp at another address or beside another verified user", async () => {
      const moved = new FakeDb();
      const user = await handOff(
        moved,
        sessionAnswer("viktor_member", ADDRESS, false),
      );
      await handOff(
        moved,
        sessionAnswer("viktor_member", "other@example.com", true),
      );
      expect(moved.user(user)?.emailVerificationTime).toBeUndefined();
      expect(moved.user(user)?.email).toBe(ADDRESS);

      const crowded = new FakeDb();
      const unverified = await handOff(
        crowded,
        sessionAnswer("viktor_member", ADDRESS, false),
      );
      const verified = seededMember(crowded, true);
      expect(
        await handOff(crowded, sessionAnswer("viktor_member", ADDRESS, true)),
      ).toBe(unverified);
      expect(crowded.user(unverified)?.emailVerificationTime).toBeUndefined();
      expect(crowded.user(verified)?.emailVerificationTime).toBe(1);
    });
  });

  describe(`${variant}: hand-off with the proven word off`, () => {
    beforeEach(() => {
      variantDir = dir;
    });

    test("every value but exactly on keeps today's join by address", async () => {
      for (const value of [undefined, "", "true", "ON", "1", "off"]) {
        switchTo(value);
        for (const word of [undefined, null, false, true]) {
          const db = new FakeDb();
          const member = seededMember(db, true);
          expect(
            await handOff(db, sessionAnswer("viktor_other", ADDRESS, word)),
          ).toBe(member);
        }
      }
    });

    test("a returning unverified user is never re-stamped", async () => {
      switchTo(undefined);
      const db = new FakeDb();
      const user = seededMember(db, false);
      db.seed("authAccounts", {
        userId: user,
        provider: "viktor",
        providerAccountId: "viktor_member",
      });
      expect(
        await handOff(db, sessionAnswer("viktor_member", ADDRESS, true)),
      ).toBe(user);
      expect(db.writes).toBe(0);
    });
  });
}
