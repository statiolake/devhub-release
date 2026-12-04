// @vitest-environment jsdom

/**
 * Settings ▸ Trust: every remembered decision as a tree by machine and
 * parent grant, with each MCP server's identity; a filter over all of it;
 * adding a parent grant on a chosen machine; Revoke, from the keyboard,
 * that applies at once and says so when it did not.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrustGrantWire, TrustSettingsApi } from "../ipc/trust";
import { SettingsApp } from "./SettingsApp";
import { TEST_SAVE_DELAY_MS, testClient, testConfig } from "./testHarness";
import { TrustSection } from "./TrustSection";

afterEach(cleanup);

const GRANTS: readonly TrustGrantWire[] = [
  {
    kind: "unit",
    id: "repository\0local\0/Users/me/src/app/.git",
    unit: {
      kind: "repository",
      machine: "local",
      commonDir: "/Users/me/src/app/.git",
      worktree: "/Users/me/src/app",
    },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
  {
    kind: "unit",
    id: "folder\0ssh:box\0/srv/scratch",
    unit: {
      kind: "folder",
      machine: "ssh:box",
      path: "/srv/scratch",
      reason: "granted-before",
    },
    grantedAt: null,
  },
  {
    kind: "mcp-server",
    id: "server\0local\0k1",
    machine: "local",
    server: {
      name: "docs",
      file: "/Users/me/src/app/.mcp.json",
      identity: {
        transport: "stdio",
        command: "npx",
        args: ["-y", "@acme/docs@1.2.0"],
        package: {
          launcher: "npx",
          ecosystem: "npm",
          spec: "@acme/docs@1.2.0",
          name: "@acme/docs",
          pinned: true,
          resolved: {
            kind: "resolved",
            version: "1.2.0",
            digest: "sha512-AbCdEfGhIjKlMnOp",
            from: "npm view",
          },
        },
      },
    },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
  {
    kind: "unit",
    id: "parent\0local\0/Users/me/src",
    unit: { kind: "parent", machine: "local", path: "/Users/me/src" },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
  {
    kind: "mcp-server",
    id: "server\0local\0k2",
    machine: "local",
    server: {
      name: "tool",
      file: "/Users/me/src/app/.mcp.json",
      identity: {
        transport: "stdio",
        command: "./bin/tool",
        args: [],
        binary: {
          kind: "hashed",
          path: "/Users/me/src/app/bin/tool",
          sha256: "0123456789abcdef0123",
        },
      },
    },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
];

function fakeTrust(initial: readonly TrustGrantWire[]) {
  let grants = initial;
  let listener: ((next: readonly TrustGrantWire[]) => void) | undefined;
  const api: TrustSettingsApi = {
    list: vi.fn(() => Promise.resolve(grants)),
    revoke: vi.fn((id: string) => {
      if (!grants.some((grant) => grant.id === id)) {
        return Promise.reject(new Error(`there is no trust decision ${id}`));
      }
      grants = grants.filter((grant) => grant.id !== id);
      return Promise.resolve(grants);
    }),
    onChanged: (next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    machines: () =>
      Promise.resolve([
        { id: "local", label: "This computer" },
        { id: "ssh:box", label: "box (SSH)" },
      ]),
    browse: vi.fn((machine: string, path?: string) =>
      Promise.resolve({
        path: path ?? (machine === "local" ? "/Users/me" : "/home/me"),
        parent: path === undefined ? "/Users" : "/Users/me",
        folders: path === undefined ? ["work", "src"] : [],
      }),
    ),
    trustParent: vi.fn((machine: string, path: string) => {
      grants = [
        ...grants,
        {
          kind: "unit",
          id: `parent\0${machine}\0${path}`,
          unit: {
            kind: "parent",
            machine: machine as "local",
            path,
          },
          grantedAt: "2026-11-30T10:00:00.000Z",
        },
      ];
      return Promise.resolve(grants);
    }),
  };
  return {
    api,
    push: (next: readonly TrustGrantWire[]) => {
      grants = next;
      listener?.(next);
    },
  };
}

const options = () => screen.getAllByRole("option");

describe("Settings ▸ Trust", () => {
  it("is a tree by machine: parent grants with what they cover under them, then the rest, then the servers", async () => {
    render(<TrustSection trust={fakeTrust(GRANTS).api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    expect(options().map((option) => option.textContent)).toEqual([
      "/Users/me/srcEverything under",
      "/Users/me/src/appRepository",
      "docs@acme/docs 1.2.0",
      "tool/Users/me/src/app/bin/tool · sha256:0123456789ab…",
      "/srv/scratchFolder",
    ]);
    expect(options()[1]).toHaveClass("is-depth-1");
    expect(options()[0]).not.toHaveClass("is-depth-1");
    expect(
      screen.getAllByRole("presentation").map((heading) => heading.textContent),
    ).toEqual(["This computer", "MCP servers · This computer", "box (SSH)"]);
    expect(screen.getByText("This computer (local)")).toBeInTheDocument();
    // The arrows move the selection; the inspector follows.
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    expect(screen.getByText("/Users/me/src/app/.git")).toBeInTheDocument();
    expect(
      screen.getByText("Everything under /Users/me/src"),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    expect(
      screen.getByText("@acme/docs@1.2.0 (npm, pinned)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("1.2.0 · sha512:AbCdEfGhIjKl… · from npm view"),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "End" });
    expect(screen.getByText("box (SSH) (ssh:box)")).toBeInTheDocument();
    expect(screen.getByText("Before DevHub recorded when")).toBeInTheDocument();
  });

  it("filters by anything shown: a server's package, the machine, the git directory", async () => {
    render(<TrustSection trust={fakeTrust(GRANTS).api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    const filter = screen.getByRole("searchbox", {
      name: "Filter trust decisions",
    });
    fireEvent.change(filter, { target: { value: "@acme" } });
    expect(options()).toHaveLength(1);
    fireEvent.change(filter, { target: { value: "ssh:box" } });
    expect(options()).toHaveLength(1);
    fireEvent.change(filter, { target: { value: "app/.git" } });
    expect(options()).toHaveLength(1);
    fireEvent.change(filter, { target: { value: "nowhere" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("Nothing matches")).toBeInTheDocument();
  });

  it("adds a parent grant from a folder chosen on a machine", async () => {
    const trust = fakeTrust(GRANTS);
    render(<TrustSection trust={trust.api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Trust everything under a folder…" }),
    );
    fireEvent.change(await screen.findByRole("combobox", { name: "Machine" }), {
      target: { value: "ssh:box" },
    });
    await waitFor(() => {
      expect(trust.api.browse).toHaveBeenLastCalledWith("ssh:box", undefined);
    });
    fireEvent.click(await screen.findByRole("button", { name: "work" }));
    await waitFor(() => {
      expect(trust.api.browse).toHaveBeenLastCalledWith(
        "ssh:box",
        "/home/me/work",
      );
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Trust everything under /home/me/work",
      }),
    );
    await waitFor(() => {
      expect(options()).toHaveLength(6);
    });
    expect(trust.api.trustParent).toHaveBeenCalledWith(
      "ssh:box",
      "/home/me/work",
    );
  });

  it("revokes at once, and follows what main says changed", async () => {
    const trust = fakeTrust(GRANTS);
    render(<TrustSection trust={trust.api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    const revoke = screen.getByRole("button", { name: "Revoke" });
    revoke.focus();
    expect(revoke).toHaveFocus();
    fireEvent.click(revoke);
    await waitFor(() => {
      expect(options()).toHaveLength(4);
    });
    // The first in the tree: the parent grant.
    expect(trust.api.revoke).toHaveBeenCalledWith(GRANTS[3]?.id);
    act(() => {
      trust.push([]);
    });
    expect(screen.getByText("Nothing is trusted yet")).toBeInTheDocument();
  });

  it("says so when a revoke did not happen", async () => {
    const trust = fakeTrust(GRANTS);
    trust.api.revoke = () => Promise.reject(new Error("the file is read-only"));
    render(<TrustSection trust={trust.api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the file is read-only",
    );
    expect(options()).toHaveLength(5);
  });

  it("is a screen of the Settings window, after Terminal", async () => {
    const { client } = testClient(testConfig());
    render(
      <SettingsApp
        client={{ ...client, trust: fakeTrust(GRANTS).api }}
        saveDelayMs={TEST_SAVE_DELAY_MS}
      />,
    );
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toContain("Trust");
    fireEvent.click(screen.getByRole("tab", { name: "Trust" }));
    expect(
      await screen.findByRole("searchbox", { name: "Filter trust decisions" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
  });
});
