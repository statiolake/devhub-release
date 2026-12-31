// @vitest-environment jsdom
/**
 * What is typed at a file still being read (`heldTyping.ts`), in the Editor's
 * page driven whole.
 */

import { describe, expect, it } from "vitest";
import {
  settled,
  TestEditor,
  A,
  ONE,
  pageUnderJsdom,
} from "./controller.testKit";

pageUnderJsdom();

describe("typing at a file being read", () => {
  it("holds the keys typed while it is read, and gives them in order once it is", async () => {
    const e = new TestEditor({ files: { [A]: ONE } });
    e.reads.hold();
    e.openUnread({ on: { kind: "file", path: A } });
    e.keys("jx");
    await settled();
    expect(e.text).toBe("");
    e.reads.release();
    await settled();
    expect(e.text).toBe("one\nwo\nthree");
  });

  it("opens the command line at once, and gives the keys before it once it is left", async () => {
    const e = new TestEditor({ files: { [A]: ONE } });
    e.reads.hold();
    e.openUnread({ on: { kind: "file", path: A } });
    e.keys("jx:");
    expect(e.controller.chrome.now().awaited).toBe(":");
    const line = e.drawLine();
    e.reads.release();
    await settled();
    // The keys are the line's while it is open.
    expect(e.controller.chrome.now().awaited).toBe(":");
    expect(e.text).toBe("one\ntwo\nthree");
    line.cancel();
    expect(e.text).toBe("one\nwo\nthree");
  });

  it("runs a line on the text after the keys typed before it", async () => {
    const e = new TestEditor({ files: { [A]: ONE } });
    e.reads.hold();
    e.openUnread({ on: { kind: "file", path: A } });
    e.keys("jx:");
    const line = e.drawLine();
    e.reads.release();
    await settled();
    line.submit("s/wo/we/");
    expect(e.text).toBe("one\nwe\nthree");
  });
});
