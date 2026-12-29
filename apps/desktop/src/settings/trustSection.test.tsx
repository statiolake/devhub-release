// @vitest-environment jsdom

/**
 * Settings ▸ Trust: every remembered decision as a tree by machine and
 * parent grant, with each MCP server's identity; a filter over all of it;
 * adding a parent grant on a chosen machine; Revoke, from the keyboard,
 * that applies at once and says so when it did not.
 */

import { anNpxPackage } from "../model/mcpIdentity.testKit";
import { aWorkspaceId } from "../model/ids.testKit";
import { anUntrustedFolder } from "../model/trust.testKit";
import {
  THIS_MACHINE,
  machineOfHost,
  type MachineId,
  isThisMachine,
} from "../model/machineId";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UntrustedFolder } from "../model/trust";
import type {
  GitFolderWire,
  TrustGrantWire,
  TrustSettingsApi,
} from "../ipc/trust";
import { SettingsApp } from "./SettingsApp";
import { keyInList, testClient, testConfig } from "./settings.testKit";
import { TrustSection } from "./TrustSection";
import { Refusal } from "../model/refusal";
import { subscribeToUnhandled } from "../shell/failure";
import { installRoleKeys } from "../shell/accessibility/roleKeys";

// As the page's document has them.
installRoleKeys(document);

afterEach(cleanup);

