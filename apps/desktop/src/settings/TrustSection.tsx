/**
 * Settings ▸ Trust: every decision DevHub remembers about where a GUI Agent
 * may start and which MCP servers it may connect (`main/agent/folderTrust.ts`),
 * adding a parent grant, and taking any of them back.
 *
 * A collection, like Workspaces and Agents, drawn as a shallow tree, one
 * group per machine: the parent grants ("everything under a folder") first,
 * each with the repositories and folders it also covers stepped in under it,
 * then the repositories and folders no parent covers. Each machine's MCP
 * servers follow in a group of their own, each with its identity: the
 * package spec and what it was pinned to, or the program's path and hash.
 * Approvals of a whole configuration from before servers were trusted one by
 * one are a last group, until they become per-server grants.
 *
 * `+` adds a parent grant from here (a folder chosen on that machine, by
 * browsing its folders); `−` and the inspector's Revoke take the selected
 * one back. A filter above the list narrows it by anything shown. Revoking
 * applies at once; an Agent already running keeps running, and the next
 * open of an Agent's host it covered asks again.
 */

import { useEffect, useState } from "react";
import type {
  TrustFolderListingWire,
  TrustGrantWire,
  TrustMachineWire,
  TrustSettingsApi,
  TrustUnitWire,
} from "../ipc/trust";
import {
  FOLDER_REASON,
  identityFacts,
  identityTarget,
  machineLabel,
  shortHash,
  unitKind,
  unitPath,
} from "../shell/picker/trustWords";
import { Collection, type CollectionEntry } from "./Collection";
import { Group, Popup, Row } from "./controls";
import { failureWords } from "../shell/failure";

