// @vitest-environment jsdom
/**
 * The phone's page as it starts (`main.tsx`, `pageStart.ts`): it is never an
 * empty page. A phone reloading as it comes back from the background often
 * asks before its network is back; that request failing, hanging, or meeting
 * a 502 from the server in front of DevHub drew nothing at all, which on a
 * phone in dark mode is a black screen.
 */

import { hushed } from "../model/console.testKit";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  START_TIMEOUT_MS,
  askStream,
  checkSession,
  beginSignedIn,
  redeemSignInCode,
  signOut,
} from "./pageStart";
import { openEventStream } from "./eventStream";
import { ANOTHER_BUILD, PAGE_BUILD, PAGE_SECRET } from "../ipc/webWire";
import { errorWire } from "../model/failure";
import { Refusal } from "../model/refusal";
import { fakeOf } from "../model/fake.testKit";

const reloadPage = vi.hoisted(() => vi.fn());
vi.mock("../shell/pageReload", () => ({ reloadPage }));

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Load the page afresh, as a reload does, with `fetch` answering as given. */
async function loadPage(answer: Fetch): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>';
  vi.stubGlobal("fetch", vi.fn(answer));
  vi.resetModules();
  await act(async () => {
    await import("./main");
  });
}

/** A request that never comes back until it is aborted. */
const hangs: Fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("The operation was aborted.", "AbortError")),
    );
  });

/** What DevHub answers a refused request with: the refusal's wire. */
const refusal = (words: string) => errorWire(new Refusal(words));

afterEach(() => {
  reloadPage.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  window.localStorage.clear();
});

