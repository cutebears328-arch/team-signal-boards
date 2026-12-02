import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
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
import { FakeDb, runStore, storeCtx } from "./fixtures/convex-auth-store";
import { generatedServerMock } from "./module-mocks";

mock.module("../convex/_generated/server", () =>
  generatedServerMock({ query: queryGeneric }),
);

type Provider = {
  userinfo: {
    request: (context: {
      tokens: { access_token?: string };
    }) => Promise<Record<string, unknown>>;
  };
  profile: (profile: never) => Record<string, unknown>;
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
const BASE = resolve(import.meta.dir, "..");
const LEGACY = resolve(import.meta.dir, "../../legacy");
const MOUNT_IMPORT =
  'import { addViktorProvenWordCallback } from "./viktorProvenWordCallback";\n';
const MOUNT_CALL = "addViktorProvenWordCallback(http);\n";
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
let viktorUserId: string;
let proofChecks: number;

const { viktorAccountBound } = await import("../convex/viktorEdgeHandoffWord");

beforeEach(() => {
  process.env.VIKTOR_SPACES_API_URL = "https://api.example";
  process.env.VIKTOR_SPACES_PROJECT_NAME = "space-app";
  process.env.VIKTOR_SPACES_PROJECT_SECRET = "space-secret";
  process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = "on";
  proofChecks = 0;
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).includes(PROOF_PATH)) {
      proofChecks += 1;
      return Response.json({ detail: "no" }, { status: 429 });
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

function upgradedSpace(template: string) {
  const copy = mkdtempSync(join(BASE, "node_modules/.upgraded-space-"));
  afterAll(() => rmSync(copy, { recursive: true, force: true }));
  mkdirSync(join(copy, "convex"));
  mkdirSync(join(copy, "src/lib/viktor-spaces-access"), { recursive: true });
  cpSync(
    join(template, "convex/viktorProvenWordCallback.ts"),
    join(copy, "convex/viktorProvenWordCallback.ts"),
  );
  for (const name of ["authjs.ts", "constants.ts"]) {
    cpSync(
      join(template, "src/lib/viktor-spaces-access", name),
      join(copy, "src/lib/viktor-spaces-access", name),
    );
  }
  return copy;
}

function legacyHttp(edit: (source: string) => string) {
  const template = readFileSync(join(LEGACY, "convex/http.ts"), "utf8");
  const skipped = template.replace(MOUNT_IMPORT, "").replace(MOUNT_CALL, "");
  return edit(skipped);
}

const rows: [string, string, () => string | null][] = [
  ["base: an edited auth.ts from before the callback routes", BASE, () => null],
];
if (existsSync(LEGACY)) {
  rows.push(
    [
      "legacy: a route added after the auth routes",
      LEGACY,
      () =>
        legacyHttp(source =>
          source.replace(
            "auth.addHttpRoutes(http);\n",
            'auth.addHttpRoutes(http);\nhttp.route({ path: "/webhook", method: "POST", handler: webhook });\n',
          ),
        ),
    ],
    [
      "legacy: an import added after the auth import",
      LEGACY,
      () =>
        legacyHttp(source =>
          source.replace(
            'import { auth } from "./auth";\n',
            'import { auth } from "./auth";\nimport { webhook } from "./webhook";\n',
          ),
        ),
    ],
    [
      "legacy: any edit without git history",
      LEGACY,
      () => legacyHttp(source => `${source}// builder note\n`),
    ],
    [
      "legacy: the mount ported by hand",
      LEGACY,
      () => readFileSync(join(LEGACY, "convex/http.ts"), "utf8"),
    ],
  );
}

for (const [name, template, http] of rows) {
  test(`${name}: a member bound by Viktor id signs in with the proof budget spent`, async () => {
    const copy = upgradedSpace(template);
    const authjs = await import(
      `${copy}/src/lib/viktor-spaces-access/authjs.ts`
    );
    const createProvider = authjs.createViktorAuthJsProvider as CreateProvider;
    const db = new FakeDb();
    const member = db.seed("users", {
      email: "member@example.com",
      emailVerificationTime: 1,
    });
    db.seed("authAccounts", {
      userId: member,
      provider: "viktor",
      providerAccountId: "viktor_member",
    });
    const profiles: Record<string, unknown>[] = [];
    const router = httpRouter();
    const stock = httpActionGeneric(async () => {
      const provider = createProvider({
        clientId: "space-space_123",
        resourceId: "space_123",
        viktorAuthBaseUrl: "https://api.example",
      });
      try {
        const raw = await provider.userinfo.request({
          tokens: { access_token: "space-access-token" },
        });
        const { id, ...profile } = provider.profile(raw as never);
        profiles.push({ raw, profile });
        db.seed("authVerifiers", { signature: `s${profiles.length}` });
        await runStore(db, {
          type: "userOAuth",
          provider: "viktor",
          providerAccountId: id,
          profile,
          signature: `s${profiles.length}`,
        });
        return new Response("signed in");
      } catch {
        return new Response("refused", { status: 400 });
      }
    });
    for (const method of ["GET", "POST"] as const) {
      router.route({
        pathPrefix: "/api/auth/callback/",
        method,
        handler: stock,
      });
    }
    const source = http();
    const mounts = source?.includes(MOUNT_CALL) === true;
    if (mounts) {
      (
        await import(`${copy}/convex/viktorProvenWordCallback.ts`)
      ).addViktorProvenWordCallback(router);
    }
    const signIn = async (id: string) => {
      viktorUserId = id;
      const match = router.lookup("/api/auth/callback/viktor", "GET");
      const response = await (
        match![0] as unknown as { _handler: Callback }
      )._handler(
        {
          runQuery: async (_ref: unknown, args: Record<string, unknown>) =>
            (viktorAccountBound as unknown as Handler).handler(
              storeCtx(db),
              args,
            ),
        },
        new Request("https://one.convex.site/api/auth/callback/viktor"),
      );
      return response.status;
    };

    expect(await signIn("viktor_member")).toBe(200);
    expect(db.viktorAccount("viktor_member")?.userId).toBe(member);
    if (mounts) {
      expect(proofChecks).toBe(1);
      expect(await signIn("viktor_stranger")).toBe(400);
      expect(db.viktorAccount("viktor_stranger")).toBeFalsy();
    } else {
      expect(proofChecks).toBe(0);
      expect(profiles[0]?.raw).not.toHaveProperty("email_proven");
      expect(profiles[0]?.profile).not.toHaveProperty("emailVerified");
    }
  });
}
