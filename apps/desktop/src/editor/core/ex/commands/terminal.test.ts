/**
 * `:terminal`: the host is a fake the test answers by hand.
 */

import { describe, expect, it } from "vitest";
import type { TerminalHost } from "../../context";
import { flush } from "../../testing/pending";
import { vim, type Vim } from "../../testing/vim";
import { terminal } from "./terminal";

class FakeTerminal implements TerminalHost {
  opened = 0;
  private reject: ((error: Error) => void) | undefined;
  private resolve: (() => void) | undefined;
  openInContainer(): Promise<void> {
    this.opened++;
    return new Promise<void>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
  async answer(): Promise<void> {
    this.resolve?.();
    await flush();
  }
  async refuse(words: string): Promise<void> {
    this.reject?.(new Error(words));
    await flush();
  }
}

function terminalVim(notation: string): { v: Vim; host: FakeTerminal } {
  const v = vim(notation, { entries: [terminal] });
  const host = new FakeTerminal();
  Object.assign(v.services as object, { terminal: host });
  return { v, host };
}

describe(":terminal", () => {
  it("asks the host once and waits for it", async () => {
    const { v, host } = terminalVim("|a\nb");
    v.keys(":terminal<CR>");
    expect(host.opened).toBe(1);
    expect(v.engine.waiting).toBe(true);
    expect(v.engine.waitingFor).toMatchObject({
      server: "DevHub",
      what: "terminal",
    });
    await host.answer();
    expect(v.engine.waiting).toBe(false);
    expect(v.engine.message?.error).not.toBe(true);
    v.is("|a\nb");
  });

  it("is an error in the host's words when the Workspace has no container", async () => {
    const { v, host } = terminalVim("|a\nb");
    v.keys(":ter<CR>");
    await host.refuse("this Workspace has no container");
    expect(v.engine.message).toEqual({
      text: "E: DevHub: this Workspace has no container",
      error: true,
    });
    v.is("|a\nb");
  });

  it("opens nothing where it cannot wait", () => {
    const { v, host } = terminalVim("|a\nb");
    v.keys(":g/a/terminal<CR>");
    expect(v.engine.message?.text).toMatch(/^E/);
    v.keys(":normal :terminal\r");
    expect(host.opened).toBe(0);
  });

  it("takes no argument", () => {
    const { v, host } = terminalVim("|a");
    v.keys(":terminal ls<CR>");
    expect(host.opened).toBe(0);
    expect(v.engine.message?.text).toMatch(/^E488/);
  });
});