describe("the phone's page as it starts", { timeout: 30_000 }, () => {
  it("says DevHub cannot be reached when the sign-in check fails, with a way to try again", async () => {
    await loadPage(() => Promise.reject(new TypeError("Load failed")));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("DevHub に接続できません。");
    expect(alert.textContent).not.toContain("Load failed");
    expect(screen.getByRole("button", { name: "再試行" })).toBeTruthy();
    expect(document.getElementById("root")?.textContent).not.toBe("");
  });

  it("says it is connecting from its first moment, while a check has not answered", async () => {
    await loadPage(hangs);
    expect(screen.getByRole("status").textContent).toBe("DevHub に接続中…");
  });

  it("does not send the person to a QR code for a 502 from the server in front of DevHub", async () => {
    await loadPage(() =>
      Promise.resolve(new Response("Bad Gateway", { status: 502 })),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("HTTP 502");
    expect(screen.queryByText(/Show QR code/u)).toBeNull();
  });

  it("asks for a sign-in only when DevHub says the phone is not signed in", async () => {
    await loadPage(() =>
      Promise.resolve(
        json(401, {
          error: refusal(
            "DevHub の QR コードを読み取ってサインインしてください。",
          ),
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "DevHub の QR コードを読み取ってサインインしてください。",
      ),
    );
    expect(screen.queryByRole("button", { name: "再試行" })).toBeNull();
  });
});

describe("DevHub's theme on a page that is signed out", () => {
  it("is had anew when light or dark changes: nothing else tells the page of it", async () => {
    const appearance = new EventTarget();
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        (query.includes("prefers-color-scheme")
          ? appearance
          : Object.assign(new EventTarget(), {
              matches: false,
            })) as MediaQueryList,
    );
    await loadPage(() =>
      Promise.resolve(
        json(401, { error: refusal("サインインしてください。") }),
      ),
    );
    await screen.findByText("サインインしてください。");
    expect(reloadPage).not.toHaveBeenCalled();
    appearance.dispatchEvent(new Event("change"));
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });
});

describe("a page of another build than DevHub", () => {
  /** How the browser came by the page. */
  const loadedBy = (type: string | undefined) =>
    vi
      .spyOn(performance, "getEntriesByType")
      .mockReturnValue(
        type === undefined
          ? []
          : [
              fakeOf<PerformanceNavigationTiming>(
                "PerformanceNavigationTiming",
                { type },
              ),
            ],
      );
  const refused: Fetch = () =>
    Promise.resolve(json(ANOTHER_BUILD, { error: refusal("版が違います。") }));

  it.each(["navigate", "back_forward"])(
    "is loaded again when the browser had kept it (%s)",
    async (type) => {
      loadedBy(type);
      await loadPage(refused);
      await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each(["reload", undefined])(
    "says so, and is loaded again only by the person, when it was loaded again (%s)",
    async (type) => {
      loadedBy(type);
      await loadPage(refused);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("DevHub と版が違います。");
      expect(reloadPage).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "再試行" }));
      expect(reloadPage).toHaveBeenCalledTimes(1);
    },
  );

  it("says its build with what it asks", async () => {
    document.head.innerHTML = `<meta name="${PAGE_BUILD}" content="b/1" />`;
    const asked: string[] = [];
    await loadPage((path) => {
      asked.push(path);
      return refused(path);
    });
    document.head.innerHTML = "";
    expect(asked).toEqual([`/api/session?${PAGE_BUILD}=b%2F1`]);
  });

  it("is told so of all it asks to begin with, and never takes it for a sign-in that ended", async () => {
    const another = { kind: "another-build", message: "版が違います。" };
    expect(await checkSession({ fetch: refused })).toEqual(another);
    expect(await redeemSignInCode("x", { fetch: refused })).toEqual(another);
    expect(await askStream("S1", "1", { fetch: refused })).toEqual(another);
    expect(await signOut({ fetch: refused })).toEqual(another);
  });

  it("takes the same status without DevHub's words for a server in front of it", async () => {
    const answer = () => new Response("no", { status: ANOTHER_BUILD });
    expect(
      await checkSession({ fetch: () => Promise.resolve(answer()) }),
    ).toMatchObject({ kind: "unreachable" });
  });
});

describe("pageStart", () => {
  it("says a check that hangs has failed once its time is up", async () => {
    expect(await checkSession({ fetch: hangs, timeoutMs: 1_000 })).toEqual({
      kind: "unreachable",
      message: "DevHub が 1 秒以内に応答しませんでした。",
      silent: true,
    });
    expect(START_TIMEOUT_MS).toBe(15_000);
  });

  it("lets a phone that is signed in in, whose link's code was used before", async () => {
    const used = json(401, {
      error: refusal("この QR コードは期限切れか、すでに使われています。"),
    });
    const answering = (session: () => Response) => (path: string) =>
      Promise.resolve(
        path.startsWith("/api/signin") ? used.clone() : session(),
      );
    expect(
      await beginSignedIn("x", { fetch: answering(() => json(200, {})) }),
    ).toEqual({ kind: "signed-in" });
    // One that is not is told of its code.
    expect(
      await beginSignedIn("x", {
        fetch: answering(() =>
          json(401, { error: refusal("サインインしてください。") }),
        ),
      }),
    ).toMatchObject({
      kind: "signed-out",
      message: "この QR コードは期限切れか、すでに使われています。",
    });
  });

  it("reads a session that answers as signed in", async () => {
    expect(
      await checkSession({ fetch: () => Promise.resolve(json(200, {})) }),
    ).toEqual({ kind: "signed-in" });
  });

  it("keeps a refused code apart from a code that could not be sent", async () => {
    expect(
      await redeemSignInCode("x", {
        fetch: () =>
          Promise.resolve(json(401, { error: refusal("期限切れです。") })),
      }),
    ).toEqual({ kind: "signed-out", message: "期限切れです。" });
    expect(
      await redeemSignInCode("x", {
        fetch: () => Promise.reject(new TypeError("Failed to fetch")),
      }),
    ).toEqual({
      kind: "unreachable",
      message: "DevHub に接続できません。",
      silent: false,
    });
  });

  it("keeps its half of the sign-in, says it in a header alone, and forgets it signed out", async () => {
    const asked: { address: string; said: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((address: string, init: RequestInit) => {
        const said = new Headers(init.headers).get(PAGE_SECRET);
        asked.push({ address, said });
        return Promise.resolve(json(200, { secret: "half" }));
      }),
    );
    expect(await redeemSignInCode("x")).toEqual({ kind: "signed-in" });
    await checkSession();
    await askStream("S1", "1");
    openEventStream(["v1"]).close();
    await signOut();
    await checkSession();
    expect(asked.map(({ said }) => said)).toEqual([
      null,
      "half",
      "half",
      "half",
      "half",
      null,
    ]);
    expect(asked[3]?.address).toBe(`/api/events?${PAGE_BUILD}=&has=v1`);
    for (const { address } of asked) expect(address).not.toContain("half");
  });

  it("says why it cannot sign in where the browser keeps nothing for pages", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });
    hushed("warn");
    const answer = () => Promise.resolve(json(200, { secret: "half" }));
    expect(await redeemSignInCode("x", { fetch: answer })).toMatchObject({
      kind: "signed-out",
      message: expect.stringContaining("保存できないため") as string,
    });
  });

  it("says a sign-out DevHub did not hear of did not happen", async () => {
    expect(
      await signOut({ fetch: () => Promise.resolve(json(200, {})) }),
    ).toMatchObject({ kind: "signed-out" });
    expect(
      await signOut({ fetch: () => Promise.resolve(json(401, {})) }),
    ).toMatchObject({ kind: "signed-out" });
    expect(await signOut({ fetch: hangs, timeoutMs: 20 })).toMatchObject({
      kind: "unreachable",
    });
  });
});