function isUnder(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

function machineOf(grant: TrustGrantWire): string {
  return grant.kind === "unit" ? grant.unit.machine : grant.machine;
}

function kindOf(grant: TrustGrantWire): string {
  if (grant.kind === "project-config") return "MCP and hook configuration";
  if (grant.kind === "mcp-server") return "MCP server";
  return unitKind(grant.unit);
}

function titleOf(grant: TrustGrantWire): string {
  if (grant.kind === "project-config") return grant.folder;
  if (grant.kind === "mcp-server") return grant.server.name;
  return unitPath(grant.unit);
}

/** The one fact that tells two servers apart: what they run, pinned to what. */
function serverNote(grant: TrustGrantWire & { kind: "mcp-server" }): string {
  const identity = grant.server.identity;
  const pkg = identity.package;
  if (pkg !== undefined)
    return pkg.resolved.kind === "resolved"
      ? `${pkg.name} ${pkg.resolved.version}`
      : `${pkg.spec}, unresolved`;
  if (identity.binary?.kind === "hashed")
    return `${identity.binary.path} · ${shortHash(identity.binary.sha256)}`;
  return identityTarget(identity);
}

/** Everything a filter can match, in one string. */
function searchable(grant: TrustGrantWire): string {
  const parts = [
    kindOf(grant),
    machineOf(grant),
    machineLabel(machineOf(grant)),
    titleOf(grant),
  ];
  if (grant.kind === "unit" && grant.unit.kind === "repository")
    parts.push(grant.unit.commonDir);
  if (grant.kind === "mcp-server") {
    parts.push(grant.server.file);
    for (const [label, value] of identityFacts(grant.server.identity))
      parts.push(label, value);
  }
  if (grant.kind === "project-config") {
    parts.push(...(grant.files ?? []));
    for (const server of grant.servers ?? [])
      parts.push(server.name, server.target);
  }
  return parts.join("\n").toLowerCase();
}

/** When, in the window's locale; a decision from before times were kept says so. */
export function grantedAtLabel(grantedAt: string | null): string {
  return grantedAt === null
    ? "Before DevHub recorded when"
    : new Date(grantedAt).toLocaleString();
}

/** The parent grant on the same machine that covers `unit`, nearest first. */
function coveringParent(
  unit: TrustUnitWire,
  grants: readonly TrustGrantWire[],
): (TrustGrantWire & { kind: "unit" }) | undefined {
  if (unit.kind === "parent") return undefined;
  const path = unitPath(unit);
  return grants
    .filter(
      (grant): grant is TrustGrantWire & { kind: "unit" } =>
        grant.kind === "unit" &&
        grant.unit.kind === "parent" &&
        grant.unit.machine === unit.machine &&
        isUnder(path, grant.unit.path),
    )
    .sort((a, b) => unitPath(b.unit).length - unitPath(a.unit).length)[0];
}

/**
 * The list as a tree: per machine, parent grants with what they cover under
 * them, then the rest; then that machine's servers; then old approvals.
 */
function treeOf(
  grants: readonly TrustGrantWire[],
): { readonly grant: TrustGrantWire; readonly entry: CollectionEntry }[] {
  const machines = [...new Set(grants.map(machineOf))].sort((a, b) =>
    a === "local" ? -1 : b === "local" ? 1 : a.localeCompare(b),
  );
  const out: { grant: TrustGrantWire; entry: CollectionEntry }[] = [];
  const add = (grant: TrustGrantWire, group: string, depth: number) => {
    out.push({
      grant,
      entry: {
        key: grant.id,
        title: titleOf(grant),
        note:
          grant.kind === "mcp-server"
            ? serverNote(grant)
            : grant.kind === "unit"
              ? kindOf(grant)
              : "Approved before servers were trusted one by one",
        glyph: <Glyph grant={grant} />,
        group,
        depth,
      },
    });
  };
  const byPath = (a: TrustGrantWire, b: TrustGrantWire) =>
    titleOf(a).localeCompare(titleOf(b));
  for (const machine of machines) {
    const here = grants.filter((grant) => machineOf(grant) === machine);
    const units = here.filter(
      (grant): grant is TrustGrantWire & { kind: "unit" } =>
        grant.kind === "unit",
    );
    const group = machineLabel(machine);
    const parents = units
      .filter((grant) => grant.unit.kind === "parent")
      .sort(byPath);
    const placed = new Set<string>();
    for (const parent of parents) {
      add(parent, group, 0);
      for (const unit of units.filter(
        (grant) =>
          grant.unit.kind !== "parent" &&
          coveringParent(grant.unit, units)?.id === parent.id,
      )) {
        add(unit, group, 1);
        placed.add(unit.id);
      }
    }
    for (const unit of units
      .filter((grant) => grant.unit.kind !== "parent" && !placed.has(grant.id))
      .sort(byPath))
      add(unit, group, 0);
    for (const server of here
      .filter((grant) => grant.kind === "mcp-server")
      .sort(byPath))
      add(server, `MCP servers · ${group}`, 0);
    for (const old of here.filter((grant) => grant.kind === "project-config"))
      add(old, `Earlier approvals · ${group}`, 0);
  }
  return out;
}

function Glyph({ grant }: { readonly grant: TrustGrantWire }) {
  if (grant.kind !== "unit") {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <rect x="3.4" y="4" width="13.2" height="5" rx="1.4" />
        <rect x="3.4" y="11" width="13.2" height="5" rx="1.4" />
        <path d="M6 6.5h.01M6 13.5h.01" />
      </svg>
    );
  }
  if (grant.unit.kind === "repository")
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <circle cx="6" cy="5" r="1.8" />
        <circle cx="6" cy="15" r="1.8" />
        <circle cx="14" cy="8" r="1.8" />
        <path d="M6 6.8v6.4M14 9.8c0 2.4-3 2.4-6.4 4" />
      </svg>
    );
  if (grant.unit.kind === "parent")
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <path d="M2.4 4.6a1.4 1.4 0 0 1 1.4-1.4h3.2l1.6 1.8h6.2a1.4 1.4 0 0 1 1.4 1.4v2" />
        <path d="M5.4 8.6a1.4 1.4 0 0 1 1.4-1.4h2.9l1.5 1.6h5.2a1.4 1.4 0 0 1 1.4 1.4v5.2a1.4 1.4 0 0 1-1.4 1.4H6.8a1.4 1.4 0 0 1-1.4-1.4z" />
      </svg>
    );
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M2.4 5.6a1.4 1.4 0 0 1 1.4-1.4h3.7l1.8 2h6.7a1.4 1.4 0 0 1 1.4 1.4v7a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4z" />
    </svg>
  );
}

function failureOf(error: unknown): string {
  return failureWords(error);
}

