// @vitest-environment jsdom
/**
 * The phone's page as it starts (`main.tsx`, `pageStart.ts`): it is never an
 * empty page. A phone reloading as it comes back from the background often
 * asks before its network is back; that request failing, hanging, or meeting
 * a 502 from the server in front of DevHub drew nothing at all, which on a
 * phone in dark mode is a black screen (statiolake/project-items#136).
 */

import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { START_TIMEOUT_MS, checkSession, redeemSignInCode } from "./pageStart";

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

beforeEach(() => {
  // The page opens its stream only once signed in; none of these get there.
  vi.stubGlobal(
    "EventSource",
    class {
      constructor() {
        throw new Error(
          "the stream is not opened before the page is signed in",
        );
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the phone's page as it starts", { timeout: 30_000 }, () => {
  it("says DevHub cannot be reached when the sign-in check fails, with a way to try again", async () => {
    await loadPage(() => Promise.reject(new TypeError("Load failed")));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("DevHub cannot be reached");
    expect(alert.textContent).toContain("Load failed");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(document.getElementById("root")?.textContent).not.toBe("");
  });

  it("says it is connecting from its first moment, while a check has not answered", async () => {
    await loadPage(hangs);
    expect(screen.getByRole("status").textContent).toBe(
      "Connecting to DevHub…",
    );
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
        json(401, { error: "Sign in by scanning the QR code in DevHub." }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Sign in by scanning the QR code in DevHub.",
      ),
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("pageStart", () => {
  it("says a check that hangs has failed once its time is up", async () => {
    expect(await checkSession({ fetch: hangs, timeoutMs: 20 })).toEqual({
      kind: "unreachable",
      message: "DevHub did not answer within 0.02 s.",
    });
    expect(START_TIMEOUT_MS).toBe(15_000);
  });

  it("reads a session that answers as signed in", async () => {
    expect(
      await checkSession({ fetch: () => Promise.resolve(json(200, {})) }),
    ).toEqual({ kind: "signed-in" });
  });

  it("keeps a refused code apart from a code that could not be sent", async () => {
    expect(
      await redeemSignInCode("x", {
        fetch: () => Promise.resolve(json(401, { error: "expired" })),
      }),
    ).toEqual({ kind: "signed-out", message: "expired" });
    expect(
      await redeemSignInCode("x", {
        fetch: () => Promise.reject(new TypeError("Failed to fetch")),
      }),
    ).toEqual({
      kind: "unreachable",
      message: "DevHub cannot be reached (Failed to fetch).",
    });
  });
});
