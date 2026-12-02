import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("../convex/_generated/server", () => ({
  action: (definition: unknown) => definition,
  mutation: (definition: unknown) => definition,
  query: (definition: unknown) => definition,
  internalQuery: (definition: unknown) => definition,
  internalMutation: (definition: unknown) => definition,
  internalAction: (definition: unknown) => definition,
  httpAction: (definition: unknown) => definition,
}));
mock.module("../convex/_generated/api", () => ({
  api: {},
  internal: {
    viktorMembership: { viktorAccountsForUser: "internal-ref" },
    viktorToolAccess: { authAccountsForUser: "internal-ref" },
  },
}));

const { configuredAuthProviders } = await import(
  "../convex/viktorSpaceAuthConfig"
);
const { EMAIL_SIGNUP_CHECK_PATH, EMAIL_SIGNUP_CHOSEN_ENV } = await import(
  "../convex/viktorSignUpGate"
);

type Authorize = (
  params: Record<string, unknown>,
  ctx: Record<string, unknown>,
) => Promise<{ userId?: string; sessionId?: string } | null>;

type Row = {
  account: {
    _id: string;
    userId: string;
    provider: string;
    providerAccountId: string;
    secret: string;
    emailVerified?: string;
  };
  user: { _id: string; email: string };
};

const ENV_KEYS = [
  "VIKTOR_SPACES_ACCESS_MODE",
  "VIKTOR_SPACES_AUTH_PROVIDERS",
  "VITE_VIKTOR_SPACES_AUTH_PROVIDERS",
  "VIKTOR_AUTH_RESOURCE_ID",
  "VIKTOR_AUTH_BASE_URL",
  "VIKTOR_SPACES_API_URL",
  "VIKTOR_SPACES_PROJECT_NAME",
  "VIKTOR_SPACES_PROJECT_SECRET",
  "SITE_URL",
  EMAIL_SIGNUP_CHOSEN_ENV,
];
const savedEnv = Object.fromEntries(
  ENV_KEYS.map(key => [key, process.env[key]]),
);
const realFetch = globalThis.fetch;

const OUTSIDER = "outsider@visitor.example";
const MEMBER = "member@team.example";

let switchOn = false;
let checkFails:
  | "none"
  | "throw"
  | "http_500"
  | "http_503"
  | "http_403"
  | "http_429"
  | "not_json"
  | "no_status" = "none";
let rows: Map<string, Row>;
let storeWrites: string[];
let codes: Map<string, { code: string; accountId?: string }>;
let mails: string[];
let checkCalls: number;

function seedMember() {
  rows.set(MEMBER, {
    account: {
      _id: "authAccounts:member",
      userId: "users:member",
      provider: "password",
      providerAccountId: MEMBER,
      secret: "member-pass-123",
      emailVerified: MEMBER,
    },
    user: { _id: "users:member", email: MEMBER },
  });
}

async function store(
  _ref: unknown,
  { args }: { args: Record<string, any> },
): Promise<unknown> {
  storeWrites.push(args.type);
  switch (args.type) {
    case "createAccountFromCredentials": {
      const id = args.account.id as string;
      if (rows.has(id)) throw new Error(`Account ${id} already exists`);
      const row: Row = {
        account: {
          _id: `authAccounts:${rows.size + 1}`,
          userId: `users:${rows.size + 1}`,
          provider: args.provider,
          providerAccountId: id,
          secret: args.account.secret,
        },
        user: { _id: `users:${rows.size + 1}`, email: id },
      };
      rows.set(id, row);
      return row;
    }
    case "retrieveAccountWithCredentials": {
      const row = rows.get(args.account.id);
      if (!row) return "InvalidAccountId";
      if (
        args.account.secret !== undefined &&
        args.account.secret !== row.account.secret
      ) {
        return "InvalidSecret";
      }
      return row;
    }
    case "createVerificationCode": {
      codes.set(args.email ?? args.accountId, {
        code: args.code,
        accountId: args.accountId,
      });
      return args.email;
    }
    case "verifyCodeAndSignIn": {
      const entry = codes.get(args.params.email);
      if (!entry || entry.code !== args.params.code) return null;
      const row = [...rows.values()].find(
        candidate => candidate.account._id === entry.accountId,
      );
      if (!row) return null;
      return { userId: row.account.userId, sessionId: "authSessions:new" };
    }
    case "modifyAccount": {
      const row = rows.get(args.account.id);
      if (row) row.account.secret = args.account.secret;
      return null;
    }
    case "invalidateSessions":
      return null;
    default:
      throw new Error(`unexpected store call ${args.type}`);
  }
}

