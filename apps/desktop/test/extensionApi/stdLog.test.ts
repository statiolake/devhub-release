/** `@devhub/api/std/log`: levelled lines into `ctx.log`. */

import { describe, expect, it } from "vitest";
import { logger } from "../../../../packages/extension-api/std/log/index.js";

function buffer() {
  const lines: [string, string][] = [];
  return {
    lines,
    ctx: {
      log: {
        info: (text: string) => lines.push(["info", text]),
        error: (text: string) => lines.push(["error", text]),
      },
    },
  };
}

describe("std/log", () => {
  it("writes info and above by default, warn and error as the buffer's errors", () => {
    const { lines, ctx } = buffer();
    const log = logger(ctx, { scope: "docker" });
    log.debug("not shown");
    log.info("ps", { containers: 2 });
    log.warn("slow");
    log.error("failed", "plainly");
    expect(log.level).toBe("info");
    expect(lines).toEqual([
      ["info", 'info [docker] ps {"containers":2}'],
      ["error", "warn [docker] slow"],
      ["error", "error [docker] failed plainly"],
    ]);
  });

  it("writes debug at its level, a child's scope joined to its parent's", () => {
    const { lines, ctx } = buffer();
    logger(ctx, { level: "debug", scope: "docker" })
      .child("logs")
      .debug("tail");
    logger(ctx, { level: "error" }).warn("not shown");
    logger(ctx).info("bare");
    expect(lines).toEqual([
      ["info", "debug [docker/logs] tail"],
      ["info", "info bare"],
    ]);
  });

  it("writes an Error whole, its causes too, and what JSON cannot as JavaScript would", () => {
    const { lines, ctx } = buffer();
    const cause = new Error("inner");
    const error = new Error("outer", { cause });
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    logger(ctx).error("it broke", error, cycle, 10n);
    const line = lines[0]?.[1] ?? "";
    expect(line.startsWith("error it broke Error: outer\n    at ")).toBe(true);
    expect(line).toContain("\ncaused by: Error: inner\n    at ");
    expect(line.endsWith(" [object Object] 10")).toBe(true);
  });
});
