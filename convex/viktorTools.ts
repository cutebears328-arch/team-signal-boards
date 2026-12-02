/**
 * Viktor Tools - call Viktor tools from your Convex app.
 *
 * Every call runs as the Space owner and is billed to the owner's workspace,
 * including tools that read or write the owner's connected integrations. So a
 * public wrapper must decide who may call it:
 *
 * - Billed tools (quick_ai_search, text2im, ai_structured_output, media,
 *   browser sessions): wrap them in `billedToolAction` from
 *   `./viktorToolAccess`, which admits only verified workspace members and the
 *   platform's own automation. Never `authenticatedAction` alone: on a Space
 *   with email/password sign-up anyone who registers is authenticated.
 * - Integration tools (the owner's Gmail, Slack, CRM, ...): check the caller's
 *   role or membership in the wrapper and expose only the specific operation
 *   the app needs. Never a raw `action`, and never a wrapper that forwards an
 *   arbitrary role or arguments.
 *
 * To add a new tool, first test it to see the response shape.
 *
 * Other files import `callTool` (or `viktorToolsFetch`) from here; never fetch
 * the gateway directly: these wait out its 429s, a plain fetch fails each call
 * an integration pause refuses.
 */
import { v } from "convex/values";
import { billedToolAction } from "./viktorToolAccess";

declare const process: { env: Record<string, string | undefined> };

const VIKTOR_API_URL = process.env.VIKTOR_SPACES_API_URL!;
const PROJECT_NAME = process.env.VIKTOR_SPACES_PROJECT_NAME!;
const PROJECT_SECRET = process.env.VIKTOR_SPACES_PROJECT_SECRET!;
// Identifies this space across workspaces (project names are only unique per
// owner). Set at init; undefined on deployments that predate it, in which
// case the backend resolves the space from the name + secret.
const SPACE_ID = process.env.VIKTOR_AUTH_RESOURCE_ID;

export async function callTool<T>(
  role: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const response = await viktorToolsFetch(
    `${VIKTOR_API_URL}/api/viktor-spaces/tools/call`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: PROJECT_NAME,
        project_secret: PROJECT_SECRET,
        space_id: SPACE_ID,
        role,
        arguments: args,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }

  const json = await response.json();
  if (!json.success) {
    throw new Error(json.error ?? "Tool call failed");
  }
  return json.result as T;
}

export const quickAiSearch = billedToolAction({
  args: { query: v.string() },
  returns: v.string(),
  handler: async (_ctx, { query }) => {
    const result = await callTool<{ search_response: string }>(
      "quick_ai_search",
      {
        search_question: query,
      },
    );
    return result.search_response;
  },
});

export const generateImage = billedToolAction({
  args: {
    prompt: v.string(),
    aspectRatio: v.optional(
      v.union(
        v.literal("1:1"),
        v.literal("16:9"),
        v.literal("9:16"),
        v.literal("4:3"),
        v.literal("3:2"),
      ),
    ),
  },
  returns: v.string(),
  handler: async (_ctx, { prompt, aspectRatio }) => {
    const result = await callTool<{ response_text: string }>("text2im", {
      prompt,
      aspect_ratio: aspectRatio ?? "1:1",
    });
    return result.response_text;
  },
});

// Waits out a 429 and its Retry-After, then retries: the Viktor gateway's own (a
// paused integration, a per-Space rate limit) and an integration's 429 the gateway
// passed through (X-Viktor-Upstream-Status). At most 2 retries and 30 s of waiting
// in all, so a Convex action stays far inside its 10-minute limit; a wait that would
// end past that answers a 429 saying so. Any other response returns unchanged.
export async function viktorToolsFetch(
  ...request: Parameters<typeof fetch>
): Promise<Response> {
  const gate = await viktorToolHoldGate(request);
  if (gate instanceof Response) {
    return gate;
  }
  let waitedMs = gate.waitedMs;
  for (let attempt = 1; ; attempt++) {
    const sent = await viktorToolSend(gate.request, attempt, waitedMs);
    if (sent instanceof Response) {
      return sent;
    }
    waitedMs = sent.waitedMs;
    const response = sent.response;
    const waitMs = await viktorToolRetryWaitMs(response, attempt, waitedMs);
    if (waitMs instanceof Response) {
      return waitMs;
    }
    await response.arrayBuffer().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    waitedMs += waitMs;
  }
}

// Marks a retry with its attempt number, so the gateway can count the 429s a retry
// recovers. The first attempt goes out unchanged.
function withViktorToolAttempt(
  request: Parameters<typeof fetch>,
  attempt: number,
): Parameters<typeof fetch> {
  if (attempt === 1) {
    return request;
  }
  const [input, init] = request;
  const headers = new Headers(init?.headers);
  headers.set("X-Viktor-Tool-Attempt", String(attempt));
  return [input, { ...init, headers }];
}

async function viktorToolRetryWaitMs(
  response: Response,
  attempt: number,
  waitedMs: number,
): Promise<number | Response> {
  const upstream = response.headers.get("X-Viktor-Upstream-Status") === "429";
  const retryAfter = Number(response.headers.get("Retry-After") || Number.NaN);
  if (
    (response.status !== 429 && !upstream) ||
    attempt > 2 ||
    !(retryAfter >= 0)
  ) {
    return response;
  }
  const leftMs = 30_000 - waitedMs;
  const waitMs = Math.max(250, retryAfter * 1000);
  if (waitMs > leftMs) {
    const answer = (await response.text().catch(() => "")).slice(0, 1000);
    const error =
      `Viktor tool call gave up: ${upstream ? "the integration's API" : "the Viktor gateway"} ` +
      `asks to wait ${retryAfter} s, past the ${Math.floor(leftMs / 1000)} s left of this ` +
      `call's 30 s retry budget. Call again after that wait. Last answer: ${answer}`;
    return new Response(
      JSON.stringify({ success: false, error, detail: error }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(retryAfter),
        },
      },
    );
  }
  // Jitter spreads the calls a pause stopped together, never past the budget.
  return Math.min(leftMs, waitMs * (1 + Math.random() * 0.25));
}

