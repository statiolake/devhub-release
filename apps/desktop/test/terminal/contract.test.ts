/**
 * The terminal wire contract: attach, detach, control and their refusals.
 *
 * The requests and the receipt are the fixture's beside this file.
 */

import { describe, expect, it } from "vitest";
import {
  TERMINAL_CALLS,
  TERMINAL_PROTOCOL_VERSION,
} from "../../src/ipc/terminal";
import { validateControlRequest } from "../../src/ipc/terminalControl";
import fixture from "./terminal-v1.fixture.json" with { type: "json" };

const ID = "0b7c8e2a-4f1d-4c3e-9a6b-2d5e8f1a3c4b";
const { attach, detach } = fixture.requests;
const { schemaVersion: _version, ...identity } = detach;

/** What is no surface's key, no size, and so on: refused wherever it is given. */
const NO_SURFACE = [
  "",
  7,
  undefined,
  "shell",
  "agent:",
  "agent:1",
  `agent:${ID} `,
  `page:${ID}`,
  `page:${ID}:rabcd1234:x`,
  `page:${ID}:x`,
  `page:${ID}:rabcd1234\n`,
  `page:${"x".repeat(300)}`,
  "/var/folders/session",
  "workspace terminal",
  // The Workspace's one terminal before its layout of PTYs: gone.
  `workspace-terminal:${ID}`,
  "agent:not-a-uuid",
  `page:${ID}:rabcd1234\0`,
];
const NO_COUNT = [0, -1, 1.5, "3", Number.NaN, 2 ** 53, undefined, null];
const but = <T extends object>(
  base: T,
  field: keyof T,
  values: readonly unknown[],
): readonly unknown[] => values.map((value) => ({ ...base, [field]: value }));

describe("what a page may ask of a terminal", () => {
  it("is what it sends, whole", () => {
    expect(fixture.protocolVersion).toBe(TERMINAL_PROTOCOL_VERSION);
    expect(TERMINAL_CALLS.attach.heard(["c", attach])).toEqual(["c", attach]);
    expect(TERMINAL_CALLS.detach.heard(["c", detach])).toEqual(["c", detach]);
    const agent = { ...attach, surfaceKey: `agent:${ID}` };
    expect(TERMINAL_CALLS.attach.heard(["c", agent])).toEqual(["c", agent]);
  });

  it("attaches nothing else", () => {
    for (const given of [
      undefined,
      null,
      [],
      "x",
      { ...attach, more: 1 },
      ...but(attach, "schemaVersion", [0, 2, "1", undefined]),
      ...but(attach, "surfaceKey", NO_SURFACE),
      ...but(attach, "targetGeneration", [1, "0", undefined]),
      ...but(attach, "cols", [...NO_COUNT, 501]),
      ...but(attach, "rows", [...NO_COUNT, 501]),
      ...but(attach, "pixelWidth", [-1, 1.5, 10_001, "1", undefined]),
      ...but(attach, "pixelHeight", [-1, 1.5, 10_001, "1", undefined]),
    ])
      expect(
        () => TERMINAL_CALLS.attach.heard(["c", given]),
        JSON.stringify(given),
      ).toThrow();
  });

  it("detaches and controls by a whole identity alone", () => {
    const message = { kind: "ack", seq: 1 };
    for (const wrong of [
      { more: 1 },
      ...NO_SURFACE.map((surfaceKey) => ({ surfaceKey })),
      ...NO_COUNT.map((targetGeneration) => ({ targetGeneration })),
      ...["", "0123", `${identity.attachmentId}0`, 3, undefined].map(
        (attachmentId) => ({ attachmentId }),
      ),
    ]) {
      const said = JSON.stringify(wrong);
      expect(
        () => TERMINAL_CALLS.detach.heard(["c", { ...detach, ...wrong }]),
        said,
      ).toThrow();
      expect(
        () => validateControlRequest({ ...identity, message, ...wrong }),
        said,
      ).toThrow();
    }
  });

  it("is as large at its attach as it may be made after", () => {
    const resized = (cols: number, rows: number) => () =>
      validateControlRequest({
        ...identity,
        message: { kind: "resize", cols, rows },
      }).message;
    const attached = (cols: number, rows: number) => () =>
      TERMINAL_CALLS.attach.heard(["c", { ...attach, cols, rows }]);
    for (const ask of [resized, attached]) {
      expect(ask(500, 500)).not.toThrow();
      expect(ask(1, 1)).not.toThrow();
      expect(ask(501, 24)).toThrow();
      expect(ask(80, 501)).toThrow();
      expect(ask(0, 24)).toThrow();
      expect(ask(80, 0)).toThrow();
    }
  });
});
