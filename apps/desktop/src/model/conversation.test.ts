/**
 * The one fold of a conversation.
 *
 * main and the page both build a Transcript by folding events with
 * `applyEvent`, so what these tests pin is what both of them see: a stream
 * that grows and finalizes, a tool call that runs and ends, subagent entries
 * hanging off the call that started them, requests that open and close — and
 * the events that cannot be true, refused where they land instead of drawn.
 */

import { describe, it, expect } from "vitest";
import {
  EMPTY_TRANSCRIPT,
  type ToolEntry,
  type ConversationEvent,
  workState,
  attachedImages,
} from "./conversation.js";
import { conversationStatus } from "./conversationReadings.js";
import { tool } from "./conversation.testKit.js";

describe("an empty conversation", () => {
  it("is connecting, says nothing and knows nothing about its session", () => {
    expect(EMPTY_TRANSCRIPT.state).toEqual({ phase: "connecting" });
    expect(EMPTY_TRANSCRIPT.entries).toEqual([]);
    expect(EMPTY_TRANSCRIPT.requests).toEqual([]);
    expect(EMPTY_TRANSCRIPT.usage).toBeUndefined();
    expect(EMPTY_TRANSCRIPT.session.sessionId).toBeUndefined();
    expect(EMPTY_TRANSCRIPT.session.commands).toEqual([]);
    expect(conversationStatus(EMPTY_TRANSCRIPT)).toBe("unknown");
  });
});

describe("how a call's work is going", () => {
  const call = (fields: Partial<ToolEntry>): ToolEntry =>
    (tool("t1", fields) as Extract<ConversationEvent, { type: "entry" }>)
      .entry as ToolEntry;
  const subagent = (state: NonNullable<ToolEntry["spawns"]>["state"]) => ({
    label: "survey",
    prompt: "",
    model: undefined,
    state,
    takesMessages: false,
  });

  it("is the call's own status when it started nothing", () => {
    for (const status of [
      "running",
      "succeeded",
      "failed",
      "denied",
      "interrupted",
    ] as const)
      expect(workState(call({ status }))).toBe(status);
  });

  it("is the work a call started, running while it runs and ending as it ends", () => {
    const background = (state: NonNullable<ToolEntry["background"]>["state"]) =>
      call({ status: "succeeded", background: { state, summary: undefined } });
    expect(workState(background("running"))).toBe("running");
    expect(workState(background("succeeded"))).toBe("succeeded");
    expect(workState(background("failed"))).toBe("failed");
    expect(workState(background("unknown"))).toBe("unknown");
    expect(
      workState(call({ status: "succeeded", spawns: subagent("running") })),
    ).toBe("running");
    expect(
      workState(call({ status: "succeeded", spawns: subagent("idle") })),
    ).toBe("idle");
    // The work's end can arrive before the call's own result.
    expect(
      workState(call({ status: "running", spawns: subagent("failed") })),
    ).toBe("failed");
  });

  it("is the call's own failure, whatever it started", () => {
    expect(
      workState(call({ status: "interrupted", spawns: subagent("running") })),
    ).toBe("interrupted");
  });
});

describe("attached images", () => {
  it("are taken as the page's own bytes of a kind a model takes", () => {
    const image = {
      mediaType: "image/webp",
      source: { kind: "data", base64: "AAAA" },
      label: "a.webp",
    };
    expect(attachedImages([image])).toEqual([image]);
  });

  it("are refused, naming which, when one is anything else", () => {
    expect(() =>
      attachedImages([
        {
          mediaType: "image/png",
          source: { kind: "file", path: "/etc/passwd" },
          label: "x",
        },
      ]),
    ).toThrow(
      "attached image 0 is not the own bytes of an image a CLI takes (PNG, JPEG, GIF, WebP)",
    );
    expect(() =>
      attachedImages([
        {
          mediaType: "image/svg+xml",
          source: { kind: "data", base64: "A" },
          label: "x",
        },
      ]),
    ).toThrow(/attached image 0/);
    expect(() =>
      attachedImages([
        {
          mediaType: "image/png",
          source: { kind: "data", base64: "" },
          label: "empty.png",
        },
      ]),
    ).toThrow(/attached image 0/);
    expect(() => attachedImages(undefined)).toThrow(
      "attached images are not a list",
    );
  });
});
