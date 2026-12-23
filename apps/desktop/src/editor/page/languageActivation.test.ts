/** `language:<id>` activation from the Editor page (`languageActivation.ts`). */

import { describe, expect, it } from "vitest";
import type { RpcPeer } from "../../ipc/extensionHost";
import { LanguageActivation } from "./languageActivation";
import { fakeOf } from "../../model/fake.testKit";

/** A port to the broker that records `ext/activate` and answers as `answer` says. */
function port(
  answer: (event: string) => Promise<unknown> = () =>
    Promise.resolve({ activated: [] }),
) {
  const events: string[] = [];
  const peer = {
    closed: false,
    request: (method: string, params: { event: string }) => {
      expect(method).toBe("ext/activate");
      events.push(params.event);
      return answer(params.event);
    },
  };
  return { events, peer, rpc: fakeOf<RpcPeer>("RpcPeer", peer) };
}

describe("language activation from the Editor page", () => {
  it("tells the broker each language once per port, the open ones again on a new port", () => {
    const failures: string[] = [];
    const activation = new LanguageActivation((text) => failures.push(text));
    // Before the port: held.
    activation.languages(["rust", "markdown", "rust"]);
    const first = port();
    activation.connect(first.rpc);
    expect(first.events).toEqual(["language:rust", "language:markdown"]);
    // The same buffers again, or one more of a language told: nothing.
    activation.languages(["markdown", "rust"]);
    activation.languages(["rust"]);
    expect(first.events).toHaveLength(2);
    activation.languages(["rust", "go"]);
    expect(first.events).toEqual([
      "language:rust",
      "language:markdown",
      "language:go",
    ]);
    // The UI host started again: the languages open now, on its new port.
    const second = port();
    activation.connect(second.rpc);
    expect(second.events).toEqual(["language:rust", "language:go"]);
    expect(failures).toEqual([]);
  });

  it("says a part that did not start, and tells no id a manifest cannot name", async () => {
    const failures: string[] = [];
    const activation = new LanguageActivation((text) => failures.push(text));
    const broker = port((event) =>
      event === "language:rust"
        ? Promise.reject(new Error("the ui part of sample is down"))
        : Promise.resolve({ activated: [] }),
    );
    activation.connect(broker.rpc);
    activation.languages(["rust", "c sharp", ""]);
    expect(broker.events).toEqual(["language:rust"]);
    await expect
      .poll(() => failures)
      .toEqual([
        "rust 用の拡張機能が起動しませんでした: the ui part of sample is down",
      ]);
  });
});
