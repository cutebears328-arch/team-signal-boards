import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("../convex/viktorToolAccess", () => ({
  billedToolAction: (definition: unknown) => definition,
}));

const { callTool, viktorToolsFetch } = await import("../convex/viktorTools");

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const realRandom = Math.random;
const realNow = Date.now;

let answers: Response[];
let attempts: (string | null)[];
let waits: number[];
let sent: { attempt: string | null; heldBack: string | null }[];
let clock = 1_000_000_000;

function answer(
  status: number,
  headers: Record<string, string> = {},
  body = "{}",
) {
  return new Response(body, { status, headers });
}

beforeEach(() => {
  answers = [];
  attempts = [];
  waits = [];
  sent = [];
  clock += 1_000_000_000;
  Date.now = () => clock;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    attempts.push(headers.get("X-Viktor-Tool-Attempt"));
    sent.push({
      attempt: headers.get("X-Viktor-Tool-Attempt"),
      heldBack: headers.get("X-Viktor-Tool-Held-Back"),
    });
    const next = answers.shift();
    if (!next) {
      throw new Error("no answer left");
    }
    return next;
  }) as typeof fetch;
  globalThis.setTimeout = ((resolve: () => void, ms: number) => {
    waits.push(ms);
    clock += ms;
    resolve();
    return 0;
  }) as unknown as typeof setTimeout;
  Math.random = () => 0.8;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
  Math.random = realRandom;
  Date.now = realNow;
});

describe("viktorToolsFetch", () => {
  test("keeps a Retry-After past 20 s that fits the budget, jitter capped at it", async () => {
    answers = [answer(429, { "Retry-After": "26" }), answer(200)];

    const response = await viktorToolsFetch("https://gateway/tools/call", {});

    expect(response.status).toBe(200);
    expect(attempts).toEqual([null, "2"]);
    expect(waits).toEqual([30_000]);
  });

  test("retries an integration's 429 the gateway passed through, after its wait", async () => {
    answers = [
      answer(200, { "Retry-After": "4", "X-Viktor-Upstream-Status": "429" }),
      answer(200, {}, '{"success":true,"result":{"ok":1}}'),
    ];

    const response = await viktorToolsFetch("https://gateway/tools/call", {});

    expect(await response.json()).toEqual({ success: true, result: { ok: 1 } });
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(4_000);
    expect(waits[0]).toBeLessThanOrEqual(5_000);
  });

  test("gives up with a clear 429 once a wait would end past the budget", async () => {
    answers = [
      answer(429, { "Retry-After": "20" }),
      answer(
        200,
        { "Retry-After": "9", "X-Viktor-Upstream-Status": "429" },
        "slow down",
      ),
    ];

    const response = await viktorToolsFetch("https://gateway/tools/call", {});

    expect(waits).toEqual([24_000]);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("9");
    const { error } = await response.json();
    expect(error).toContain("the integration's API asks to wait 9 s");
    expect(error).toContain(
      "past the 6 s left of this call's 30 s retry budget",
    );
    expect(error).toContain("Last answer: slow down");
  });

  test("a wait longer than the whole budget gives up without waiting", async () => {
    answers = [answer(429, { "Retry-After": "60" }, '{"detail":"paused"}')];

    const response = await viktorToolsFetch("https://gateway/tools/call", {});

    expect(waits).toEqual([]);
    expect(response.status).toBe(429);
    expect((await response.json()).error).toContain(
      "the Viktor gateway asks to wait 60 s",
    );
  });

  test("other answers return unchanged", async () => {
    answers = [answer(200, {}, "plain"), answer(429, {}, "no wait named")];

    expect(
      await (await viktorToolsFetch("https://gateway/tools/call", {})).text(),
    ).toBe("plain");
    const refused = await viktorToolsFetch("https://gateway/tools/call", {});
    expect([refused.status, await refused.text()]).toEqual([
      429,
      "no wait named",
    ]);
    expect(waits).toEqual([]);
  });

  test("stops after two retries", async () => {
    answers = [
      answer(429, { "Retry-After": "1" }),
      answer(429, { "Retry-After": "1" }),
      answer(429, { "Retry-After": "1" }, "still limited"),
    ];

    const response = await viktorToolsFetch("https://gateway/tools/call", {});

    expect(attempts).toEqual([null, "2", "3"]);
    expect(await response.text()).toBe("still limited");
  });
});

