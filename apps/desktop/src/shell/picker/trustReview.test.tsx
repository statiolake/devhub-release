// @vitest-environment jsdom

/**
 * The one trust question: every pending repository, folder and MCP server as
 * a checkbox, none checked to begin with, answered with the keyboard alone,
 * a repository or folder trusted alone or as everything under a folder above
 * it, and joined by what arrives while it stands.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrustItemWire, TrustReviewWire } from "../../ipc/trust";
import { TrustReviewSheet } from "./TrustReviewSheet";

afterEach(cleanup);

const REPOSITORY = "repository\0local\0/Users/me/work/app/.git";
const FOLDER = "folder\0local\0/Users/me/work/notes";
const SERVER = "server\0ssh:box\0abc";

const repository: TrustItemWire = {
  kind: "unit",
  key: REPOSITORY,
  unit: {
    kind: "repository",
    machine: "local",
    commonDir: "/Users/me/work/app/.git",
    worktree: "/Users/me/work/app",
  },
  folder: "/Users/me/work/app-review",
  realFolder: "/Users/me/work/app-review",
  ancestors: ["/Users/me/work", "/Users/me", "/Users"],
};

const folder: TrustItemWire = {
  kind: "unit",
  key: FOLDER,
  unit: {
    kind: "folder",
    machine: "local",
    path: "/Users/me/work/notes",
    reason: "not-a-repository",
  },
  folder: "/Users/me/work/notes",
  realFolder: "/Users/me/work/notes",
  ancestors: ["/Users/me/work", "/Users/me", "/Users"],
};

const server: TrustItemWire = {
  kind: "mcp-server",
  key: SERVER,
  machine: "ssh:box",
  folder: "/srv/tool",
  server: {
    name: "docs",
    file: "/srv/tool/.mcp.json",
    identity: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "@acme/docs", { hidden: true, hash: "h" }],
      env: [{ name: "API_KEY", value: { hidden: true, hash: "h2" } }],
      package: {
        launcher: "npx",
        ecosystem: "npm",
        spec: "@acme/docs",
        name: "@acme/docs",
        pinned: false,
        resolved: {
          kind: "resolved",
          version: "1.2.0",
          digest: "sha512-AbCdEfGhIjKlMnOp",
          from: "npm view",
        },
      },
    },
  },
  changed: true,
  required: false,
};

const review: TrustReviewWire = {
  batchId: "b1",
  entries: [
    { item: repository, requesters: ["Reviewer", "Writer"] },
    { item: server, requesters: ["Builder"] },
  ],
};

function rows() {
  return screen.getAllByRole("checkbox");
}

describe("the trust question", () => {
  it("shows what each row is, where, on which machine, and for whom, with nothing checked", () => {
    render(
      <TrustReviewSheet review={review} onTrust={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Trust before starting",
    );
    expect(rows()).toHaveLength(2);
    for (const row of rows()) expect(row).not.toBeChecked();
    const [repo, mcp] = rows();
    expect(repo).toHaveAccessibleName(
      "Repository /Users/me/work/app on This computer",
    );
    expect(repo).toHaveTextContent("Git directory: /Users/me/work/app/.git");
    expect(repo).toHaveTextContent("Starting in /Users/me/work/app-review");
    expect(repo).toHaveTextContent("for Reviewer, Writer");
    expect(mcp).toHaveAccessibleName("MCP server docs on box (SSH)");
    expect(mcp).toHaveTextContent("Runs: npx -y @acme/docs ‹hidden›");
    expect(mcp).toHaveTextContent(
      "Package: @acme/docs (npm, unpinned: trusted as what it is now",
    );
    expect(mcp).toHaveTextContent(
      "Resolves to: 1.2.0 · sha512:AbCdEfGhIjKl… · from npm view",
    );
    expect(mcp).toHaveTextContent("Environment: API_KEY=‹hidden›");
    expect(mcp).toHaveTextContent("In /srv/tool/.mcp.json");
    expect(mcp).toHaveTextContent("Changed:");
    expect(mcp).toHaveTextContent(
      "Left unchecked, the Agent starts without it.",
    );
    expect(
      screen.getByRole("button", { name: "Trust selected" }),
    ).toBeDisabled();
    // The first row has the keyboard; the list is one tab stop.
    expect(repo).toHaveFocus();
    expect(mcp).toHaveAttribute("tabindex", "-1");
  });

  it("is answered from the keyboard: arrows move, Space checks, Return trusts what is checked", () => {
    const onTrust = vi.fn();
    render(
      <TrustReviewSheet review={review} onTrust={onTrust} onCancel={vi.fn()} />,
    );
    const [repo, mcp] = rows();
    // Return with nothing checked trusts nothing.
    fireEvent.keyDown(repo!, { key: "Enter" });
    expect(onTrust).not.toHaveBeenCalled();
    fireEvent.keyDown(repo!, { key: "ArrowDown" });
    expect(mcp).toHaveFocus();
    fireEvent.keyDown(mcp!, { key: " " });
    expect(mcp).toBeChecked();
    fireEvent.keyDown(mcp!, { key: "ArrowUp" });
    fireEvent.keyDown(repo!, { key: " " });
    fireEvent.keyDown(repo!, { key: " " });
    expect(repo).not.toBeChecked();
    fireEvent.keyDown(repo!, { key: "Enter" });
    expect(onTrust).toHaveBeenCalledWith([{ key: SERVER }]);
  });

  it("keeps the footer's note one height whichever wording it says, so the buttons stay put", () => {
    render(
      <TrustReviewSheet review={review} onTrust={vi.fn()} onCancel={vi.fn()} />,
    );
    const status = screen.getByRole("status");
    const note = status.parentElement!;
    // Every wording is laid in the note's one cell, the unsaid ones hidden.
    const room = () =>
      [...note.querySelectorAll("[aria-hidden]")].map((one) => one.textContent);
    const before = room();
    expect(before).toHaveLength(2);
    expect(status).toHaveTextContent(/^Nothing is checked/u);
    expect(before).toContain(status.textContent);
    fireEvent.keyDown(rows()[0]!, { key: " " });
    expect(status).toHaveTextContent(/^1 of 2 checked/u);
    expect(room()).toEqual(before);
    expect(note).toHaveClass("trust-review-note");
  });

  it("trusts everything under a folder above, and shows which row that covers", () => {
    const onTrust = vi.fn();
    render(
      <TrustReviewSheet
        review={{
          batchId: "b2",
          entries: [
            { item: repository, requesters: ["Reviewer"] },
            { item: folder, requesters: ["Notes"] },
          ],
        }}
        onTrust={onTrust}
        onCancel={vi.fn()}
      />,
    );
    const scope = screen.getByRole("combobox", {
      name: "What to trust for /Users/me/work/app",
    });
    expect(
      [...(scope as HTMLSelectElement).options].map((option) => option.text),
    ).toEqual([
      "This repository",
      "Everything under /Users/me/work",
      "Everything under /Users/me",
      "Everything under /Users",
    ]);
    // Keys on the popup are the popup's: Space does not toggle the row.
    fireEvent.keyDown(scope, { key: " " });
    expect(rows()[0]).not.toBeChecked();
    fireEvent.change(scope, { target: { value: "/Users/me/work" } });
    fireEvent.keyDown(rows()[0]!, { key: " " });
    expect(rows()[0]).toBeChecked();
    // The notes folder is beneath it: checked by that choice, and says so.
    expect(rows()[1]).toBeChecked();
    expect(rows()[1]).toHaveAttribute("aria-disabled", "true");
    expect(rows()[1]).toHaveTextContent(
      "Covered by “Everything under /Users/me/work”, chosen for /Users/me/work/app-review.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Trust selected" }));
    expect(onTrust).toHaveBeenCalledWith([
      { key: REPOSITORY, parent: "/Users/me/work" },
      { key: FOLDER, parent: "/Users/me/work" },
    ]);
  });

  it("cancels on Escape and on the Cancel button", () => {
    const onCancel = vi.fn();
    render(
      <TrustReviewSheet
        review={review}
        onTrust={vi.fn()}
        onCancel={onCancel}
      />,
    );
    fireEvent.keyDown(rows()[0]!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("keeps what was checked when more joins, and the new row arrives unchecked", () => {
    const onTrust = vi.fn();
    const first: TrustReviewWire = { ...review, entries: [review.entries[0]!] };
    const { rerender } = render(
      <TrustReviewSheet review={first} onTrust={onTrust} onCancel={vi.fn()} />,
    );
    fireEvent.click(rows()[0]!);
    rerender(
      <TrustReviewSheet review={review} onTrust={onTrust} onCancel={vi.fn()} />,
    );
    expect(rows()[0]).toBeChecked();
    expect(rows()[1]).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Trust selected" }));
    expect(onTrust).toHaveBeenCalledWith([{ key: REPOSITORY }]);
  });
});