const ctx: Record<string, unknown> = {
  auth: { config: { providers: [] } },
  runMutation: store,
  runQuery: async () => null,
  runAction: async () => null,
};

function passwordAuthorize(): Authorize {
  const password = configuredAuthProviders()
    .map(
      provider =>
        (typeof provider === "function" ? provider() : provider) as {
          id?: string;
          options?: { id?: string; authorize?: Authorize };
        },
    )
    .find(provider => (provider.options?.id ?? provider.id) === "password");
  const authorize = password?.options?.authorize;
  if (!authorize) throw new Error("no password provider");
  return authorize;
}

async function signUp(email: string) {
  return passwordAuthorize()(
    { email, password: "fresh-pass-123", flow: "signUp" },
    ctx,
  );
}

async function resetToSession(email: string) {
  const authorize = passwordAuthorize();
  await authorize({ email, flow: "reset" }, ctx);
  const sent = codes.get(email);
  if (!sent) return null;
  return authorize(
    {
      email,
      code: sent.code,
      newPassword: "renewed-pass-123",
      flow: "reset-verification",
    },
    ctx,
  );
}

function useSpace(chosen: string | undefined) {
  process.env.VIKTOR_SPACES_ACCESS_MODE = "authenticated";
  process.env.VIKTOR_SPACES_AUTH_PROVIDERS = JSON.stringify([
    "email_password",
    "viktor",
  ]);
  if (chosen === undefined) delete process.env[EMAIL_SIGNUP_CHOSEN_ENV];
  else process.env[EMAIL_SIGNUP_CHOSEN_ENV] = chosen;
}

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.VIKTOR_AUTH_RESOURCE_ID = "res";
  process.env.VIKTOR_AUTH_BASE_URL = "https://api.test.example";
  process.env.VIKTOR_SPACES_API_URL = "https://api.test.example";
  process.env.VIKTOR_SPACES_PROJECT_NAME = "space-under-test";
  process.env.VIKTOR_SPACES_PROJECT_SECRET = "secret-under-test";
  process.env.SITE_URL = "https://space.test.example";
  switchOn = false;
  checkFails = "none";
  rows = new Map();
  storeWrites = [];
  codes = new Map();
  mails = [];
  checkCalls = 0;
  seedMember();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(EMAIL_SIGNUP_CHECK_PATH)) {
      checkCalls += 1;
      if (checkFails === "throw") throw new Error("network down");
      if (checkFails === "http_500") return new Response("", { status: 500 });
      if (checkFails === "http_503") return new Response("", { status: 503 });
      if (checkFails === "http_403") return new Response("", { status: 403 });
      if (checkFails === "http_429") return new Response("", { status: 429 });
      if (checkFails === "not_json") return new Response("<html>");
      if (checkFails === "no_status") return Response.json({});
      return Response.json({ status: switchOn ? "denied" : "allowed" });
    }
    if (url.endsWith("/api/viktor-spaces/send-email")) {
      mails.push(JSON.parse(String(init?.body)).to_email);
      return Response.json({ success: true });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("email sign-up on a Space that kept email at deploy, switch on", () => {
  test("an outsider's sign-up is refused and no account row is written", async () => {
    useSpace("false");
    switchOn = true;
    await expect(signUp(OUTSIDER)).rejects.toThrow("Email sign-up is closed");
    expect(rows.has(OUTSIDER)).toBe(false);
    expect(storeWrites).not.toContain("createAccountFromCredentials");
    expect(mails).toEqual([]);
    expect(checkCalls).toBe(1);
  });

  test("a reset for the refused address yields no session", async () => {
    useSpace("false");
    switchOn = true;
    await expect(signUp(OUTSIDER)).rejects.toThrow("Email sign-up is closed");
    await expect(resetToSession(OUTSIDER)).rejects.toThrow("InvalidAccountId");
    expect(rows.has(OUTSIDER)).toBe(false);
    expect(mails).toEqual([]);
    expect(storeWrites).not.toContain("verifyCodeAndSignIn");
  });

  test("an existing email account still signs in", async () => {
    useSpace("false");
    switchOn = true;
    const result = await passwordAuthorize()(
      { email: MEMBER, password: "member-pass-123", flow: "signIn" },
      ctx,
    );
    expect(result).toEqual({ userId: "users:member" });
    expect(checkCalls).toBe(0);
  });

  test("an existing email account still resets its password into a session", async () => {
    useSpace("false");
    switchOn = true;
    const session = await resetToSession(MEMBER);
    expect(session).toEqual({
      userId: "users:member",
      sessionId: "authSessions:new",
    });
    expect(mails).toEqual([MEMBER]);
    expect(rows.get(MEMBER)?.account.secret).toBe("renewed-pass-123");
    expect(checkCalls).toBe(0);
  });
});

describe("email sign-up on a Space whose builder chose email, switch on", () => {
  test("an outsider's sign-up is allowed", async () => {
    useSpace("true");
    switchOn = true;
    await signUp(OUTSIDER);
    expect(rows.has(OUTSIDER)).toBe(true);
    expect(storeWrites).toContain("createAccountFromCredentials");
    expect(mails).toEqual([OUTSIDER]);
    expect(checkCalls).toBe(0);
  });
});

describe("switch off: main's behaviour", () => {
  test("no env written at deploy: the provider is main's and an outsider's sign-up succeeds", async () => {
    useSpace(undefined);
    const { Password } = await import("@convex-dev/auth/providers/Password");
    const provider = configuredAuthProviders()[0] as {
      options?: { authorize?: unknown };
    };
    const mainProvider = Password({}) as { options?: { authorize?: unknown } };
    expect(provider.options?.authorize?.toString()).toBe(
      mainProvider.options?.authorize?.toString(),
    );
    await signUp(OUTSIDER);
    expect(rows.has(OUTSIDER)).toBe(true);
    expect(mails).toEqual([OUTSIDER]);
    expect(checkCalls).toBe(0);
  });

  test("kept Space after the switch is turned off: the backend answers allowed and the sign-up succeeds", async () => {
    useSpace("false");
    switchOn = false;
    await signUp(OUTSIDER);
    expect(rows.has(OUTSIDER)).toBe(true);
    expect(checkCalls).toBe(1);
  });
});

describe("the check cannot be read: fail open", () => {
  for (const failure of ["throw", "http_500", "http_503"] as const) {
    test(`check ${failure}: the sign-up proceeds`, async () => {
      useSpace("false");
      switchOn = true;
      checkFails = failure;
      await signUp(OUTSIDER);
      expect(rows.has(OUTSIDER)).toBe(true);
      expect(checkCalls).toBe(1);
    });
  }

  test("project secret missing: no check is asked and the account row is written", async () => {
    useSpace("false");
    switchOn = true;
    delete process.env.VIKTOR_SPACES_PROJECT_SECRET;
    await expect(signUp(OUTSIDER)).rejects.toThrow(
      "Viktor Spaces environment variables not configured",
    );
    expect(rows.has(OUTSIDER)).toBe(true);
    expect(checkCalls).toBe(0);
  });
});

describe("the check answers without an affirmative verdict: fail closed", () => {
  for (const failure of [
    "http_403",
    "http_429",
    "not_json",
    "no_status",
  ] as const) {
    test(`check ${failure}: the sign-up is refused and no account row is written`, async () => {
      useSpace("false");
      checkFails = failure;
      await expect(signUp(OUTSIDER)).rejects.toThrow("Email sign-up is closed");
      expect(rows.has(OUTSIDER)).toBe(false);
      expect(storeWrites).not.toContain("createAccountFromCredentials");
      expect(checkCalls).toBe(1);
    });
  }
});
