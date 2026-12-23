import { describe, expect, it, vi } from "vitest";
import { fakeOf, unasked } from "./fake.testKit.js";

interface Lamp {
  readonly place: string;
  light(level: number): string;
  dim(): void;
  readonly timer?: { stop(): void };
}

describe("a fake of a port", () => {
  it("answers what the test names, as the test made it", () => {
    const light = vi.fn((level: number) => `at ${String(level)}`);
    const lamp = fakeOf<Lamp>("Lamp", { light, timer: undefined });
    expect(lamp.light(3)).toBe("at 3");
    expect(lamp.light).toBe(light);
    expect(lamp.timer).toBeUndefined();
  });

  it("refuses the use of anything else, saying which, and in which test", () => {
    const lamp = fakeOf<Lamp>("Lamp", { light: () => "" });
    const { dim, place } = lamp;
    expect(lamp.dim).toBe(dim);
    expect(() => {
      dim();
    }).toThrow(
      /`Lamp\.dim\(\)`.*a fake of a port > refuses the use of anything else/u,
    );
    expect(() => place.length).toThrow(/`Lamp\.place\.length`/u);
    expect(() => `on the ${place}`).toThrow(/`Lamp\.place\./u);
  });

  it("can be awaited, compared and printed", async () => {
    const lamp = fakeOf<Lamp>("Lamp", { place: "desk" });
    await expect(Promise.resolve(lamp)).resolves.toBe(lamp);
    expect(lamp).toEqual({ place: "desk" });
    expect(JSON.stringify(lamp)).toBe('{"place":"desk"}');
  });

  it("refuses all of a part no test reaches: a call, and a question", () => {
    const light = unasked<() => string>("Lamp.light");
    expect(() => light()).toThrow(/`Lamp\.light\(\)`/u);
    expect(() => unasked<Lamp>("Lamp").dim()).toThrow(/`Lamp\.dim`/u);
  });
});
