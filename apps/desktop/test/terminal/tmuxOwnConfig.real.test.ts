/** DevHub's own startup config, refused by the tmux it carries. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { needs } from "../../src/model/needs.testKit";
import { lacksTmux } from "../tmuxSockets";
import { fixture, serverUp, stopFixtures } from "./tmuxRuntime.testKit";

const refused = vi.hoisted(() => ({ before: "" }));
vi.mock(import("../../src/main/pty/tmux/serverConfig"), async (original) => {
  const real = await original();
  return {
    ...real,
    serverConfig: () => refused.before + real.serverConfig(),
  };
});

afterEach(() => {
  refused.before = "";
  stopFixtures();
});

describe("the start of DevHub's server", needs(lacksTmux), () => {
  it.each([
    ["a setting", "set -s nosuch 1 ; ", "invalid option: nosuch"],
    ["a command", "nosuch\n", "unknown command: nosuch"],
  ])(
    "says %s of its own startup config that its tmux refuses as DevHub's fault, and leaves no server",
    async (_what, before, words) => {
      const test = fixture("ownconfig");
      refused.before = `set -s exit-empty off ; ${before}`;
      for (const _time of [1, 2]) {
        const failure = await serverUp(test).then(
          () => undefined,
          (thrown: unknown) => thrown as Error,
        );
        expect(failure?.message).toContain("DevHub's own startup config");
        expect(failure?.message).toContain(words);
        expect(failure?.message).not.toContain("devhub-tmux-bootstrap");
      }
      refused.before = "";
      await serverUp(test);
    },
  );
});
