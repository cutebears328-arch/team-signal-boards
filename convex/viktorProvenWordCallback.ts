import {
  type FunctionReference,
  type GenericActionCtx,
  type GenericDataModel,
  type HttpRouter,
  httpActionGeneric,
} from "convex/server";
import * as authjs from "../src/lib/viktor-spaces-access/authjs";

const CALLBACK_PATH = "/api/auth/callback/viktor";
const VIKTOR_ACCOUNT_BOUND =
  "viktorEdgeHandoffWord:viktorAccountBound" as unknown as FunctionReference<
    "query",
    "internal"
  >;
const VIKTOR_ADDRESS_HELD =
  "viktorEdgeHandoffWord:handoffAddressHeld" as unknown as FunctionReference<
    "query",
    "internal"
  >;
const SIGN_IN_PARAM = "viktor_sign_in";
const SIGN_IN_UNPROVEN = "unproven";

type ActionCtx = GenericActionCtx<GenericDataModel>;
type OAuthCallback = (ctx: ActionCtx, request: Request) => Promise<Response>;
type ProvenWord = {
  markViktorProvenWordMounted: () => void;
  viktorProvenWordOn: () => boolean;
  withViktorAccountLookup: <T>(
    lookup: (viktorUserId: string) => Promise<boolean>,
    run: () => Promise<T>,
  ) => Promise<T>;
  withViktorSignInLookups?: <T>(
    lookups: {
      bound: (viktorUserId: string) => Promise<boolean>;
      addressHeld: (email: string) => Promise<boolean>;
      unprovenRefused: () => void;
    },
    run: () => Promise<T>,
  ) => Promise<T>;
};

function provenWord(): ProvenWord | null {
  const found = authjs as unknown as Partial<ProvenWord>;
  return typeof found.markViktorProvenWordMounted === "function" &&
    typeof found.viktorProvenWordOn === "function" &&
    typeof found.withViktorAccountLookup === "function"
    ? (found as ProvenWord)
    : null;
}

export function markViktorProvenWordMounted(): void {
  provenWord()?.markViktorProvenWordMounted();
}

function withUnprovenRefusal<T>(response: T): T {
  if (!(response instanceof Response)) return response;
  const location = response.headers.get("Location");
  if (!location) return response;
  const destination = new URL(location);
  destination.searchParams.set(SIGN_IN_PARAM, SIGN_IN_UNPROVEN);
  const headers = new Headers(response.headers);
  headers.set("Location", destination.href);
  return new Response(response.body, {
    status: response.status,
    headers,
  }) as T;
}

export async function withViktorAccountLookupIn<T>(
  ctx: ActionCtx,
  run: () => Promise<T>,
): Promise<T> {
  const word = provenWord();
  if (!word?.viktorProvenWordOn()) return run();
  const bound = async (viktorUserId: string) =>
    (await ctx.runQuery(VIKTOR_ACCOUNT_BOUND, {
      providerAccountId: viktorUserId,
    })) === true;
  if (typeof word.withViktorSignInLookups !== "function") {
    return word.withViktorAccountLookup(bound, run);
  }
  let refused = false;
  const result = await word.withViktorSignInLookups(
    {
      bound,
      addressHeld: async email =>
        (await ctx.runQuery(VIKTOR_ADDRESS_HELD, { email })) === true,
      unprovenRefused: () => {
        refused = true;
      },
    },
    run,
  );
  return refused ? withUnprovenRefusal(result) : result;
}

export function addViktorProvenWordCallback(http: HttpRouter): void {
  if (!provenWord()) return;
  for (const method of ["GET", "POST"] as const) {
    const match = http.lookup(CALLBACK_PATH, method);
    if (!match || match[2] === CALLBACK_PATH) continue;
    const callback = (match[0] as unknown as { _handler: OAuthCallback })
      ._handler;
    http.route({
      path: CALLBACK_PATH,
      method,
      handler: httpActionGeneric((ctx, request) =>
        withViktorAccountLookupIn(ctx, () => callback(ctx, request)),
      ),
    });
    markViktorProvenWordMounted();
  }
}
