import { afterEach, describe, expect, it } from "vitest";
import { Catalog } from "../src/domain/catalog.js";
import { CloudflareChallengeError } from "../src/infra/errors.js";
import { assertNotChallenged, assertPageOk, challengeWaitMs, type AlzaBrowser } from "../src/infra/browser.js";
import { resolveLocale } from "../src/infra/locale.js";
import type { Page, Response } from "playwright";

const CHALLENGE = { "cf-mitigated": "challenge", server: "cloudflare" };
const MAIN_FRAME = { name: "main" };
const OTHER_FRAME = { name: "iframe" };

type FakeResponse = Response & { frameRef: unknown };

function fakeRes(status: number, headers: Record<string, string> = {}, nav = true, frame: unknown = MAIN_FRAME): FakeResponse {
  return {
    status: () => status,
    headers: () => headers,
    request: () => ({ isNavigationRequest: () => nav }),
    frame: () => frame,
    frameRef: frame,
  } as unknown as FakeResponse;
}

/**
 * A page whose Cloudflare challenge script later loads the URL again: `next`
 * are the responses the page receives after the challenge, in order.
 * `waitForResponse` resolves with the first one the predicate accepts, or
 * times out like Playwright does.
 */
function fakePage(next: FakeResponse[], title = "Okamžik…") {
  const calls = { waitForResponse: 0 };
  const page = {
    url: () => "https://www.alza.hu/search.htm?exps=rtx",
    title: async () => title,
    mainFrame: () => MAIN_FRAME,
    async waitForResponse(pred: (r: Response) => boolean, opts: { timeout: number }) {
      calls.waitForResponse++;
      const hit = next.find((r) => pred(r));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, Math.min(opts.timeout, 20)));
      throw new Error(`Timeout ${opts.timeout}ms exceeded while waiting for event "response"`);
    },
  };
  return { page: page as unknown as Page, calls };
}

afterEach(() => {
  delete process.env.ALZA_CHALLENGE_WAIT_MS;
});

describe("a Cloudflare challenge that clears by itself is not an error", () => {
  it("returns the reload's response when the challenge clears", async () => {
    const reload = fakeRes(200);
    const { page } = fakePage([reload]);
    await expect(assertNotChallenged(fakeRes(403, CHALLENGE), page, 1_000)).resolves.toBe(reload);
  });

  it("assertPageOk reads the reload, not the challenge's 403", async () => {
    const reload = fakeRes(200);
    const { page } = fakePage([reload]);
    await expect(assertPageOk(fakeRes(403, CHALLENGE), page)).resolves.toBe(reload);
  });

  it("a 404 after the challenge is a page too (unknown product), left to the caller", async () => {
    const reload = fakeRes(404);
    const { page } = fakePage([reload]);
    await expect(assertNotChallenged(fakeRes(403, CHALLENGE), page, 1_000)).resolves.toBe(reload);
  });

  it("another challenge, a subresource or an iframe navigation does not count as cleared", async () => {
    const { page } = fakePage([fakeRes(403, CHALLENGE), fakeRes(200, {}, false), fakeRes(200, {}, true, OTHER_FRAME)]);
    const err = await assertNotChallenged(fakeRes(403, CHALLENGE), page, 50).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudflareChallengeError);
    expect((err as Error).message).toMatch(/did not clear within 0 s/);
  });

  it("a challenge that does not clear is still the challenge error with its remedies", async () => {
    const { page } = fakePage([]);
    const err = await assertNotChallenged(fakeRes(403, CHALLENGE), page, 50).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudflareChallengeError);
    expect((err as Error).message).toMatch(/HTTP 403, cf-mitigated: challenge/);
    expect((err as Error).message).toMatch(/ALZA_PROXY_URL/);
  });

  it("ALZA_CHALLENGE_WAIT_MS=0 fails at once without waiting", async () => {
    process.env.ALZA_CHALLENGE_WAIT_MS = "0";
    const { page, calls } = fakePage([fakeRes(200)]);
    await expect(assertNotChallenged(fakeRes(403, CHALLENGE), page)).rejects.toBeInstanceOf(CloudflareChallengeError);
    expect(calls.waitForResponse).toBe(0);
  });

  it("ALZA_CHALLENGE_WAIT_MS: default 15 s, invalid values fall back to it", () => {
    expect(challengeWaitMs()).toBe(15_000);
    process.env.ALZA_CHALLENGE_WAIT_MS = "4000";
    expect(challengeWaitMs()).toBe(4_000);
    process.env.ALZA_CHALLENGE_WAIT_MS = "-1";
    expect(challengeWaitMs()).toBe(15_000);
    process.env.ALZA_CHALLENGE_WAIT_MS = "soon";
    expect(challengeWaitMs()).toBe(15_000);
  });

  it("search returns results when its page's challenge clears", async () => {
    const browser = {
      locale: resolveLocale("https://www.alza.hu"),
      async withPage<T>(fn: (p: unknown) => Promise<T>): Promise<T> {
        let current = "";
        const page = {
          goto: async (url: string) => {
            current = url;
            return fakeRes(403, CHALLENGE);
          },
          url: () => current,
          title: async () => "Okamžik…",
          mainFrame: () => MAIN_FRAME,
          waitForResponse: async (pred: (r: Response) => boolean) => {
            const r = fakeRes(200);
            if (!pred(r)) throw new Error("not cleared");
            return r;
          },
          waitForLoadState: async () => {},
          waitForSelector: async () => null,
          waitForTimeout: async () => {},
          evaluate: async () => [],
        };
        return fn(page);
      },
    } as unknown as AlzaBrowser;
    const result = await new Catalog(browser).searchProducts({ query: "rtx 5070", limit: 5 } as never);
    expect(result).toBeDefined();
  });
});