describe("calls made during a hold", () => {
  const heldAnswer = (seconds: number, headers: Record<string, string> = {}) =>
    answer(
      429,
      { "Retry-After": String(seconds), ...headers },
      JSON.stringify({ detail: "Calls to 'mcp_x' from this space are paused" }),
    );
  const ok = () =>
    answer(200, {}, JSON.stringify({ success: true, result: { ok: 1 } }));
  const toolCall = (role: string) =>
    viktorToolsFetch("https://gateway/tools/call", {
      method: "POST",
      body: JSON.stringify({ role, arguments: {} }),
    });

  test("a call inside a hold past the budget is answered here, not sent", async () => {
    answers = [heldAnswer(600)];
    await callTool("mcp_x").catch(() => undefined);
    clock += 100_000;

    const response = await toolCall("mcp_x");

    expect(sent).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("500");
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.detail).toBe(body.error);
    expect(body.error).toContain("Viktor tool call not sent");
    expect(body.error).toContain("500 s of that wait are left");
    expect(body.error).toContain("paused");
    const error = await callTool("mcp_x").catch((caught: unknown) => caught);
    expect(sent).toHaveLength(1);
    expect((error as Error).message).toStartWith("HTTP 429: ");
    expect((error as Error).message).toContain("Viktor tool call not sent");
  });
  test("the hold is kept to its end, then the next call is sent and says how many were held", async () => {
    answers = [heldAnswer(600)];
    await callTool("mcp_x").catch(() => undefined);
    for (const step of [100_000, 300_000, 169_000]) {
      clock += step;
      await callTool("mcp_x").catch(() => undefined);
    }
    expect(sent).toHaveLength(1);
    clock += 31_001;
    answers = [ok()];

    const result = await callTool("mcp_x");

    expect(result).toEqual({ ok: 1 });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ attempt: null, heldBack: "3" });
    answers = [ok()];
    await callTool("mcp_x");
    expect(sent[2]).toEqual({ attempt: null, heldBack: null });
  });

  test("a call inside a hold that ends within the budget waits out the rest, then is sent once", async () => {
    answers = [heldAnswer(60)];
    await callTool("mcp_x").catch(() => undefined);
    clock += 45_000;
    answers = [ok()];

    const result = await callTool("mcp_x");

    expect(result).toEqual({ ok: 1 });
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(15_000);
    expect(waits[0]).toBeLessThanOrEqual(30_000);
    expect(sent).toEqual([
      { attempt: null, heldBack: null },
      { attempt: null, heldBack: "1" },
    ]);
  });

  test("a hold that comes back inside a waited call still gets the retry helper", async () => {
    answers = [heldAnswer(60)];
    await callTool("mcp_x").catch(() => undefined);
    clock += 50_000;
    answers = [heldAnswer(5), ok()];

    expect(await callTool("mcp_x")).toEqual({ ok: 1 });
    expect(sent.map(call => call.attempt)).toEqual([null, null, "2"]);
  });

  test("other tools are not held", async () => {
    answers = [heldAnswer(600)];
    await callTool("mcp_x").catch(() => undefined);
    answers = [ok()];

    expect(await callTool("mcp_y")).toEqual({ ok: 1 });
    expect(sent).toHaveLength(2);
  });

  test("an integration's 429 the gateway passed through holds the tool too", async () => {
    answers = [
      answer(
        200,
        { "Retry-After": "120", "X-Viktor-Upstream-Status": "429" },
        JSON.stringify({ success: true, result: { status_code: 429 } }),
      ),
    ];
    await callTool("mcp_x").catch(() => undefined);

    const response = await toolCall("mcp_x");

    expect(sent).toHaveLength(1);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("120");
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain("Viktor tool call not sent");
    expect(body.error).toContain("120 s of that wait are left");
  });
  test("answers that ask no wait hold nothing", async () => {
    answers = [
      answer(429, {}, "no wait named"),
      ok(),
      answer(500, { "Retry-After": "60" }),
      ok(),
    ];

    await callTool("mcp_x").catch(() => undefined);
    expect(await callTool("mcp_x")).toEqual({ ok: 1 });
    await callTool("mcp_x").catch(() => undefined);
    expect(await callTool("mcp_x")).toEqual({ ok: 1 });
    expect(sent).toHaveLength(4);
  });

  test("a real failure after a hold is returned as it is and ends the hold", async () => {
    answers = [heldAnswer(40)];
    await callTool("mcp_x").catch(() => undefined);
    clock += 20_000;
    answers = [
      answer(200, {}, JSON.stringify({ success: false, error: "boom" })),
      ok(),
    ];

    const error = await callTool("mcp_x").catch((caught: unknown) => caught);
    expect((error as Error).message).toBe("boom");
    expect(await callTool("mcp_x")).toEqual({ ok: 1 });
    expect(waits).toEqual([24_000]);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual({ attempt: null, heldBack: "1" });
    expect(sent[2]).toEqual({ attempt: null, heldBack: null });
  });
  test("a 429 marked not retryable is not kept: it is not retried and the next call of that tool is sent", async () => {
    answers = [
      answer(
        429,
        {
          "Retry-After": "900",
          "X-Viktor-Error-Class": "not_found",
          "X-Viktor-Retryable": "false",
        },
        JSON.stringify({
          detail: {
            error_class: "not_found",
            retryable: false,
            retry_after_seconds: 900,
            error: "Calls to 'mcp_x' with these arguments are paused",
          },
        }),
      ),
    ];

    const error = await callTool("mcp_x").catch((caught: unknown) => caught);

    expect((error as Error).message).toStartWith("HTTP 429: ");
    expect((error as Error).message).toContain(
      "with these arguments are paused",
    );
    expect(waits).toEqual([]);
    expect(sent).toHaveLength(1);
    clock += 1_000;
    answers = [ok()];

    expect(await callTool("mcp_x", { id: "fixed" })).toEqual({ ok: 1 });
    expect(waits).toEqual([]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ attempt: null, heldBack: null });
  });
});

