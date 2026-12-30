import type { PickerChoice, PickerItem } from "./Picker";
import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../../model/refusal";
import {
  runWizard,
  WIZARD_BACK,
  type WizardPresenter,
  type WizardPrompt,
  type WizardStep,
} from "./wizardFlow";

const EMPTY: Omit<WizardPrompt, "title"> = {
  question: "",
  placeholder: "",
  items: [],
  emptyNoMatch: "",
  emptyNoItems: "",
};

function answer<I extends PickerItem>(id: string): PickerChoice<I> {
  // What these flows are asked is never read off the row.
  return {
    row: { id, label: id } as I,
    split: false,
    alternate: false,
    query: "",
  };
}

/** Answers each question from a script, and records what it was asked. */
function scripted(script: readonly (string | typeof WIZARD_BACK)[]) {
  const asked: {
    title: string;
    failure: string | undefined;
    step: number;
  }[] = [];
  let next = 0;
  const presenter: WizardPresenter = {
    prompt: (prompt, asking) => {
      asked.push({ title: prompt.title, ...asking });
      const reply = script[next++];
      if (reply === undefined) throw new Error("the flow asked one too many");
      return reply === WIZARD_BACK
        ? Promise.reject(WIZARD_BACK)
        : Promise.resolve(answer(reply));
    },
    sheet: () => {
      throw new Error("these flows ask with rows, never with a sheet");
    },
    working: (_message, task) => task(new AbortController().signal),
  };
  return { presenter, asked };
}

describe("the wizard runner", () => {
  it("walks the chain each answer names", async () => {
    const { presenter, asked } = scripted(["a", "b"]);
    const second: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "second" });
      return undefined;
    };
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "first" });
      return second;
    };

    await runWizard(first, presenter);

    expect(asked.map((entry) => entry.title)).toEqual(["first", "second"]);
  });

  it("re-asks the step before when the person escapes", async () => {
    const { presenter, asked } = scripted(["a", WIZARD_BACK, "a2", "b"]);
    const second: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "second" });
      return undefined;
    };
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "first" });
      return second;
    };

    await runWizard(first, presenter);

    expect(asked.map((entry) => entry.title)).toEqual([
      "first",
      "second",
      "first",
      "second",
    ]);
  });

  it("ends when the person escapes out of the first question", async () => {
    const { presenter, asked } = scripted([WIZARD_BACK]);
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "first" });
      return undefined;
    };

    await runWizard(first, presenter);

    expect(asked).toHaveLength(1);
  });

  it("re-asks the failing step with the words the failure came with", async () => {
    const { presenter, asked } = scripted(["bad", "good"]);
    const clone = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Refusal("Repository not found."))
      .mockResolvedValueOnce(undefined);
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "url" });
      await input.working("Cloning…", clone);
      return undefined;
    };

    await runWizard(first, presenter);

    expect(asked).toEqual([
      { title: "url", failure: undefined, step: 1 },
      { title: "url", failure: "Repository not found.", step: 1 },
    ]);
    expect(clone).toHaveBeenCalledTimes(2);
  });

  it("asks a step's own sheet as a question like any other", async () => {
    const seen: { step: number; failure: string | undefined }[] = [];
    const presenter: WizardPresenter = {
      prompt: () => Promise.resolve(answer("url")),
      sheet: <T>(
        draw: (controls: {
          step: number;
          failure: string | undefined;
          answer: (value: T) => void;
          back: () => void;
        }) => unknown,
        asking: { step: number; failure: string | undefined },
      ) =>
        new Promise<T>((resolve) => {
          seen.push(asking);
          draw({ ...asking, answer: resolve, back: () => undefined });
        }),
      working: (_message, task) => task(new AbortController().signal),
    };
    const launch = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Refusal("The worktree is in the way."))
      .mockResolvedValueOnce(undefined);
    const agent: WizardStep = async (input) => {
      const chosen = await input.sheet<string>((controls) => {
        controls.answer("claude");
        return null;
      });
      expect(chosen).toBe("claude");
      await input.working("Starting…", launch);
      return undefined;
    };
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "url" });
      return agent;
    };

    await runWizard(first, presenter);

    expect(seen).toEqual([
      { step: 2, failure: undefined },
      { step: 2, failure: "The worktree is in the way." },
    ]);
  });

  it("forgets the reason once the re-asked question is answered", async () => {
    const { presenter, asked } = scripted(["bad", "good", "next"]);
    const clone = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Refusal("Repository not found."))
      .mockResolvedValueOnce(undefined);
    const second: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "branch" });
      return undefined;
    };
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "url" });
      await input.working("Cloning…", clone);
      return second;
    };

    await runWizard(first, presenter);

    expect(asked.at(-1)).toEqual({
      title: "branch",
      failure: undefined,
      step: 2,
    });
  });

  it("goes back past a step that decided instead of asking", async () => {
    // As the repository step, which decides when there is exactly one clone.
    const { presenter, asked } = scripted(["a", WIZARD_BACK, "a", "b"]);
    let decisions = 0;
    const third: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "worktree" });
      return undefined;
    };
    const decided: WizardStep = () => {
      decisions += 1;
      return Promise.resolve(third);
    };
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "agent" });
      return decided;
    };

    await runWizard(first, presenter);

    expect(asked.map((entry) => entry.title)).toEqual([
      "agent",
      "worktree",
      "agent",
      "worktree",
    ]);
    expect(decisions).toBe(2);
  });

  it("lets a failure with no words for the person out of the wizard", async () => {
    const { presenter, asked } = scripted(["a"]);
    const first: WizardStep = async (input) => {
      await input.ask({ ...EMPTY, title: "url" });
      throw new TypeError("cannot read properties of undefined");
    };

    await expect(runWizard(first, presenter)).rejects.toThrow(TypeError);
    expect(asked).toHaveLength(1);
  });
});
