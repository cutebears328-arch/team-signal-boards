/**
 * Replays of SpaceSigninHandoff.tla's race on the Convex template (backend/viktor/testing/tla/
 * security): an unproven hand-off checks that no one holds the address, the verified member
 * commits their own sign-up while it waits, then the hand-off writes. With the word on it
 * writes a separate unverified user (shouldLinkViaEmail false), never the member's; with the
 * word off it joins the member by address (current_prod_convex_word). An address Viktor
 * withheld (space_signin_needs_proven_address on) joins nobody whatever the word.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import { FakeDb, runStore, storeCtx } from "./fixtures/convex-auth-store";
import { generatedServerMock } from "./module-mocks";

mock.module("../convex/_generated/server", () => generatedServerMock());

const CONVEX = resolve(import.meta.dir, "../convex");
const ADDRESS = "member@example.com";
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };

type Handler = {
  handler: (ctx: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

function answer(email: string | null, word?: boolean) {
  const user: Record<string, unknown> = {
    id: "viktor_other",
    email,
    display_name: "Other",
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

function seedMember(db: FakeDb): string {
  return db.seed("users", {
    email: ADDRESS,
    name: "Member",
    emailVerificationTime: 1,
  });
}

/** The member's sign-up commits right after the hand-off's held check answers. */
function racingCtx(db: FakeDb, onChecked: () => void) {
  return {
    runMutation: async (ref: unknown, args: Record<string, unknown>) => {
      if (ref === "auth:store")
        return runStore(db, args.args as Record<string, unknown>);
      throw new Error(`unexpected mutation ${String(ref)}`);
    },
    runQuery: async (ref: unknown, args: Record<string, unknown>) => {
      if (ref === "viktorEdgeHandoffWord:handoffAddressHeld") {
        const { handoffAddressHeld } = await import(
          `${CONVEX}/viktorEdgeHandoffWord.ts`
        );
        const held = await (handoffAddressHeld as unknown as Handler).handler(
          storeCtx(db),
          args,
        );
        onChecked();
        return held;
      }
      throw new Error(`unexpected query ${String(ref)}`);
    },
  };
}

async function handOff(
  db: FakeDb,
  body: unknown,
  onChecked: () => void = () => {},
) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
  const { ViktorEdgeHandoffCredentials } = await import(
    `${CONVEX}/viktorEdgeHandoffAuth.ts`
  );
  const options = (
    ViktorEdgeHandoffCredentials as unknown as {
      options: {
        authorize: (
          p: Record<string, unknown>,
          ctx: unknown,
        ) => Promise<{ userId: string }>;
      };
    }
  ).options;
  return (
    await options.authorize(
      { session_token: "HANDOFFtoken0123456789" },
      racingCtx(db, onChecked),
    )
  ).userId;
}

beforeEach(() => {
  process.env.VIKTOR_AUTH_RESOURCE_ID = "space_123";
  process.env.VIKTOR_SPACES_API_URL = "https://api.example";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env))
    if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

describe("SpaceSigninHandoff replay: the member signs up while an unproven hand-off waits", () => {
  test("word on: the hand-off gets its own unverified user, never the member's", async () => {
    process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = "on";
    const db = new FakeDb();
    let member = "";
    const userId = await handOff(db, answer(ADDRESS, false), () => {
      member = seedMember(db);
    });
    expect(member).not.toBe("");
    expect(userId).not.toBe(member);
    expect(db.user(userId)?.emailVerificationTime).toBeUndefined();
    expect(db.user(member)?.emailVerificationTime).toBe(1);
  });

  test("word off (current_prod_convex_word): the same answer joins the member by address", async () => {
    delete process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
    const db = new FakeDb();
    const member = seedMember(db);
    expect(await handOff(db, answer(ADDRESS, false))).toBe(member);
  });

  test("word off, no member yet: the unproven address is planted as verified", async () => {
    delete process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
    const db = new FakeDb();
    const planted = await handOff(db, answer(ADDRESS, false));
    expect(db.user(planted)?.emailVerificationTime).toBeNumber();
  });

  test("address withheld by Viktor (proof switch on): joins nobody, word on or off", async () => {
    for (const value of ["on", undefined]) {
      if (value === undefined)
        delete process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
      else process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = value;
      const db = new FakeDb();
      const member = seedMember(db);
      const userId = await handOff(db, answer(null, false));
      expect(userId).not.toBe(member);
      expect(db.user(userId)?.email).toBeUndefined();
    }
  });
});
