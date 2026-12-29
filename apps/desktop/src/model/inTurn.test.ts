import { describe, expect, it } from "vitest";
import { inTurn, turnsOver, type Turns } from "./inTurn.js";

describe("one after another, per key", () => {
  it("begins when the one before is over, however it ended, and keeps nothing after", async () => {
    const turns: Turns<string> = new Map();
    const said: string[] = [];
    let fail = (_: Error): void => undefined;
    const first = inTurn(
      turns,
      "a",
      () =>
        new Promise<void>((_, reject) => {
          said.push("first");
          fail = reject;
        }),
    );
    const second = inTurn(turns, "a", () => {
      said.push("second");
      return Promise.resolve(2);
    });
    await inTurn(turns, "b", () => {
      said.push("other");
      return Promise.resolve();
    });
    expect(said).toEqual(["first", "other"]);
    fail(new Error("no"));
    await expect(first).rejects.toThrow("no");
    await expect(second).resolves.toBe(2);
    expect(said).toEqual(["first", "other", "second"]);
    expect(turns.size).toBe(0);
  });

  it("two wait until what was asked is over, neither for the other", async () => {
    const turns: Turns<string> = new Map();
    await turnsOver(turns, "a");
    let end = (): void => undefined;
    void inTurn(
      turns,
      "a",
      () =>
        new Promise<void>((resolve) => {
          end = resolve;
        }),
    );
    const looks = [0, 0];
    const waits = looks.map(async (_, at) => {
      while (turns.has("a") && looks[at]! < 5) {
        looks[at]! += 1;
        await turnsOver(turns, "a");
      }
    });
    await Promise.resolve();
    end();
    await Promise.all(waits);
    expect(looks).toEqual([1, 1]);
    expect(turns.size).toBe(0);
  });
});
