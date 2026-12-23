/**
 * One command run within its limits, and what its output reads as
 * (`terminal/command.ts`).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import type { ExecLimits } from "../../src/main/runtime/runtime";
import {
  MAX_OUTPUT_BYTES,
  MAX_STDERR_BYTES,
  OperationDeadline,
  runBounded,
  parseLines,
  parseRecords,
} from "../../src/main/terminal/command";
import { CancellationToken } from "../../src/main/terminal/ports";
import { SCRATCH_ROOT } from "./scratch";

describe("the bounded runner", () => {
  // The caps and the over-long rule are the caller's, not the runner's, so
  // every case here states the ones tmux states.
  const limits: ExecLimits = {
    stdoutBytes: MAX_OUTPUT_BYTES,
    stderrBytes: MAX_STDERR_BYTES,
    overflow: { kind: "fail", failure: () => new Error("too much") },
  };

  it("checks cancellation and the deadline before spawning anything", async () => {
    const expired = OperationDeadline.in(0);
    expect(() =>
      runBounded(
        { file: "not-spawned", args: [], cwd: ".", env: {} },
        expired,
        new CancellationToken(),
        limits,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "timed_out" }) as unknown as Error,
    );

    const cancelled = new CancellationToken();
    cancelled.cancel();
    expect(() =>
      runBounded(
        { file: "not-spawned", args: [], cwd: ".", env: {} },
        OperationDeadline.in(1_000),
        cancelled,
        limits,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "cancelled" }) as unknown as Error,
    );
  });

  it("hands no output to its caller once it has settled", async () => {
    // A child that never stops talking, cancelled: what it still had in its
    // pipe when it was killed arrives after the caller has its answer, and
    // a caller that reads output as state (a sign-in's prompt) would be
    // moved by it.
    const cancel = new CancellationToken();
    let settled = false;
    let late = 0;
    const run = runBounded(
      {
        file: "/bin/sh",
        args: ["-c", "while :; do echo talking >&2; done"],
        cwd: ".",
        env: {},
      },
      OperationDeadline.in(10_000),
      cancel,
      { ...limits, stderrBytes: 256 * 1024 * 1024 },
      undefined,
      () => {
        if (settled) late += 1;
      },
    ).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 100));
    cancel.cancel();
    const outcome = await run;
    settled = true;
    expect(outcome).toEqual(expect.objectContaining({ code: "cancelled" }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(late).toBe(0);
  });

  it("reports a missing executable as unavailable, not as a failure", async () => {
    await expect(
      runBounded(
        {
          file: join(SCRATCH_ROOT, "no-such-program"),
          args: [],
          cwd: ".",
          env: {},
        },
        OperationDeadline.in(2_000),
        new CancellationToken(),
        limits,
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "unavailable" }) as unknown as Error,
    );
  });

  it("gives the next command a full budget once one has answered", async () => {
    // The budget is a watchdog on silence, not a ration of commands. An
    // attach runs a sequence of these; a cold start with several Agents
    // ran hundreds, every one of them answering in milliseconds, and the
    // operation still failed as "the terminal runtime did not answer in
    // time".
    //
    // The clock is the test's: each command starts with 6 s of a 10 s
    // budget gone, three of them 18 s in all, so only a budget given back
    // by each answer lets the last one run. The 4 s left to each is real
    // time, for a loaded machine to spawn `echo` in.
    const deadline = OperationDeadline.in(10_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let round = 0; round < 3; round += 1) {
        vi.setSystemTime(Date.now() + 6_000);
        const output = await runBounded(
          {
            file: "/bin/echo",
            args: [String(round)],
            cwd: SCRATCH_ROOT,
            env: { PATH: "/usr/bin:/bin" },
          },
          deadline,
          new CancellationToken(),
          limits,
        );
        expect(output.code).toBe(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("still times out a command that goes quiet for the whole budget", async () => {
    await expect(
      runBounded(
        {
          file: "/bin/sleep",
          args: ["5"],
          cwd: SCRATCH_ROOT,
          env: { PATH: "/usr/bin:/bin" },
        },
        OperationDeadline.in(200),
        new CancellationToken(),
        limits,
      ),
    ).rejects.toThrowError(
      expect.objectContaining({ code: "timed_out" }) as unknown as Error,
    );
  });

  it("collects a real child's output within the budget", async () => {
    const output = await runBounded(
      {
        file: "/bin/echo",
        args: ["devhub"],
        cwd: SCRATCH_ROOT,
        env: { PATH: "/usr/bin:/bin" },
      },
      OperationDeadline.in(5_000),
      new CancellationToken(),
      limits,
    );
    expect(output.code).toBe(0);
    expect(output.stdout.toString("utf8")).toBe("devhub\n");
  });
});

describe("provider output parsing", () => {
  it("refuses malformed records rather than using part of them", () => {
    expect(parseLines(Buffer.from("a\nb\r\n\nc\n"))).toEqual(["a", "b", "c"]);
    expect(() => parseLines(Buffer.from("a\0b"))).toThrow();
    expect(() => parseLines(Buffer.from(`${"x".repeat(4097)}\n`))).toThrow();
  });

  it("reads a listing by its record separator, not by tmux's newline", () => {
    const field = "\u001f";
    const record = "\u001e";
    const listing =
      `scratch${field}global${field}/a${record}\n` +
      `ws${field}${field}/x\ny${record}\n`;
    expect(parseRecords(Buffer.from(listing), 3)).toEqual([
      ["scratch", "global", "/a"],
      // A value containing a newline stays one field of one record, and
      // an unset marker is the empty string rather than a missing field.
      ["ws", "", "/x\ny"],
    ]);
    // A record of the wrong width, and a listing that stops mid-record, are
    // malformed answers rather than partial ones.
    expect(() =>
      parseRecords(Buffer.from(`a${field}b${record}\n`), 3),
    ).toThrow();
    expect(() =>
      parseRecords(Buffer.from(`a${field}b${field}c\n`), 3),
    ).toThrow();
    expect(parseRecords(Buffer.from(""), 3)).toEqual([]);
  });
});

describe("scratch directories", () => {
  it("are created inside the repository, never in the OS temp directory", () => {
    const directory = mkdtempSync(join(SCRATCH_ROOT, "probe-"));
    rmSync(directory, { recursive: true });
    expect(directory.startsWith(SCRATCH_ROOT)).toBe(true);
  });
});
