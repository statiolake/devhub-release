import { describe, expect, it } from "vitest";
import { ServerFailures } from "./serverFailures";

describe("a language server's failing request", () => {
  it("is said once while it fails, and again once it answered", () => {
    const said: string[] = [];
    const failures = new ServerFailures((text) => said.push(text));
    failures.failed("ts", "completion", new Error("boom"));
    failures.failed("ts", "completion", new Error("boom"));
    failures.failed("ts", "inline", new Error("other"));
    expect(said).toEqual(["ts: boom", "ts: other"]);
    failures.answered("ts", "completion");
    failures.failed("ts", "completion", new Error("again"));
    expect(said).toEqual(["ts: boom", "ts: other", "ts: again"]);
  });
});
