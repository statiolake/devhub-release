// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Wizard } from "./Wizard";
import type { WizardStep } from "./wizardFlow";

afterEach(cleanup);

function prompt(title: string, ...labels: string[]) {
  return {
    title,
    question: `Pick a ${title.toLowerCase()}.`,
    placeholder: title,
    items: labels.map((label) => ({ id: label, label })),
    emptyNoMatch: "一致するものはありません。",
    emptyNoItems: "Nothing to choose.",
  };
}

describe("the wizard on screen", () => {
  it("asks each question in turn and ends when the flow does", async () => {
    const chosen: string[] = [];
    const second: WizardStep = async (input) => {
      chosen.push((await input.ask(prompt("ブランチ", "main"))).row.id);
      return undefined;
    };
    const first: WizardStep = async (input) => {
      chosen.push((await input.ask(prompt("エージェント", "Claude"))).row.id);
      return second;
    };
    const onFinished = vi.fn();

    render(<Wizard start={first} onFinished={onFinished} />);
    expect(
      await screen.findByRole("dialog", { name: "エージェント" }),
    ).toBeVisible();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

    expect(
      await screen.findByRole("dialog", { name: "ブランチ" }),
    ).toBeVisible();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

    await vi.waitFor(() => {
      expect(onFinished).toHaveBeenCalled();
    });
    expect(chosen).toEqual(["Claude", "main"]);
  });

  it("takes Escape back one question, not out of the flow", async () => {
    const second: WizardStep = async (input) => {
      await input.ask(prompt("ブランチ", "main"));
      return undefined;
    };
    const first: WizardStep = async (input) => {
      await input.ask(prompt("エージェント", "Claude"));
      return second;
    };
    const onFinished = vi.fn();

    render(<Wizard start={first} onFinished={onFinished} />);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("dialog", { name: "ブランチ" }), {
      key: "Escape",
    });

    expect(
      await screen.findByRole("dialog", { name: "エージェント" }),
    ).toBeVisible();
    expect(onFinished).not.toHaveBeenCalled();
  });

  it("ends when Escape has nowhere left to go", async () => {
    const first: WizardStep = async (input) => {
      await input.ask(prompt("エージェント", "Claude"));
      return undefined;
    };
    const onFinished = vi.fn();

    render(<Wizard start={first} onFinished={onFinished} />);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });

    await vi.waitFor(() => {
      expect(onFinished).toHaveBeenCalled();
    });
  });

  it("numbers the question by where it is, so Escape counts back down", async () => {
    const second: WizardStep = async (input) => {
      await input.ask(prompt("ブランチ", "main"));
      return undefined;
    };
    const first: WizardStep = async (input) => {
      await input.ask(prompt("エージェント", "Claude"));
      return second;
    };

    render(<Wizard start={first} onFinished={vi.fn()} />);
    expect(
      await screen.findByRole("dialog", { name: "エージェント" }),
    ).toBeVisible();
    expect(screen.queryByText(/^ステップ/u)).toBeNull();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(
      await screen.findByRole("dialog", { name: "ブランチ" }),
    ).toBeVisible();
    expect(screen.getByText("ステップ 2")).toBeVisible();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(
      await screen.findByRole("dialog", { name: "エージェント" }),
    ).toBeVisible();
    expect(screen.queryByText(/^ステップ/u)).toBeNull();
  });

  it("says what it is doing while a slow step runs", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first: WizardStep = async (input) => {
      await input.ask(prompt("リポジトリ", "devhub"));
      await input.working("Cloning devhub…", () => held);
      return undefined;
    };

    render(<Wizard start={first} onFinished={vi.fn()} />);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Enter" });

    expect(
      await screen.findByRole("dialog", { name: "Cloning devhub…" }),
    ).toBeVisible();
    release();
  });

  it("answers Escape while a slow step is still running", async () => {
    const never = new Promise<void>(() => {});
    const first: WizardStep = async (input) => {
      await input.ask(prompt("リポジトリ", "devhub"));
      await input.working("owner/devhub を探しています…", () => never);
      return undefined;
    };

    render(<Wizard start={first} onFinished={vi.fn()} />);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Enter" });

    const working = await screen.findByRole("dialog", {
      name: "owner/devhub を探しています…",
    });
    fireEvent.keyDown(working, { key: "Escape" });

    expect(
      await screen.findByRole("dialog", { name: "リポジトリ" }),
    ).toBeVisible();
  });

  it("does not take the focus back from a field opened over its working panel", async () => {
    // The prompt-review sheet, over the Issue wizard while the agent starts;
    // the wizard is drawn again on every projection change.
    const never = new Promise<void>(() => {});
    const first: WizardStep = async (input) => {
      await input.working("Starting the agent…", () => never);
      return undefined;
    };
    const { rerender } = render(<Wizard start={first} onFinished={vi.fn()} />);
    const panel = await screen.findByRole("dialog", {
      name: "Starting the agent…",
    });
    expect(document.activeElement).toBe(panel);

    const field = document.createElement("textarea");
    document.body.appendChild(field);
    field.focus();
    rerender(<Wizard start={first} onFinished={vi.fn()} />);

    expect(document.activeElement).toBe(field);
    field.remove();
  });
});
