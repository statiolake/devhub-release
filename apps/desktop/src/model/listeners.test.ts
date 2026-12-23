import { describe, expect, it } from "vitest";
import { KeyedListeners, Listeners } from "./listeners.js";

describe("Listeners", () => {
  it("tells each in the order they came, and none that stopped", () => {
    const heard: string[] = [];
    const all = new Listeners<(what: string) => void>();
    const off = all.add((what) => heard.push(`a ${what}`));
    all.add((what) => heard.push(`b ${what}`));
    all.tell("1");
    off();
    off();
    all.tell("2");
    expect(heard).toEqual(["a 1", "b 1", "b 2"]);
    expect(all.size).toBe(1);
  });

  it("does not tell one that stopped before its turn, nor one that began meanwhile", () => {
    const heard: string[] = [];
    const all = new Listeners<() => void>();
    all.add(() => {
      heard.push("a");
      off();
      all.add(() => heard.push("late"));
    });
    const off = all.add(() => heard.push("b"));
    all.tell();
    expect(heard).toEqual(["a"]);
  });

  it("tells the rest past one that throws, then throws it", () => {
    const heard: string[] = [];
    const all = new Listeners<() => void>();
    all.add(() => {
      throw new Error("first");
    });
    all.add(() => heard.push("b"));
    expect(() => {
      all.tell();
    }).toThrow("first");
    expect(heard).toEqual(["b"]);
  });

  it("takes the same function twice as two", () => {
    let count = 0;
    const all = new Listeners<() => void>();
    const one = () => (count += 1);
    const off = all.add(one);
    all.add(one);
    all.tell();
    off();
    all.tell();
    expect(count).toBe(3);
  });
});

describe("KeyedListeners", () => {
  it("tells those of one key, and keeps no key nobody listens to", () => {
    const heard: string[] = [];
    const all = new KeyedListeners<string, (what: string) => void>();
    const off = all.add("a", (what) => heard.push(`a ${what}`));
    all.add("b", (what) => heard.push(`b ${what}`));
    all.tell("a", "1");
    all.tell("c", "1");
    off();
    all.tell("a", "2");
    expect(heard).toEqual(["a 1"]);
    expect(all.keys()).toEqual(["b"]);
  });
});