describe("a hold made longer while a call waits it out", () => {
  const heldAnswer = (seconds: number) =>
    answer(
      429,
      { "Retry-After": String(seconds) },
      JSON.stringify({ detail: "Calls to 'mcp_x' from this space are paused" }),
    );
  const ok = () =>
    answer(200, {}, JSON.stringify({ success: true, result: { ok: 1 } }));
  const flush = () => new Promise(resolve => realSetTimeout(resolve, 0));
  let timers: (() => void)[];

  beforeEach(() => {
    timers = [];
    Math.random = () => 0;
    globalThis.setTimeout = ((resolve: () => void, ms: number) => {
      waits.push(ms);
      timers.push(() => {
        clock += ms;
        resolve();
      });
      return 0;
    }) as unknown as typeof setTimeout;
  });

  async function holdThenExtend(extendSeconds: number) {
    let releaseB!: (response: Response) => void;
    answers = [
      new Promise<Response>(resolve => {
        releaseB = resolve;
      }) as unknown as Response,
      heldAnswer(40),
    ];
    const b = viktorToolsFetch("https://gateway/tools/call", {
      method: "POST",
      body: JSON.stringify({ role: "mcp_x", arguments: {} }),
    });
    await flush();
    await callTool("mcp_x").catch(() => undefined);
    clock += 25_000;
    const a = callTool("mcp_x").catch((caught: unknown) => caught);
    await flush();
    expect(waits).toEqual([15_000]);
    releaseB(heldAnswer(extendSeconds));
    await flush();
    timers.shift()!();
    await flush();
    return { a, b };
  }

  test("past the budget, the waiting call answers the longer hold's 429 and is not sent", async () => {
    const { a, b } = await holdThenExtend(600);

    const error = await a;
    expect(sent).toHaveLength(2);
    expect((error as Error).message).toStartWith("HTTP 429: ");
    expect((error as Error).message).toContain("Viktor tool call not sent");
    expect((error as Error).message).toContain("585 s of that wait are left");
    expect((await b).status).toBe(429);
  });

  test("within the budget, the waiting call waits out the longer hold too, then is sent once", async () => {
    const { a } = await holdThenExtend(25);
    expect(waits[0]).toBe(15_000);
    expect(waits.at(-1)).toBe(10_000);
    answers = [ok()];
    timers.pop()!();

    expect(await a).toEqual({ ok: 1 });
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ attempt: null, heldBack: "1" });
  });
});