/**
 * Keeps an answer that asks to wait (a 429 with its Retry-After, from the gateway or
 * an integration's 429 the gateway passed through) per tool role, for as long as it
 * asks. A later call of that role from this process inside the wait waits out the
 * rest when it fits the 30 s retry budget; past that it answers the same 429 here,
 * with the wait that is left, and is not sent: the gateway would refuse it. The next
 * call that is sent says in X-Viktor-Tool-Held-Back how many calls were held. Any
 * answer that is neither a hold nor a 5xx ends a hold set before its call was sent.
 */
type ViktorToolHold = {
  until: number;
  held: number;
  answer: string;
  armed: number;
};

const viktorToolHolds = new Map<string, ViktorToolHold>();
let viktorToolHoldsArmed = 0;

function viktorToolRole(request: Parameters<typeof fetch>): string | undefined {
  const body = request[1]?.body;
  if (typeof body !== "string") {
    return undefined;
  }
  try {
    const role: unknown = JSON.parse(body)?.role;
    return typeof role === "string" ? role : undefined;
  } catch {
    return undefined;
  }
}

async function viktorToolHoldGate(
  request: Parameters<typeof fetch>,
  spentMs = 0,
): Promise<Response | { request: Parameters<typeof fetch>; waitedMs: number }> {
  const role = viktorToolRole(request);
  let hold = role === undefined ? undefined : viktorToolHolds.get(role);
  if (role === undefined || hold === undefined) {
    return { request, waitedMs: spentMs };
  }
  let heldMs = spentMs;
  for (;;) {
    const leftMs = hold.until - Date.now();
    if (leftMs > 30_000 - heldMs) {
      if (heldMs === 0) {
        hold.held += 1;
      }
      const retryAfter = Math.ceil(leftMs / 1000);
      const error =
        `Viktor tool call not sent: an earlier call of '${role}' was asked to wait, and ` +
        `${retryAfter} s of that wait are left, past this call's 30 s retry budget. ` +
        `Call again after that wait. Last answer: ${hold.answer}`;
      return new Response(
        JSON.stringify({ success: false, error, detail: error }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(retryAfter),
          },
        },
      );
    }
    if (leftMs <= 0) {
      break;
    }
    if (heldMs === 0) {
      hold.held += 1;
    }
    const waitMs = Math.min(30_000 - heldMs, leftMs * (1 + Math.random() * 0.25));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    heldMs += waitMs;
    const current = viktorToolHolds.get(role);
    if (current === undefined || current === hold) {
      break;
    }
    hold = current;
  }
  const held = hold.held;
  hold.held = 0;
  if (viktorToolHolds.get(role) === hold) {
    viktorToolHolds.delete(role);
  }
  if (held === 0) {
    return { request, waitedMs: heldMs };
  }
  const [input, init] = request;
  const headers = new Headers(init?.headers);
  headers.set("X-Viktor-Tool-Held-Back", String(held));
  return { request: [input, { ...init, headers }], waitedMs: heldMs };
}

async function viktorToolNoteHold(
  request: Parameters<typeof fetch>,
  response: Response,
  sentAfterArmed: number,
): Promise<Response> {
  const role = viktorToolRole(request);
  if (role === undefined) {
    return response;
  }
  const upstream = response.headers.get("X-Viktor-Upstream-Status") === "429";
  if (response.status !== 429 && !upstream) {
    const hold = viktorToolHolds.get(role);
    if (
      response.status < 500 &&
      hold !== undefined &&
      hold.armed <= sentAfterArmed
    ) {
      viktorToolHolds.delete(role);
    }
    return response;
  }
  const retryAfter = Number(response.headers.get("Retry-After") || Number.NaN);
  if (
    !(retryAfter > 0) ||
    response.headers.get("X-Viktor-Retryable") === "false"
  ) {
    return response;
  }
  const until = Date.now() + retryAfter * 1000;
  const answer = (await response.clone().text().catch(() => "")).slice(0, 1000);
  const hold = viktorToolHolds.get(role);
  if (hold !== undefined && hold.until >= until) {
    return response;
  }
  viktorToolHoldsArmed += 1;
  viktorToolHolds.set(role, {
    until,
    held: hold?.held ?? 0,
    answer,
    armed: viktorToolHoldsArmed,
  });
  return response;
}

async function viktorToolSend(
  request: Parameters<typeof fetch>,
  attempt: number,
  waitedMs: number,
): Promise<Response | { response: Response; waitedMs: number }> {
  let sending = request;
  let spentMs = waitedMs;
  if (attempt > 1) {
    const gate = await viktorToolHoldGate(request, waitedMs);
    if (gate instanceof Response) {
      return gate;
    }
    sending = gate.request;
    spentMs = gate.waitedMs;
  }
  const sentAfterArmed = viktorToolHoldsArmed;
  const response = await fetch(...withViktorToolAttempt(sending, attempt));
  return {
    response: await viktorToolNoteHold(sending, response, sentAfterArmed),
    waitedMs: spentMs,
  };
}
