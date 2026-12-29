// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { DRAFT_REPORT_MS, useDraftReport } from "./draftReport";
import { draftOf } from "../model/draft";
import {
  draftsHere,
  forgetDrafts,
  wordsWritten,
  writtenKey,
} from "./draftBook";

/**
 * One draft written in a window's field and on a phone, main between them
 * (`Drafts.set`), each message on its way until the test lets it arrive.
 */
const DRAFT = { kind: "field", name: "the draft" } as const;

function twoWriters() {
  let main = "old";
  let hear: (words: string) => void = () => {};
  /** To main, and to the window, each in its order. */
  const up: (() => void)[] = [];
  const down: (() => void)[] = [];
  /** What the phone has that DevHub did not take: it is said, and kept there. */
  const refused: string[] = [];
  let phoneHas = "old";
  const save = (words: string) =>
    new Promise<void>((answered) => {
      up.push(() => {
        main = words;
        down.push(answered);
      });
    });
  const heard = (listener: (words: string) => void) => {
    hear = listener;
    return () => {};
  };
  const fail = (error: unknown) => {
    throw error;
  };
  const field = renderHook(() => {
    const [text, setText] = useState("old");
    useDraftReport(DRAFT, text, "old", save, fail, {
      heard,
      take: (words) => {
        setText(words);
        return true;
      },
    });
    return { text, setText };
  });
  return {
    up,
    down,
    type: (word: string) => {
      field.result.current.setText((text) => draftOf([text, word]));
    },
    phone: (word: string) => {
      const words = draftOf([phoneHas, word]);
      if (main !== phoneHas) {
        refused.push(word);
        return;
      }
      main = phoneHas = words;
      down.push(() => {
        hear(words);
      });
    },
    field: () => field.result.current.text,
    main: () => main,
    refused,
    end: field.unmount,
  };
}

describe("a draft written in a window and on a phone", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps the words of both, in the field and in main, whatever order they arrive in", async () => {
    /** Which of the steps there are is taken at each point: the last one tried. */
    const order: { at: number; of: number }[] = [];
    let orders = 0;
    do {
      const all = twoWriters();
      const said: string[] = [];
      const step = async (name: string, take: () => void) => {
        said.push(name);
        await act(async () => {
          take();
        });
      };
      const typed = ["window1", "window2"];
      const phoned = ["phone1", "phone2"];
      for (let depth = 0; ; depth += 1) {
        const next = [
          ...(typed.length > 0
            ? [() => step("type", () => all.type(typed.shift()!))]
            : []),
          ...(phoned.length > 0
            ? [() => step("phone", () => all.phone(phoned.shift()!))]
            : []),
          ...(all.up.length > 0
            ? [() => step("to main", () => all.up.shift()!())]
            : []),
          ...(all.down.length > 0
            ? [() => step("to the window", () => all.down.shift()!())]
            : []),
        ];
        if (typed.length === 0 && phoned.length === 0) break;
        order[depth] ??= { at: 0, of: next.length };
        await next[order[depth].at]!();
      }
      for (let each = 0; each < 4; each += 1) {
        await step("wait", () => vi.advanceTimersByTime(DRAFT_REPORT_MS));
        while (all.up.length > 0) await step("to main", all.up.shift()!);
        while (all.down.length > 0)
          await step("to the window", all.down.shift()!);
      }
      const how = said.join(", ");
      expect(all.field(), how).toBe(all.main());
      for (const word of ["window1", "window2", "phone1", "phone2"])
        if (!all.refused.includes(word))
          expect(all.main(), how).toContain(word);
      all.end();
      orders += 1;
      while (order.length > 0 && order.at(-1)!.at + 1 === order.at(-1)!.of)
        order.pop();
      if (order.length > 0) order.at(-1)!.at += 1;
    } while (order.length > 0);
    expect(orders).toBeGreaterThan(50);
    // Every order there is, one after another: more than a slow machine's 15 s.
  }, 60_000);
});

describe("the page's book of drafts", () => {
  afterEach(() => {
    cleanup();
    forgetDrafts();
  });
  const here = () =>
    Object.fromEntries(
      draftsHere().map((one) => [writtenKey(one.at), one.words]),
    );
  const never = () => new Promise<never>(() => undefined);
  const fail = (error: unknown) => {
    throw error;
  };

  it("has a field's words as they are typed, before main is told or answers, and as the field goes", () => {
    const field = renderHook(
      ({ words }) => useDraftReport(DRAFT, words, "", never, fail),
      { initialProps: { words: "" } },
    );
    field.rerender({ words: "a" });
    field.rerender({ words: "ab" });
    expect(here()).toEqual({ [DRAFT.name]: "ab" });
    field.unmount();
    expect(here()).toEqual({ [DRAFT.name]: "ab" });
  });

  it("keeps what it has of a draft that a field is only now drawn for", () => {
    wordsWritten(DRAFT, "the phone's own");
    renderHook(() =>
      useDraftReport(DRAFT, "", undefined, never, fail, undefined, {
        begin: never,
        bring: () => undefined,
      }),
    );
    expect(here()).toEqual({ [DRAFT.name]: "the phone's own" });
  });

  it("has what was typed before main said what there was apart, then after it, though the field went", async () => {
    let answer: (kept: string) => void = () => undefined;
    const field = renderHook(
      ({ words }) =>
        useDraftReport(DRAFT, words, undefined, never, fail, undefined, {
          begin: () => new Promise((had) => (answer = had)),
          bring: () => undefined,
        }),
      { initialProps: { words: "" } },
    );
    field.rerender({ words: "typed" });
    expect(Object.values(here())).toEqual(["typed"]);
    expect(here()).not.toHaveProperty([DRAFT.name]);
    field.unmount();
    answer("kept");
    await Promise.resolve();
    expect(here()).toEqual({ [DRAFT.name]: "kept\n\ntyped" });
  });
});
