// @vitest-environment jsdom

/**
 * New Project: a question with nothing to pick from, asked as a picker anyway.
 *
 * It was an alert with a text field, which is a second kind of sheet with its
 * own keyboard rules for no reason but history. What is checked here is that it
 * behaves like every other question DevHub asks — Return takes the pinned row,
 * Escape leaves, a refusal keeps the sheet with what was typed — and that the
 * field starts where the person had already got to.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickerContext } from "../../picker/PickerContext";
import { NewProjectSheet } from "./ProjectSheets";
import { aPickerValue } from "../../picker/pickerValue.testKit";

afterEach(cleanup);

function mount(
  initialQuery?: string,
  createProject = vi.fn(),
  projectDefaultDirectory = vi.fn().mockResolvedValue("/projects"),
) {
  const value = aPickerValue({
    createProject,
    projectDefaultDirectory,
  });
  render(
    <PickerContext.Provider value={value}>
      <NewProjectSheet initialQuery={initialQuery} onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { createProject };
}

function field() {
  return screen.getByRole("textbox", { name: "新しいプロジェクト" });
}

describe("the new project sheet", () => {
  it("says why it does not know where projects go, and takes the whole path typed", async () => {
    const createProject = vi.fn().mockResolvedValue(undefined);
    mount("", createProject, vi.fn().mockRejectedValue(new Error("no home")));
    await screen.findByText(/処理を完了できませんでした/u);
    expect(screen.queryByText(/読み込み中/u)).toBeNull();
    fireEvent.change(field(), { target: { value: "/elsewhere/new" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(createProject).toHaveBeenCalledWith("/elsewhere/new", undefined);
  });

  it("keeps the keyboard from what is behind it as it asks again, and gives it back as it goes", async () => {
    const behind = document.createElement("button");
    document.body.append(behind);
    behind.focus();
    const passed = vi.fn();
    behind.addEventListener("focus", passed);
    const createProject = vi.fn().mockRejectedValue(new Error("exists"));
    // Asked again twice: once the folder is known, and once it is refused.
    mount("widget", createProject);
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/projects/widget");
    });
    const asked = field();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await vi.waitFor(() => {
      expect(field()).not.toBe(asked);
    });
    expect(field()).toHaveFocus();
    expect(passed).not.toHaveBeenCalled();
    cleanup();
    await vi.waitFor(() => {
      expect(behind).toHaveFocus();
    });
    behind.remove();
  });

  it("starts in the folder projects go in", async () => {
    mount();
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/projects/");
    });
  });

  it("keeps the name typed in the picker that asked for this sheet", async () => {
    // Somebody typed a name, found no workspace by it, and took "New
    // Project…". The name is the one thing they have already said.
    mount("widget");
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/projects/widget");
    });
  });

  it("carries a typed path through untouched", async () => {
    // What was typed is not transformed on the way in. A name becomes the name
    // of a folder where projects go; a path that already says where it wants to
    // be is left exactly as it was typed.
    mount("/tmp/somewhere/else");
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/tmp/somewhere/else");
    });
  });

  it("creates what the field says when the row is taken", async () => {
    const createProject = vi.fn().mockResolvedValue(undefined);
    mount("widget", createProject);
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/projects/widget");
    });

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(createProject).toHaveBeenCalledWith("/projects/widget", undefined);
  });

  it("keeps the sheet, the reason and the typing when the folder is refused", async () => {
    const createProject = vi.fn().mockRejectedValue(
      Object.assign(new Error("exists"), {
        code: "workspace_unavailable",
        summary: "/projects/widget already exists.",
        module: "app",
        actions: [],
      }),
    );
    mount("widget", createProject);
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/projects/widget");
    });

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

    expect(
      await screen.findByText("/projects/widget already exists."),
    ).toBeVisible();
    // And the sheet answers the keyboard again, with the path still there to
    // be edited — a picker locks itself on the row it took, so re-asking is
    // what unlocks it.
    expect(field()).toHaveValue("/projects/widget");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(createProject).toHaveBeenCalledTimes(2);
  });

  it("offers nothing to take while the field is empty", async () => {
    mount();
    await vi.waitFor(() => {
      expect(field()).toHaveValue("/projects/");
    });
    fireEvent.change(field(), { target: { value: "" } });
    expect(screen.queryByRole("option")).toBeNull();
  });
});
