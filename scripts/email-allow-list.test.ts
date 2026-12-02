import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { ConvexError } from "convex/values";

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
const { authenticatedQuery } = await import("../convex/functions");
const {
  EMAIL_ALLOW_CHECK_PATH,
  EMAIL_ALLOW_LIST_ENV,
  EMAIL_SIGNUP_CHECK_PATH,
  EMAIL_SIGNUP_CHOSEN_ENV,
} = await import("../convex/viktorSignUpGate");

type Authorize = (
  params: Record<string, unknown>,
  ctx: Record<string, unknown>,
) => Promise<{ userId?: string; sessionId?: string } | null>;

type CodeAuthorize = (
  params: Record<string, unknown>,
  account: Record<string, unknown>,
) => Promise<void>;

type MethodProvider = {
  id?: string;
  authorize?: CodeAuthorize;
  options?: { id?: string; authorize?: CodeAuthorize };
};

type PasswordProvider = {
  id?: string;
  options?: {
    id?: string;
    authorize?: Authorize;
    extraProviders?: MethodProvider[];
  };
};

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
  EMAIL_ALLOW_LIST_ENV,
];
const savedEnv = Object.fromEntries(
  ENV_KEYS.map(key => [key, process.env[key]]),
);
const realFetch = globalThis.fetch;

const OUTSIDER = "outsider@visitor.example";
const EXISTING = "existing@visitor.example";
const STALE = "stale@visitor.example";
const WORKSPACE_MEMBER = "colleague@team.example";
const INVITED = "guest@partner.example";
const INVITED_DOMAIN_ADDRESS = "anyone@invited.example";
const CLOSED = "Email sign-up is closed";
const CLOSED_SENTENCE = "Email sign-up is closed on this deployment";
const CODE_REFUSED = "Could not verify code";

let switchOn = false;
let allowCheck:
  | "answer"
  | "throw"
  | "http_500"
  | "http_503"
  | "http_403"
  | "not_json"
  | "no_status" = "answer";
let rows: Map<string, Row>;
let storeWrites: string[];
let codes: Map<string, { code: string; accountId?: string; provider?: string }>;
let mails: { to: string; body: string }[];
let allowChecks: string[];

function seedAccount(email: string, verified: boolean) {
  const id = email.split("@")[0];
  rows.set(email, {
    account: {
      _id: `authAccounts:${id}`,
      userId: `users:${id}`,
      provider: "password",
      providerAccountId: email,
      secret: `${id}-pass-123`,
      ...(verified ? { emailVerified: email } : {}),
    },
    user: { _id: `users:${id}`, email },
  });
}

function freshState() {
  rows = new Map();
  storeWrites = [];
  codes = new Map();
  mails = [];
  allowChecks = [];
  seedAccount(EXISTING, true);
}

function passwordProvider(): PasswordProvider {
  const password = configuredAuthProviders()
    .map(
      provider =>
        (typeof provider === "function"
          ? provider()
          : provider) as PasswordProvider,
    )
    .find(provider => (provider.options?.id ?? provider.id) === "password");
  if (!password) throw new Error("no password provider");
  return password;
}

async function verifyCode(params: Record<string, any>) {
  const entry = codes.get(params.email);
  if (!entry || entry.code !== params.code) return null;
  const row = [...rows.values()].find(
    candidate => candidate.account._id === entry.accountId,
  );
  if (!row) return null;
  const method = passwordProvider().options?.extraProviders?.find(
    provider => (provider?.options?.id ?? provider?.id) === entry.provider,
  );
  const check = method?.options?.authorize ?? method?.authorize;
  const account = { ...row.account };
  if (check) {
    try {
      await check(params, account);
    } catch {
      return null;
    }
  }
  codes.delete(params.email);
  let userId: string;
  try {
    userId = account.userId;
  } catch (error) {
    codes.set(params.email, entry);
    throw error;
  }
  row.account.emailVerified = row.user.email;
  return { userId, sessionId: "authSessions:new" };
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
        provider: args.provider,
      });
      return args.email;
    }
    case "verifyCodeAndSignIn":
      return verifyCode(args.params);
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
  const authorize = passwordProvider().options?.authorize;
  if (!authorize) throw new Error("no password provider");
  return authorize;
}