describe("calls in flight while a hold changes", () => {
  const heldAnswer = (seconds: number) =>
    answer(
      429,
      { "Retry-After": String(seconds) },
      JSON.stringify({ detail: "Calls to 'mcp_x' from this space are paused" }),
    );
  const ok = () =>
    answer(200, {}, JSON.stringify({ success: true, result: { ok: 1 } }));
  const flush = () => new Promise(resolve => realSetTimeout(resolve, 0));
  const toolCall = (role: string) =>
    viktorToolsFetch("https://gateway/tools/call", {
      method: "POST",
      body: JSON.stringify({ role, arguments: {} }),
    });
  let timers: (() => void)[];

  beforeEach(() => {
    timers = [];
    Math.random = () => 0;
    globalThis.setTimeout = ((resolve: () => void, ms: number) => {
      waits.push(ms);
      timers.push(() => {
        clock += ms;
        resolve();
      });
      return 0;
    }) as unknown as typeof setTimeout;
  });

  function inFlight() {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => {
      release = resolve;
    }) as unknown as Response;
    return { pending, release };
  }

  async function settledNow(call: Promise<Response>) {
    let settled: Response | undefined;
    void call.then(response => {
      settled = response;
    });
    await flush();
    return settled;
  }

  test("a shorter hold read after a longer one does not shorten it", async () => {
    const short = inFlight();
    const long = inFlight();
    answers = [short.pending, long.pending];
    void toolCall("mcp_x");
    void toolCall("mcp_x");
    await flush();
    let closeShortBody!: () => void;
    const shortBody = new ReadableStream<Uint8Array>({
      start(controller) {
        closeShortBody = () => {
          controller.enqueue(new TextEncoder().encode("{}"));
          controller.close();
        };
      },
    });
    short.release(
      new Response(shortBody, { status: 429, headers: { "Retry-After": "5" } }),
    );
    await flush();
    long.release(heldAnswer(600));
    await flush();
    closeShortBody();
    await flush();

    const next = await settledNow(toolCall("mcp_x"));

    expect(sent).toHaveLength(2);
    expect(next?.status).toBe(429);
    expect(next?.headers.get("Retry-After")).toBe("600");
  });

  test("a success sent before a hold was set does not end it", async () => {
    const early = inFlight();
    answers = [early.pending, heldAnswer(600), ok()];
    const earlyCall = toolCall("mcp_x");
    await flush();
    await toolCall("mcp_x");
    early.release(ok());
    expect((await earlyCall).status).toBe(200);

    const next = await settledNow(toolCall("mcp_x"));

    expect(sent).toHaveLength(2);
    expect(next?.status).toBe(429);
    expect(next?.headers.get("Retry-After")).toBe("600");
  });

  test("a retry is not sent into a hold another call made longer while it waited", async () => {
    const other = inFlight();
    answers = [other.pending, heldAnswer(5), ok()];
    void toolCall("mcp_x");
    await flush();
    const retried = callTool("mcp_x").catch((caught: unknown) => caught);
    await flush();
    expect(waits).toEqual([5_000]);
    other.release(heldAnswer(600));
    await flush();
    timers.shift()!();
    await flush();

    const error = await retried;
    expect(sent).toHaveLength(2);
    expect((error as Error).message).toStartWith("HTTP 429: ");
    expect((error as Error).message).toContain("Viktor tool call not sent");
    expect((error as Error).message).toContain("595 s of that wait are left");
  });
});