/** "Trust everything under a folder": a machine, and a folder on it, browsed. */
function AddParent({
  trust,
  onDone,
}: {
  readonly trust: TrustSettingsApi;
  readonly onDone: (grants?: readonly TrustGrantWire[]) => void;
}) {
  const [machines, setMachines] = useState<readonly TrustMachineWire[]>();
  const [machine, setMachine] = useState<string>("local");
  const [listing, setListing] = useState<TrustFolderListingWire>();
  const [typed, setTyped] = useState("");
  const [failure, setFailure] = useState<string>();

  const browse = (on: string, path?: string) => {
    setFailure(undefined);
    trust.browse(on as TrustMachineWire["id"], path).then(
      (next) => {
        setListing(next);
        setTyped(next.path);
      },
      (error: unknown) => {
        setFailure(failureOf(error));
      },
    );
  };

  useEffect(() => {
    let live = true;
    void trust.machines().then((next) => {
      if (!live) return;
      setMachines(next);
      browse(next[0]?.id ?? "local");
    });
    return () => {
      live = false;
    };
    // `browse` is this render's; the machines are read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trust]);

  const add = () => {
    if (listing === undefined) return;
    setFailure(undefined);
    trust
      .trustParent(machine as TrustMachineWire["id"], listing.path)
      .then(onDone, (error: unknown) => {
        setFailure(failureOf(error));
      });
  };

  return (
    <>
      <Group
        heading="Trust everything under a folder"
        note="Every repository and folder whose real path (symlinks resolved) is this folder or beneath it, on this machine only. MCP servers are still asked about one by one."
      >
        <Row label="Machine">
          <Popup
            label="Machine"
            value={machine}
            options={(
              machines ?? [{ id: "local", label: "This computer" }]
            ).map((each) => [each.id, each.label] as const)}
            onChange={(next) => {
              setMachine(next);
              browse(next);
            }}
          />
        </Row>
        <Row label="Folder">
          <form
            className="sf-trust-goto"
            onSubmit={(event) => {
              event.preventDefault();
              browse(machine, typed);
            }}
          >
            <input
              type="text"
              className="mac-field"
              aria-label="Folder path"
              spellCheck={false}
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
            <button type="submit" className="mac-button">
              Go
            </button>
          </form>
        </Row>
        <Row label="Inside">
          <div
            className="sf-trust-folders"
            role="group"
            aria-label="Folders inside"
          >
            {listing?.parent != null ? (
              <button
                type="button"
                className="sf-trust-folder"
                onClick={() => {
                  browse(machine, listing.parent ?? undefined);
                }}
              >
                ‹ {listing.parent}
              </button>
            ) : null}
            {(listing?.folders ?? []).map((name) => (
              <button
                key={name}
                type="button"
                className="sf-trust-folder"
                onClick={() => {
                  browse(
                    machine,
                    `${listing?.path === "/" ? "" : (listing?.path ?? "")}/${name}`,
                  );
                }}
              >
                {name}
              </button>
            ))}
            {listing !== undefined && listing.folders.length === 0 ? (
              <span className="mac-caption">No folders inside.</span>
            ) : null}
          </div>
        </Row>
      </Group>
      <div className="sf-trust-actions">
        <button
          type="button"
          className="mac-button"
          onClick={() => {
            onDone();
          }}
        >
          Cancel
        </button>
        <button
          type="button"
          className="mac-button default"
          disabled={listing === undefined}
          onClick={add}
        >
          {listing === undefined
            ? "Trust everything under it"
            : `Trust everything under ${listing.path}`}
        </button>
      </div>
      {failure === undefined ? null : (
        <p className="picker-note-failure" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

export function TrustSection({ trust }: { readonly trust: TrustSettingsApi }) {
  const [grants, setGrants] = useState<readonly TrustGrantWire[]>();
  const [query, setQuery] = useState("");
  const [wanted, setWanted] = useState(0);
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string>();

  useEffect(() => {
    let live = true;
    const unsubscribe = trust.onChanged((next) => {
      setGrants(next);
    });
    void trust.list().then((next) => {
      if (live) setGrants(next);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [trust]);

  const needle = query.trim().toLowerCase();
  const all = grants ?? [];
  const shown = treeOf(
    all.filter((grant) => needle === "" || searchable(grant).includes(needle)),
  );
  const selected =
    shown.length === 0 ? undefined : Math.min(wanted, shown.length - 1);
  const grant = selected === undefined ? undefined : shown[selected]?.grant;

  const revoke = (id: string) => {
    setFailure(undefined);
    trust.revoke(id).then(setGrants, (error: unknown) => {
      // Said where it was asked for: a revoke that did not happen must not
      // look as though it did.
      setFailure(failureOf(error));
    });
  };

  const cover =
    grant?.kind === "unit" ? coveringParent(grant.unit, all) : undefined;

  return (
    <Collection
      label="Trusted folders, repositories and MCP servers"
      entries={shown.map((each) => each.entry)}
      selected={adding ? undefined : selected}
      onSelect={(index) => {
        setAdding(false);
        setWanted(index);
      }}
      addLabel="Trust everything under a folder…"
      onAdd={() => {
        setFailure(undefined);
        setAdding(true);
      }}
      removeLabel="Revoke the selected decision"
      onRemove={() => {
        if (grant !== undefined) revoke(grant.id);
      }}
      filter={
        <input
          type="search"
          className="mac-field"
          aria-label="Filter trust decisions"
          placeholder="Filter"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setWanted(0);
          }}
        />
      }
      empty={
        adding
          ? { title: "", message: "" }
          : grants === undefined
            ? { title: "Reading…", message: "" }
            : needle !== ""
              ? {
                  title: "Nothing matches",
                  message: `No trust decision mentions “${query.trim()}”.`,
                }
              : {
                  title: "Nothing is trusted yet",
                  message:
                    "DevHub asks before a GUI Agent starts in a repository or folder it has not been told to trust, or on an MCP server it has not trusted. What you trust is listed here.",
                }
      }
      emptyBody={
        adding ? (
          <AddParent
            trust={trust}
            onDone={(next) => {
              setAdding(false);
              if (next !== undefined) setGrants(next);
            }}
          />
        ) : undefined
      }
    >
      {grant === undefined ? null : (
        <>
          <Group
            heading={kindOf(grant)}
            note="Revoking applies at once. Agents already running keep running; the next time an Agent starts here, DevHub asks again."
          >
            <Row label="Machine">
              <span className="sf-trust-path">
                {machineLabel(machineOf(grant))} ({machineOf(grant)})
              </span>
            </Row>
            {grant.kind === "unit" ? (
              <>
                <Row label={grant.unit.kind === "parent" ? "Folder" : "Path"}>
                  <span className="sf-trust-path">{unitPath(grant.unit)}</span>
                </Row>
                {grant.unit.kind === "repository" ? (
                  <Row
                    label="Git directory"
                    help="Every worktree of this repository shares it, so they share this trust."
                  >
                    <span className="sf-trust-path">
                      {grant.unit.commonDir}
                    </span>
                  </Row>
                ) : null}
                <Row label="Covers">
                  <span>
                    {grant.unit.kind === "folder"
                      ? FOLDER_REASON[grant.unit.reason]
                      : grant.unit.kind === "parent"
                        ? "Every repository and folder whose real path is this folder or beneath it, on this machine only, and their hooks. Not their MCP servers."
                        : "Every worktree of it and every committed folder in it, and its hooks."}
                  </span>
                </Row>
                {cover === undefined ? null : (
                  <Row label="Also covered by">
                    <span className="sf-trust-path">
                      Everything under {unitPath(cover.unit)}
                    </span>
                  </Row>
                )}
              </>
            ) : null}
            {grant.kind === "mcp-server" ? (
              <>
                <Row label="Name">
                  <span className="sf-trust-path">{grant.server.name}</span>
                </Row>
                <Row label="Found in">
                  <span className="sf-trust-path">{grant.server.file}</span>
                </Row>
                {identityFacts(grant.server.identity).map(([label, value]) => (
                  <Row key={label} label={label}>
                    <span className="sf-trust-path">{value}</span>
                  </Row>
                ))}
              </>
            ) : null}
            {grant.kind === "project-config" ? (
              <>
                <Row label="Folder">
                  <span className="sf-trust-path">{grant.folder}</span>
                </Row>
                <Row
                  label="Files"
                  help="Becomes one grant per server the next time an Agent starts in this folder with these files as they were approved."
                >
                  <span className="sf-trust-path">
                    {grant.files === null
                      ? "Approved before DevHub recorded which"
                      : grant.files.join(", ")}
                  </span>
                </Row>
                {grant.servers !== null && grant.servers.length > 0 ? (
                  <Row label="Servers">
                    <ul className="sf-trust-list">
                      {grant.servers.map((server) => (
                        <li
                          key={`${server.file}\0${server.name}`}
                          className="sf-trust-path"
                        >
                          {server.name} ({server.file}): {server.target}
                        </li>
                      ))}
                    </ul>
                  </Row>
                ) : null}
              </>
            ) : null}
            <Row label="Granted">
              <span>{grantedAtLabel(grant.grantedAt)}</span>
            </Row>
          </Group>
          <div className="sf-trust-actions">
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                revoke(grant.id);
              }}
            >
              Revoke
            </button>
          </div>
          {failure === undefined ? null : (
            <p className="picker-note-failure" role="alert">
              {failure}
            </p>
          )}
        </>
      )}
    </Collection>
  );
}