const guardedRead = authenticatedQuery({
  args: {},
  handler: async (ctx: { userId: string }) => ({
    guarded: "rows",
    reader: ctx.userId,
  }),
} as never) as unknown as {
  handler: (
    ctx: unknown,
    args: unknown,
  ) => Promise<{ guarded: string; reader: string }>;
};

async function wrappedQuery(
  session: { userId?: string; sessionId?: string } | null,
) {
  return guardedRead.handler(
    {
      auth: {
        getUserIdentity: async () =>
          session?.userId
            ? { subject: `${session.userId}|${session.sessionId}` }
            : null,
      },
    },
    {},
  );
}

async function signUpAndMail(address: string) {
  const authorize = passwordAuthorize();
  const first = await authorize(
    { email: address, password: "made-up-pass-123", flow: "signUp" },
    ctx,
  );
  if (first?.sessionId) throw new Error("sign-up returned a session at once");
  const mail = mails.find(sent => sent.to === address);
  const sent = codes.get(address);
  if (!mail || !sent || !mail.body.includes(sent.code)) {
    throw new Error("no code mail");
  }
  return sent.code;
}

async function recordedAttack(address: string) {
  const code = await signUpAndMail(address);
  const session = await passwordAuthorize()(
    { email: address, code, flow: "email-verification" },
    ctx,
  );
  return wrappedQuery(session);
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

function expectRefusedAtCode(address: string) {
  const row = rows.get(address);
  expect(row).toBeDefined();
  expect(row?.account.emailVerified).toBeUndefined();
  expect(codes.has(address)).toBe(true);
}

function useSpace(allowList: string[] | undefined, chosen = "true") {
  process.env.VIKTOR_SPACES_ACCESS_MODE = "authenticated";
  process.env.VIKTOR_SPACES_AUTH_PROVIDERS = JSON.stringify([
    "email_password",
    "viktor",
  ]);
  process.env[EMAIL_SIGNUP_CHOSEN_ENV] = chosen;
  if (allowList === undefined) delete process.env[EMAIL_ALLOW_LIST_ENV];
  else process.env[EMAIL_ALLOW_LIST_ENV] = JSON.stringify(allowList);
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
  allowCheck = "answer";
  freshState();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(EMAIL_ALLOW_CHECK_PATH)) {
      const email = JSON.parse(String(init?.body)).email as string;
      allowChecks.push(email);
      if (allowCheck === "throw") throw new Error("network down");
      if (allowCheck === "http_500") return new Response("", { status: 500 });
      if (allowCheck === "http_503") return new Response("", { status: 503 });
      if (allowCheck === "http_403") return new Response("", { status: 403 });
      if (allowCheck === "not_json") return new Response("<html>");
      if (allowCheck === "no_status") return Response.json({});
      const admitted = !switchOn || email === WORKSPACE_MEMBER;
      return Response.json({ status: admitted ? "allowed" : "denied" });
    }
    if (url.endsWith(EMAIL_SIGNUP_CHECK_PATH)) {
      return Response.json({ status: "allowed" });
    }
    if (url.endsWith("/api/viktor-spaces/send-email")) {
      const body = JSON.parse(String(init?.body));
      mails.push({ to: body.to_email, body: String(init?.body) });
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

describe("the recorded attack: outsider, made-up address it receives mail at, sign-up, mailed code, wrapped query", () => {
  test("main (no allow list written at deploy): the attack reads what the wrapper guards", async () => {
    useSpace(undefined);
    const read = await recordedAttack(OUTSIDER);
    expect(read.guarded).toBe("rows");
    expect(read.reader).toBe(rows.get(OUTSIDER)?.user._id);
    expect(allowChecks).toEqual([]);
  });

  test("main on a kept Space with its switch off: the attack still works", async () => {
    useSpace(undefined, "false");
    const read = await recordedAttack(OUTSIDER);
    expect(read.guarded).toBe("rows");
  });

  test("allow list on: sign-up answers as main, the mailed code is refused, no session and no guarded read", async () => {
    useSpace([]);
    switchOn = true;
    const code = await signUpAndMail(OUTSIDER);
    expect(allowChecks).toEqual([]);
    await expect(
      passwordAuthorize()(
        { email: OUTSIDER, code, flow: "email-verification" },
        ctx,
      ),
    ).rejects.toThrow(CLOSED);
    expectRefusedAtCode(OUTSIDER);
    expect(allowChecks).toEqual([OUTSIDER]);
    const signIn = await passwordAuthorize()(
      { email: OUTSIDER, password: "made-up-pass-123", flow: "signIn" },
      ctx,
    );
    expect(signIn?.sessionId).toBeUndefined();
    await expect(wrappedQuery(signIn)).rejects.toThrow("Not authenticated");
  });

  test("allow list on, Space chose email explicitly: the attack is refused at the code too", async () => {
    useSpace(["@partner.example"], "true");
    switchOn = true;
    await expect(recordedAttack(OUTSIDER)).rejects.toThrow(CLOSED);
    expectRefusedAtCode(OUTSIDER);
  });

  test("allow list on: a reset for the refused address yields no session", async () => {
    useSpace([]);
    switchOn = true;
    await expect(recordedAttack(OUTSIDER)).rejects.toThrow(CLOSED);
    const secret = rows.get(OUTSIDER)?.account.secret;
    await expect(resetToSession(OUTSIDER)).rejects.toThrow(CLOSED);
    expectRefusedAtCode(OUTSIDER);
    expect(rows.get(OUTSIDER)?.account.secret).toBe(secret);
    expect(storeWrites).not.toContain("modifyAccount");
  });
});

describe("allow list on: who may still sign up", () => {
  test("a member of the owning workspace signs up, checked once after the code", async () => {
    useSpace([]);
    switchOn = true;
    await signUpAndMail(WORKSPACE_MEMBER);
    expect(allowChecks).toEqual([]);
    freshState();
    const read = await recordedAttack(WORKSPACE_MEMBER);
    expect(read.reader).toBe(rows.get(WORKSPACE_MEMBER)?.user._id);
    expect(allowChecks).toEqual([WORKSPACE_MEMBER]);
  });

  test("an invited exact address signs up without asking the backend", async () => {
    useSpace([INVITED]);
    switchOn = true;
    const read = await recordedAttack(INVITED.toUpperCase());
    expect(read.guarded).toBe("rows");
    expect(allowChecks).toEqual([]);
  });

  test("an address on an invited domain signs up; a subdomain or a look-alike does not", async () => {
    useSpace(["@invited.example"]);
    switchOn = true;
    const read = await recordedAttack(INVITED_DOMAIN_ADDRESS);
    expect(read.guarded).toBe("rows");
    await expect(recordedAttack("someone@sub.invited.example")).rejects.toThrow(
      CLOSED,
    );
    await expect(recordedAttack("someone@notinvited.example")).rejects.toThrow(
      CLOSED,
    );
    expectRefusedAtCode("someone@sub.invited.example");
    expectRefusedAtCode("someone@notinvited.example");
  });
});

describe("allow list on: existing accounts", () => {
  test("an existing confirmed account still signs in without a check", async () => {
    useSpace([]);
    switchOn = true;
    const result = await passwordAuthorize()(
      { email: EXISTING, password: "existing-pass-123", flow: "signIn" },
      ctx,
    );
    expect(result).toEqual({ userId: "users:existing" });
    expect(allowChecks).toEqual([]);
  });

  test("an existing confirmed account still resets its password into a session", async () => {
    useSpace([]);
    switchOn = true;
    const session = await resetToSession(EXISTING);
    expect(session).toEqual({
      userId: "users:existing",
      sessionId: "authSessions:new",
    });
    expect(allowChecks).toEqual([]);
  });

  test("an unconfirmed outsider row from before the gate cannot finish its code step", async () => {
    useSpace([]);
    switchOn = true;
    seedAccount(STALE, false);
    const authorize = passwordAuthorize();
    await authorize(
      { email: STALE, password: "stale-pass-123", flow: "signIn" },
      ctx,
    );
    const sent = codes.get(STALE);
    expect(sent).toBeDefined();
    await expect(
      authorize(
        { email: STALE, code: sent?.code, flow: "email-verification" },
        ctx,
      ),
    ).rejects.toThrow(CLOSED);
    expectRefusedAtCode(STALE);
  });

  test("a visitor cannot pass the confirmation itself", async () => {
    useSpace([]);
    switchOn = true;
    const code = await signUpAndMail(OUTSIDER);
    await expect(
      passwordAuthorize()(
        {
          email: OUTSIDER,
          code,
          flow: "email-verification",
          viktorEmailAllowConfirmed: true,
        },
        ctx,
      ),
    ).rejects.toThrow(CLOSED);
    expectRefusedAtCode(OUTSIDER);
  });
});

describe("allow list on: the check cannot be read, so the code step is refused", () => {
  for (const failure of [
    "throw",
    "http_500",
    "http_503",
    "http_403",
    "not_json",
    "no_status",
  ] as const) {
    test(`check ${failure}: refused, no session`, async () => {
      useSpace([]);
      switchOn = true;
      allowCheck = failure;
      await expect(recordedAttack(OUTSIDER)).rejects.toThrow(CLOSED);
      expectRefusedAtCode(OUTSIDER);
    });
  }

  test("project secret missing: refused without asking", async () => {
    useSpace([]);
    switchOn = true;
    const code = await signUpAndMail(OUTSIDER);
    delete process.env.VIKTOR_SPACES_PROJECT_SECRET;
    await expect(
      passwordAuthorize()(
        { email: OUTSIDER, code, flow: "email-verification" },
        ctx,
      ),
    ).rejects.toThrow(CLOSED);
    expectRefusedAtCode(OUTSIDER);
    expect(allowChecks).toEqual([]);
  });

  test("a malformed list counts as empty: only the workspace check can admit", async () => {
    useSpace(undefined);
    process.env[EMAIL_ALLOW_LIST_ENV] = "not json";
    switchOn = true;
    await expect(recordedAttack(INVITED)).rejects.toThrow(CLOSED);
    expect(allowChecks).toEqual([INVITED]);
  });
});

describe("switch turned off after a deploy wrote the list", () => {
  test("the backend answers allowed and the outsider signs up", async () => {
    useSpace([]);
    switchOn = false;
    const read = await recordedAttack(OUTSIDER);
    expect(read.guarded).toBe("rows");
    expect(allowChecks).toEqual([OUTSIDER]);
  });
});

describe("allow list on: before the mailed code a member, an invitee and an outsider get the same answers", () => {
  async function step(run: () => Promise<unknown>, address: string) {
    const checks = allowChecks.length;
    const sent = mails.length;
    let outcome: unknown;
    try {
      outcome = { result: (await run()) ?? null };
    } catch (error) {
      outcome = {
        error: String((error as Error).message).replaceAll(address, "<addr>"),
      };
    }
    return {
      outcome,
      checks: allowChecks.length - checks,
      mails: mails.length - sent,
    };
  }

  async function trace(address: string) {
    freshState();
    const authorize = passwordAuthorize();
    const steps = [];
    for (const params of [
      { email: address, password: "made-up-pass-123", flow: "signUp" },
      { email: address, password: "made-up-pass-123", flow: "signUp" },
      { email: address, code: "not-a-code", flow: "email-verification" },
      { email: address, flow: "reset" },
      {
        email: address,
        code: "not-a-code",
        newPassword: "renewed-pass-123",
        flow: "reset-verification",
      },
      { email: address, password: "made-up-pass-123", flow: "signIn" },
    ]) {
      steps.push(await step(() => authorize(params, ctx), address));
    }
    return steps;
  }

  test("identical traces and no allow check before the code", async () => {
    useSpace([INVITED]);
    switchOn = true;
    const member = await trace(WORKSPACE_MEMBER);
    const invitee = await trace(INVITED);
    const outsider = await trace(OUTSIDER);
    expect(invitee).toEqual(member);
    expect(outsider).toEqual(member);
    expect(member.every(entry => entry.checks === 0)).toBe(true);
    expect(member.reduce((sum, entry) => sum + entry.mails, 0)).toBeGreaterThan(
      0,
    );
  });

  test("with the right code only the member and the invitee get a session", async () => {
    useSpace([INVITED]);
    switchOn = true;
    const sessions: Record<string, unknown> = {};
    for (const address of [WORKSPACE_MEMBER, INVITED, OUTSIDER]) {
      await trace(address);
      const code = codes.get(address)?.code;
      try {
        const session = await passwordAuthorize()(
          { email: address, code, flow: "email-verification" },
          ctx,
        );
        sessions[address] = (await wrappedQuery(session)).guarded;
      } catch (error) {
        sessions[address] = String((error as Error).message);
      }
    }
    expect(sessions[WORKSPACE_MEMBER]).toBe("rows");
    expect(sessions[INVITED]).toBe("rows");
    expect(String(sessions[OUTSIDER])).toContain(CLOSED);
  });
});

describe("switch off: main's provider", () => {
  test("no list and email chosen: the provider is main's own", async () => {
    useSpace(undefined);
    const { Password } = await import("@convex-dev/auth/providers/Password");
    const provider = configuredAuthProviders()[0] as {
      options?: { authorize?: unknown };
    };
    const mainProvider = Password({}) as { options?: { authorize?: unknown } };
    expect(provider.options?.authorize?.toString()).toBe(
      mainProvider.options?.authorize?.toString(),
    );
  });
});

describe("allow list on: the refusal after the mailed code reaches the client as typed data", () => {
  async function refusal(run: () => Promise<unknown>) {
    try {
      await run();
    } catch (error) {
      return error;
    }
    throw new Error("not refused");
  }

  test("email verification: a ConvexError whose data is the closed sentence", async () => {
    useSpace([]);
    switchOn = true;
    const error = await refusal(() => recordedAttack(OUTSIDER));
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<string>).data).toBe(CLOSED_SENTENCE);
    expectRefusedAtCode(OUTSIDER);
  });

  test("reset verification: the same typed refusal", async () => {
    useSpace([]);
    switchOn = true;
    await refusal(() => recordedAttack(OUTSIDER));
    const error = await refusal(() => resetToSession(OUTSIDER));
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<string>).data).toBe(CLOSED_SENTENCE);
    expectRefusedAtCode(OUTSIDER);
  });

  test("a wrong code is not a typed refusal", async () => {
    useSpace([]);
    switchOn = true;
    await signUpAndMail(OUTSIDER);
    const error = await refusal(() =>
      passwordAuthorize()(
        { email: OUTSIDER, code: "not-a-code", flow: "email-verification" },
        ctx,
      ),
    );
    expect(error).not.toBeInstanceOf(ConvexError);
    expect((error as Error).message).toBe(CODE_REFUSED);
    expect(allowChecks).toEqual([]);
  });
});

describe("switch off: no typed refusal reaches the client", () => {
  test("no list: a wrong code fails as on main and the right code signs in", async () => {
    useSpace(undefined);
    await signUpAndMail(OUTSIDER);
    let wrong: unknown;
    try {
      await passwordAuthorize()(
        { email: OUTSIDER, code: "not-a-code", flow: "email-verification" },
        ctx,
      );
    } catch (error) {
      wrong = error;
    }
    expect(wrong).not.toBeInstanceOf(ConvexError);
    const code = codes.get(OUTSIDER)?.code;
    const session = await passwordAuthorize()(
      { email: OUTSIDER, code, flow: "email-verification" },
      ctx,
    );
    expect((await wrappedQuery(session)).guarded).toBe("rows");
  });
});
