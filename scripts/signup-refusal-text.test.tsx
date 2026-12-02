import { beforeEach, describe, expect, mock, test } from "bun:test";
import { ConvexError } from "convex/values";
import type { ReactElement, ReactNode } from "react";

const CLOSED = "Email sign-up is closed on this deployment";
const REFUSED =
  "This email address can't sign up here. Ask the app's owner to invite you.";
const WRONG_CODE = "Invalid or expired code. Please try again.";
const RESET_FAILED = "Could not reset password. Code may be expired.";

type Submit = (event: unknown) => Promise<void>;

const realReact = await import("react");
let states: unknown[] = [];
let sets: [number, unknown][] = [];
let hook = 0;
let failure: unknown;

mock.module("react", () => ({
  ...realReact,
  default: realReact,
  useState: (initial: unknown) => {
    const index = hook++;
    const value = index < states.length ? states[index] : initial;
    return [value, (next: unknown) => sets.push([index, next])];
  },
}));
mock.module("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({
    signIn: async () => {
      throw failure;
    },
  }),
}));

const { SignUp } = await import("../src/components/SignUp");
const { SignIn } = await import("../src/components/SignIn");

beforeEach(() => {
  sets = [];
  hook = 0;
});

function findSubmit(node: ReactNode): Submit | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSubmit(child);
      if (found) return found;
    }
    return undefined;
  }
  const element = node as ReactElement<{
    onSubmit?: Submit;
    children?: ReactNode;
  }>;
  if (element.type === "form" && element.props.onSubmit) {
    return element.props.onSubmit;
  }
  return findSubmit(element.props?.children);
}

async function shownError(
  screen: () => ReactNode,
  step: unknown,
  error: unknown,
): Promise<unknown> {
  states = [step];
  failure = error;
  const submit = findSubmit(screen());
  if (!submit) throw new Error("no form");
  await submit({ preventDefault: () => {}, currentTarget: undefined });
  return sets.filter(([index]) => index === 1).at(-1)?.[1];
}

const verify = { email: "outsider@visitor.example" };
const reset = {
  type: "new-password",
  email: "outsider@visitor.example",
  code: "12345678",
};

describe("sign-up code step", () => {
  test("a typed allow-list refusal shows the refusal sentence", async () => {
    expect(await shownError(SignUp, verify, new ConvexError(CLOSED))).toBe(
      REFUSED,
    );
  });

  test("any other failure keeps main's text", async () => {
    for (const error of [
      new Error(CLOSED),
      new Error("Server Error"),
      new ConvexError("email_allow_pending"),
      new ConvexError({ message: CLOSED }),
    ]) {
      expect(await shownError(SignUp, verify, error)).toBe(WRONG_CODE);
    }
  });
});

describe("password reset step", () => {
  test("a typed allow-list refusal shows the refusal sentence", async () => {
    expect(await shownError(SignIn, reset, new ConvexError(CLOSED))).toBe(
      REFUSED,
    );
  });

  test("any other failure keeps main's text", async () => {
    for (const error of [new Error(CLOSED), new Error("Server Error")]) {
      expect(await shownError(SignIn, reset, error)).toBe(RESET_FAILED);
    }
  });
});
