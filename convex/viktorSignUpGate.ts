import type { AuthProviderConfig } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";

declare const process: { env: Record<string, string | undefined> };

export const EMAIL_SIGNUP_CHECK_PATH = "/api/viktor-spaces/signup-check";
export const EMAIL_SIGNUP_CHOSEN_ENV = "VIKTOR_SPACES_EMAIL_SIGNUP_CHOSEN";
export const EMAIL_ALLOW_CHECK_PATH = "/api/viktor-spaces/email-allow-check";
export const EMAIL_ALLOW_LIST_ENV = "VIKTOR_SPACES_EMAIL_ALLOW_LIST";
export const EMAIL_ALLOW_CONFIRMED_PARAM = "viktorEmailAllowConfirmed";
const EMAIL_ALLOW_PENDING = "email_allow_pending";

interface SignUpCheckResponse {
  status?: string;
}

type Authorize = (
  params: Record<string, unknown>,
  ctx: unknown,
) => Promise<unknown>;

type CodeAuthorize = (
  params: Record<string, unknown>,
  account: { emailVerified?: string; providerAccountId?: string },
) => Promise<void>;

type CodeProvider = {
  authorize?: CodeAuthorize;
  options?: { authorize?: CodeAuthorize };
};

export async function newEmailSignUpAllowed(): Promise<boolean> {
  if (process.env[EMAIL_SIGNUP_CHOSEN_ENV] !== "false") return true;
  const apiUrl = process.env.VIKTOR_SPACES_API_URL;
  const projectName = process.env.VIKTOR_SPACES_PROJECT_NAME;
  const projectSecret = process.env.VIKTOR_SPACES_PROJECT_SECRET;
  if (!apiUrl || !projectName || !projectSecret) return true;
  try {
    const response = await fetch(`${apiUrl}${EMAIL_SIGNUP_CHECK_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: projectName,
        project_secret: projectSecret,
      }),
    });
    if (response.status >= 500) {
      console.warn(`email sign-up check unavailable: http_${response.status}`);
      return true;
    }
    if (response.status !== 200) {
      console.warn(`email sign-up check refused: http_${response.status}`);
      return false;
    }
    const body = (await response
      .json()
      .catch(() => null)) as SignUpCheckResponse | null;
    return body?.status === "allowed";
  } catch (error) {
    const reason = error instanceof Error ? error.name : "fetch_failed";
    console.warn(`email sign-up check unavailable: ${reason}`);
    return true;
  }
}

function emailAllowListEntries(): string[] | null {
  const configured = process.env[EMAIL_ALLOW_LIST_ENV];
  if (configured === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(configured);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map(entry => entry.trim().toLowerCase());
  } catch {
    return [];
  }
}

export function emailAddressInvited(
  address: string,
  entries: readonly string[],
): boolean {
  const normalized = address.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at === normalized.length - 1) return false;
  const domain = normalized.slice(at);
  return entries.some(
    entry =>
      entry === normalized || (entry.startsWith("@") && entry === domain),
  );
}

export async function emailAddressAllowed(address: unknown): Promise<boolean> {
  const entries = emailAllowListEntries();
  if (entries === null) return true;
  if (typeof address !== "string") return false;
  if (emailAddressInvited(address, entries)) return true;
  const apiUrl = process.env.VIKTOR_SPACES_API_URL;
  const projectName = process.env.VIKTOR_SPACES_PROJECT_NAME;
  const projectSecret = process.env.VIKTOR_SPACES_PROJECT_SECRET;
  if (!apiUrl || !projectName || !projectSecret) return false;
  try {
    const response = await fetch(`${apiUrl}${EMAIL_ALLOW_CHECK_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: projectName,
        project_secret: projectSecret,
        email: address.trim(),
      }),
    });
    if (response.status !== 200) {
      console.warn(`email allow check refused: http_${response.status}`);
      return false;
    }
    const body = (await response
      .json()
      .catch(() => null)) as SignUpCheckResponse | null;
    return body?.status === "allowed";
  } catch (error) {
    const reason = error instanceof Error ? error.name : "fetch_failed";
    console.warn(`email allow check unavailable: ${reason}`);
    return false;
  }
}

function withMailboxProvedGate(provider: unknown): unknown {
  if (provider === undefined || provider === null) return provider;
  const materialized = provider as CodeProvider;
  const authorize = materialized.options?.authorize ?? materialized.authorize;
  const gated: CodeAuthorize = async (params, account) => {
    if (authorize) await authorize(params, account);
    const entries = emailAllowListEntries();
    if (entries === null || account.emailVerified !== undefined) return;
    if (params[EMAIL_ALLOW_CONFIRMED_PARAM] === true) return;
    const address = account.providerAccountId;
    if (typeof address === "string" && emailAddressInvited(address, entries)) {
      return;
    }
    Object.defineProperty(account, "userId", {
      get() {
        throw new ConvexError(EMAIL_ALLOW_PENDING);
      },
    });
  };
  return {
    ...materialized,
    authorize: gated,
    options: { ...materialized.options, authorize: gated },
  };
}

function mailboxProofPending(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { data?: unknown }).data === EMAIL_ALLOW_PENDING
  );
}

export function withEmailSignUpGate(
  provider: AuthProviderConfig,
): AuthProviderConfig {
  const materialized = provider as unknown as {
    options?: { authorize?: Authorize; extraProviders?: unknown[] };
  };
  const options = materialized.options;
  const authorize = options?.authorize;
  if (
    process.env[EMAIL_SIGNUP_CHOSEN_ENV] !== "false" &&
    process.env[EMAIL_ALLOW_LIST_ENV] === undefined
  ) {
    return provider;
  }
  if (!options || !authorize) return provider;
  const listed = process.env[EMAIL_ALLOW_LIST_ENV] !== undefined;
  return {
    ...materialized,
    options: {
      ...options,
      ...(listed && Array.isArray(options.extraProviders)
        ? { extraProviders: options.extraProviders.map(withMailboxProvedGate) }
        : {}),
      authorize: async (params: Record<string, unknown>, ctx: unknown) => {
        if (params.flow === "signUp" && !(await newEmailSignUpAllowed())) {
          throw new Error("Email sign-up is closed on this deployment");
        }
        if (emailAllowListEntries() === null) return authorize(params, ctx);
        const visitor = { ...params };
        delete visitor[EMAIL_ALLOW_CONFIRMED_PARAM];
        if (
          visitor.flow !== "email-verification" &&
          visitor.flow !== "reset-verification"
        ) {
          return authorize(visitor, ctx);
        }
        try {
          return await authorize(visitor, ctx);
        } catch (error) {
          if (!mailboxProofPending(error)) throw error;
        }
        if (!(await emailAddressAllowed(visitor.email))) {
          throw new ConvexError("Email sign-up is closed on this deployment");
        }
        return authorize(
          { ...visitor, [EMAIL_ALLOW_CONFIRMED_PARAM]: true },
          ctx,
        );
      },
    },
  } as unknown as AuthProviderConfig;
}