const GRANTS: readonly TrustGrantWire[] = [
  {
    kind: "unit",
    id: "repository\0local\0/Users/me/src/app/.git",
    unit: {
      kind: "repository",
      machine: THIS_MACHINE,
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
      machine: machineOfHost("box"),
      path: "/srv/scratch",
      reason: "untracked",
    },
    grantedAt: null,
  },
  {
    kind: "mcp-server",
    id: "server\0local\0k1",
    key: "server\0local\0k1",
    machine: THIS_MACHINE,
    server: {
      name: "docs",
      file: "/Users/me/src/app/.mcp.json",
      identity: {
        transport: "stdio",
        command: "npx",
        args: ["-y", "@acme/docs@1.2.0"],
        env: [],
        package: anNpxPackage("@acme/docs@1.2.0", {
          version: "1.2.0",
          digest: "sha512-AbCdEfGhIjKlMnOp",
        }),
      },
    },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
  {
    kind: "unit",
    id: "parent\0local\0/Users/me/src",
    unit: { kind: "parent", machine: THIS_MACHINE, path: "/Users/me/src" },
    grantedAt: "2026-11-30T09:00:00.000Z",
  },
  {
    kind: "mcp-server",
    id: "server\0local\0k2",
    key: "server\0local\0k2",
    machine: THIS_MACHINE,
    server: {
      name: "tool",
      file: "/Users/me/src/app/.mcp.json",
      identity: {
        transport: "stdio",
        command: "./bin/tool",
        args: [],
        env: [],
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

function fakeTrust(
  initial: readonly TrustGrantWire[],
  untrusted: readonly UntrustedFolder[] = [],
  git: readonly GitFolderWire[] = [],
) {
  let untrustedListener:
    | ((next: readonly UntrustedFolder[]) => void)
    | undefined;
  let grants = initial;
  let listener: ((next: readonly TrustGrantWire[]) => void) | undefined;
  const api: TrustSettingsApi = {
    revoke: vi.fn((id: string) => {
      if (!grants.some((grant) => grant.id === id)) {
        return Promise.reject(new Error(`there is no trust decision ${id}`));
      }
      grants = grants.filter((grant) => grant.id !== id);
      listener?.(grants);
      return Promise.resolve();
    }),
    onGrants: (next) => {
      listener = next;
      queueMicrotask(() => listener?.(grants));
      return () => {
        listener = undefined;
      };
    },
    machines: () =>
      Promise.resolve([
        { id: THIS_MACHINE, label: "このマシン" },
        { id: machineOfHost("box"), label: "SSH: box" },
      ]),
    browse: vi.fn((machine: MachineId, path?: string) =>
      Promise.resolve({
        path: path ?? (isThisMachine(machine) ? "/Users/me" : "/home/me"),
        parent: path === undefined ? "/Users" : "/Users/me",
        folders: path === undefined ? ["work", "src"] : [],
      }),
    ),
    trustParent: vi.fn((machine: MachineId, path: string) => {
      grants = [
        ...grants,
        {
          kind: "unit",
          id: `parent\0${machine}\0${path}`,
          unit: {
            kind: "parent",
            machine,
            path,
          },
          grantedAt: "2026-11-30T10:00:00.000Z",
        },
      ];
      listener?.(grants);
      return Promise.resolve();
    }),
    onUntrusted: (next) => {
      untrustedListener = next;
      queueMicrotask(() => untrustedListener?.(untrusted));
      return () => {
        untrustedListener = undefined;
      };
    },
    trustWaiting: vi.fn(() => {
      untrustedListener?.([]);
      return Promise.resolve();
    }),
    onGitFolders: (next) => {
      queueMicrotask(() => next(git));
      return () => undefined;
    },
    askGitFolder: vi.fn(() => Promise.resolve()),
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

describe("a site the person answered for good", () => {
  it("is listed with what was said, found by it, and taken back", async () => {
    const { api } = fakeTrust([
      ...GRANTS,
      {
        kind: "site",
        id: "site\0https://a.example.com\0camera",
        site: "https://a.example.com",
        permission: "camera",
        allowed: false,
      },
    ]);
    render(<TrustSection trust={api} />);
    const row = await screen.findByRole("option", { name: /a\.example\.com/u });
    expect(row).toHaveTextContent("カメラの使用: いつも拒否");
    fireEvent.click(row);
    expect(screen.queryByText("承認日時")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: /a\.example\.com/u }),
      ).toBeNull();
    });
    expect(api.revoke).toHaveBeenCalledWith(
      "site\0https://a.example.com\0camera",
    );
  });
});

describe("Settings ▸ Trust", () => {
  it("has first the Workspaces whose settings files are not read, and trusts one in one press", async () => {
    const unit = {
      kind: "repository",
      machine: THIS_MACHINE,
      commonDir: "/Users/me/new/.git",
      worktree: "/Users/me/new",
    } as const;
    const { api } = fakeTrust(GRANTS, [
      anUntrustedFolder({
        workspace: aWorkspaceId("w1"),
        folder: "/Users/me/new",
        own: true,
        files: [".vscode/settings.json"],
        trust: { unit, realFolder: "/Users/me/new" },
      }),
      anUntrustedFolder({
        workspace: aWorkspaceId("w2"),
        folder: "/Users/me/other",
        own: true,
        files: [".devhub/editor-settings.toml"],
        trust: { unknown: "git did not answer" },
      }),
    ]);
    render(<TrustSection trust={api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(7);
    });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(".vscode/settings.json")).toBeVisible();
    // Where it cannot be told, there is why, and nothing to press.
    fireEvent.click(options()[1]!);
    expect(screen.getByText("git did not answer")).toBeVisible();
    expect(screen.queryByRole("button", { name: /を信頼$/u })).toBeNull();
    fireEvent.click(options()[0]!);
    fireEvent.click(
      screen.getByRole("button", { name: "このリポジトリを信頼" }),
    );
    expect(api.trustWaiting).toHaveBeenCalledWith("w1", unit);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
  });

  it("lists the folders whose own programs git does not use, with which, and asks about one", async () => {
    const { api } = fakeTrust(
      GRANTS,
      [],
      [
        {
          machine: THIS_MACHINE,
          root: "/home/user/api",
          programs: ["filter.f.clean", "hooks/post-checkout"],
        },
      ],
    );
    render(<TrustSection trust={api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(6);
    });
    fireEvent.click(options()[0]!);
    expect(
      screen.getByText("filter.f.clean、hooks/post-checkout"),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "信頼を確認…" }));
    expect(api.askGitFolder).toHaveBeenCalledWith("local", "/home/user/api");
    // The one after it is the first grant.
    fireEvent.click(options()[1]!);
    expect(screen.getByRole("button", { name: "取り消す" })).toBeVisible();
  });

  it("is a tree by machine: parent grants with what they cover under them, then the rest, then the servers", async () => {
    render(<TrustSection trust={fakeTrust(GRANTS).api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    expect(options().map((option) => option.textContent)).toEqual([
      "src/Users/me/src",
      "app/Users/me/src/app",
      "docs@acme/docs 1.2.0",
      "tool/Users/me/src/app/bin/tool · sha256:0123456789ab…",
      "scratch/srv/scratch",
    ]);
    // What each is, which its glyph alone says in the list.
    expect(
      options().map((option) =>
        within(option).getByRole("img").getAttribute("aria-label"),
      ),
    ).toEqual([
      "フォルダ以下すべて",
      "リポジトリ",
      "MCP サーバー",
      "MCP サーバー",
      "フォルダ",
    ]);
    expect(options()[1]!.style.getPropertyValue("--depth")).toBe("1");
    expect(options()[0]!.style.getPropertyValue("--depth")).toBe("0");
    expect(
      screen.getAllByRole("presentation").map((heading) => heading.textContent),
    ).toEqual(["このマシン", "MCP サーバー · このマシン", "SSH: box"]);
    const machineRow = () =>
      screen.getByText("マシン").closest(".sf-row")?.textContent;
    expect(machineRow()).toBe("マシンlocalこのマシン");
    // The arrows move the selection; the inspector follows.
    keyInList("ArrowDown");
    expect(screen.getByText("/Users/me/src/app/.git")).toBeInTheDocument();
    expect(screen.getByText("/Users/me/src 以下をすべて")).toBeInTheDocument();
    keyInList("ArrowDown");
    expect(
      screen.getByText("@acme/docs@1.2.0 (npm, 固定)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("1.2.0 · sha512:AbCdEfGhIjKl… · npm view から"),
    ).toBeInTheDocument();
    keyInList("End");
    expect(machineRow()).toBe("マシンssh:boxSSH: box");
    expect(screen.getByText("DevHub が日時を記録する前")).toBeInTheDocument();
  });

  it("filters by anything shown: a server's package, the machine, the git directory", async () => {
    render(<TrustSection trust={fakeTrust(GRANTS).api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    const filter = screen.getByRole("searchbox", {
      name: "信頼の決定を絞り込む",
    });
    fireEvent.change(filter, { target: { value: "@acme" } });
    expect(options()).toHaveLength(1);
    fireEvent.change(filter, { target: { value: "ssh:box" } });
    expect(options()).toHaveLength(1);
    fireEvent.change(filter, { target: { value: "app/.git" } });
    expect(options()).toHaveLength(1);
    // Each word of it, in any order, and Return goes to what is found.
    fireEvent.change(filter, { target: { value: "1.2.0 DOCS" } });
    expect(options()).toHaveLength(1);
    fireEvent.keyDown(filter, { key: "Enter" });
    expect(options()[0]).toHaveFocus();
    fireEvent.keyDown(filter, { key: "Escape" });
    expect(filter).toHaveValue("");
    fireEvent.change(filter, { target: { value: "nowhere" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("一致するものはありません")).toBeInTheDocument();
  });

  it("adds a parent grant from a folder chosen on a machine", async () => {
    const trust = fakeTrust(GRANTS);
    render(<TrustSection trust={trust.api} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    fireEvent.click(
      screen.getByRole("button", { name: "フォルダ以下をすべて信頼…" }),
    );
    fireEvent.change(await screen.findByRole("combobox", { name: "マシン" }), {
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
        name: "/home/me/work 以下をすべて信頼",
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
    const revoke = screen.getByRole("button", { name: "取り消す" });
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
    expect(screen.getByText("まだ何も信頼していません")).toBeInTheDocument();
  });

  it("says so when a revoke did not happen", async () => {
    const trust = fakeTrust(GRANTS);
    const revoke = () => Promise.reject(new Refusal("the file is read-only"));
    render(<TrustSection trust={{ ...trust.api, revoke }} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the file is read-only",
    );
    expect(options()).toHaveLength(5);
    // It was of that one, and is not said of the next.
    fireEvent.click(options()[1]!);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a revoke that failed once another is selected by the window, not under that one", async () => {
    const trust = fakeTrust(GRANTS);
    let fail: (why: Error) => void = () => undefined;
    const revoke = () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      });
    const said: string[] = [];
    const off = subscribeToUnhandled((error) => said.push(error.code));
    render(<TrustSection trust={{ ...trust.api, revoke }} />);
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
    fireEvent.click(options()[1]!);
    await act(async () => {
      fail(new Refusal("the file is read-only"));
      await Promise.resolve();
    });
    expect(said).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    off();
  });

  it("is a screen of the Settings window, after Terminal", async () => {
    const { client } = testClient(testConfig());
    render(
      <SettingsApp client={{ ...client, trust: fakeTrust(GRANTS).api }} />,
    );
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toContain("信頼");
    fireEvent.click(screen.getByRole("tab", { name: "信頼" }));
    expect(
      await screen.findByRole("searchbox", { name: "信頼の決定を絞り込む" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(options()).toHaveLength(5);
    });
  });
});
