/**
 * Settings ▸ Trust: every decision DevHub remembers about where a GUI Agent
 * may start and which MCP servers it may connect (`main/trust/folderTrust.ts`),
 * adding a parent grant, and taking any of them back.
 *
 * First stand the open Workspaces whose own settings files are not read,
 * since nobody trusts their folder: each with what trusting it would trust,
 * and the button that does. Then the folders whose repository names programs
 * DevHub's git does not use for the same reason, each with the way to the
 * question of trust.
 *
 * A collection, like Workspaces and Agents, drawn as a shallow tree, one
 * group per machine: the parent grants ("everything under a folder") first,
 * each with the repositories and folders it also covers stepped in under it,
 * then the repositories and folders no parent covers. Each machine's MCP
 * servers follow in a group of their own, each with its identity: the
 * package spec and what it was pinned to, or the program's path and hash.
 * Last come the sites: each permission the person gave or refused one for
 * good in the browser's question.
 *
 * `+` adds a parent grant from here (a folder chosen on that machine, by
 * browsing its folders); `−` and the inspector's Revoke take the selected
 * one back. A filter above the list narrows it by anything shown. Revoking
 * applies at once; an Agent already running keeps running, and the next
 * open of an Agent's host it covered asks again.
 */

import {
  isThisMachine,
  THIS_MACHINE,
  type MachineId,
} from "../model/machineId";
import { machineLabel } from "../model/machineName";
import { Answers } from "../shell/components/shell/Answers";
import { useCallback, useEffect, useRef, useState } from "react";
import { sitePermissionWords } from "../model/sitePermissions";
import type {
  GitFolderWire,
  MachineGrantWire,
  SiteDecisionWire,
  TrustFolderListingWire,
  TrustGrantWire,
  TrustMachineWire,
  TrustSettingsApi,
  TrustUnitWire,
  UntrustedFolderWire,
} from "../ipc/trust";
import { identityTarget } from "../model/mcpIdentityWords";
import { coveringParents, unitPath } from "../model/trustUnits";
import {
  FOLDER_TRUST_COVERS,
  GIT_WITHOUT_PROGRAMS,
} from "../model/settingsProblems";
import {
  identityFacts,
  shortHash,
  unitFacts,
  unitKind,
} from "../shell/picker/trustWords";
import { Collection, type CollectionEntry, useSelection } from "./Collection";
import {
  WideRow,
  EmptyLine,
  FailureNote,
  Group,
  Popup,
  ReadAgain,
  Row,
} from "./controls";
import { useReading } from "../shell/useReading";
import { recordedTime } from "../model/clockTime";
import { failureWords } from "../shell/failure";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { PathLabel } from "../shell/components/shell/PathLabel";
import type { Wording } from "../model/notice";
import { baseName } from "../model/pathNames";

const UNTRUSTED_FOLDERS = "信頼していないフォルダ";
const GIT_FOLDERS = "Git がプログラムを使っていないフォルダ";
const MCP_SERVERS = "MCP サーバー";
const SITES = "サイト";

/** The lists of the page that have a title of their own; a machine's is its name. */
export const TRUST_LISTS = [
  UNTRUSTED_FOLDERS,
  GIT_FOLDERS,
  MCP_SERVERS,
  SITES,
] as const;

/** What was said of a site: 「カメラの使用: いつも拒否」. */
function siteNote(grant: SiteDecisionWire): string {
  return `${sitePermissionWords([grant.permission])}: ${siteAnswer(grant)}`;
}

function siteAnswer(grant: SiteDecisionWire): string {
  return grant.allowed ? "いつも許可" : "いつも拒否";
}

function machineOf(grant: MachineGrantWire): MachineId {
  return grant.kind === "unit" ? grant.unit.machine : grant.machine;
}

function kindOf(grant: TrustGrantWire): string {
  if (grant.kind === "mcp-server") return MCP_SERVERS;
  if (grant.kind === "site") return SITES;
  return unitKind(grant.unit);
}

/** What it is known by, whole: a server's name, a folder's path. */
function nameOf(grant: TrustGrantWire): string {
  if (grant.kind === "mcp-server") return grant.server.name;
  if (grant.kind === "site") return grant.site;
  return unitPath(grant.unit);
}

/** The one fact that tells two servers apart: what they run, pinned to what. */
function serverNote(grant: TrustGrantWire & { kind: "mcp-server" }): string {
  const identity = grant.server.identity;
  const pkg = identity.package;
  if (pkg !== undefined)
    return pkg.resolved.kind === "resolved"
      ? `${pkg.name} ${pkg.resolved.version}`
      : `${pkg.spec}（未解決）`;
  if (identity.binary?.kind === "hashed")
    return `${identity.binary.path} · ${shortHash(identity.binary.sha256)}`;
  return identityTarget(identity);
}

/** Everything a filter can match, in one string. */
function searchable(grant: TrustGrantWire): string {
  if (grant.kind === "site")
    return `${kindOf(grant)}\n${grant.site}\n${siteNote(grant)}`.toLowerCase();
  const parts = [
    kindOf(grant),
    machineOf(grant),
    machineLabel(machineOf(grant)),
    nameOf(grant),
  ];
  if (grant.kind === "unit" && grant.unit.kind === "repository")
    parts.push(grant.unit.commonDir);
  if (grant.kind === "mcp-server") {
    parts.push(grant.server.file);
    for (const [label, value] of identityFacts(grant.server.identity))
      parts.push(label, value);
  }
  return parts.join("\n").toLowerCase();
}

/** When, in the window's locale; a decision from before times were kept says so. */
function grantedAtLabel(grantedAt: string | null): string {
  return grantedAt === null
    ? "DevHub が日時を記録する前"
    : recordedTime(grantedAt);
}

/** The nearest parent grant that covers `unit`; one that is a parent itself is under none. */
function coveringParent(
  unit: TrustUnitWire,
  grants: readonly TrustGrantWire[],
) {
  return unit.kind === "parent"
    ? undefined
    : coveringParents(grants, unit.machine, unitPath(unit))[0];
}

/**
 * The list as a tree: per machine, parent grants with what they cover under
 * them, then the rest; then that machine's servers. The sites after them all.
 */
function treeOf(
  all: readonly TrustGrantWire[],
): { readonly grant: TrustGrantWire; readonly entry: CollectionEntry }[] {
  const grants = all.filter(
    (grant): grant is MachineGrantWire => grant.kind !== "site",
  );
  const machines = [...new Set(grants.map(machineOf))].sort((a, b) =>
    isThisMachine(a) ? -1 : isThisMachine(b) ? 1 : a.localeCompare(b),
  );
  const out: { grant: TrustGrantWire; entry: CollectionEntry }[] = [];
  const add = (grant: TrustGrantWire, group: string, depth: number) => {
    out.push({
      grant,
      entry: {
        key: grant.id,
        ...(grant.kind === "mcp-server"
          ? { title: nameOf(grant), note: serverNote(grant) }
          : grant.kind === "site"
            ? { title: nameOf(grant), note: siteNote(grant) }
            : { title: baseName(nameOf(grant)), path: nameOf(grant) }),
        glyph: <Glyph grant={grant} />,
        kind: kindOf(grant),
        group,
        depth,
      },
    });
  };
  const byPath = (a: TrustGrantWire, b: TrustGrantWire) =>
    nameOf(a).localeCompare(nameOf(b));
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
      add(server, `${MCP_SERVERS} · ${group}`, 0);
  }
  for (const site of all
    .filter((grant) => grant.kind === "site")
    .sort((a, b) => byPath(a, b) || a.permission.localeCompare(b.permission)))
    add(site, SITES, 0);
  return out;
}

function Glyph({ grant }: { readonly grant: TrustGrantWire }) {
  if (grant.kind === "site")
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <circle cx="10" cy="10" r="7" />
        <path d="M3 10h14M10 3c2.4 2 3.4 4.4 3.4 7s-1 5-3.4 7c-2.4-2-3.4-4.4-3.4-7s1-5 3.4-7z" />
      </svg>
    );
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

/** What could not be listed among the folders, in their place. */
function Unlisted({
  summary,
  detail,
  again,
}: Wording & { readonly again: () => void }) {
  return (
    <div className="sf-trust-unlisted">
      <p className="picker-note-failure" role="alert">
        {`${summary}: ${detail ?? ""}`}
      </p>
      <ReadAgain again={again} />
    </div>
  );
}

/** "Trust everything under a folder": a machine, and a folder on it, browsed. */
function AddParent({
  trust,
  onDone,
}: {
  readonly trust: TrustSettingsApi;
  readonly onDone: () => void;
}) {
  const [machines, setMachines] = useState<readonly TrustMachineWire[]>();
  const [machine, setMachine] = useState(THIS_MACHINE);
  const [listing, setListing] = useState<TrustFolderListingWire>();
  const [typed, setTyped] = useState("");
  const [failure, setFailure] = useState<string>();
  /** The folder that could not be listed, and why. */
  const [unlisted, setUnlisted] = useState<{
    readonly path: string | undefined;
    readonly reason: string;
  }>();
  // The folder being listed; the newest asked for is the one listed.
  const [asked, setAsked] = useState<{ readonly path: string | undefined }>();
  const newest = useRef<object>(undefined);

  const browse = (on: MachineId, path?: string) => {
    const mine = { path };
    newest.current = mine;
    setAsked(mine);
    setFailure(undefined);
    setUnlisted(undefined);
    trust
      .browse(on, path)
      .then(
        (next) => {
          if (newest.current !== mine) return;
          setListing(next);
          setTyped(next.path);
        },
        (error: unknown) => {
          if (newest.current === mine)
            setUnlisted({ path, reason: failureWords(error) });
        },
      )
      .finally(() => {
        if (newest.current === mine) setAsked(undefined);
      });
  };

  const reading = useReading(
    useCallback(() => trust.machines(), [trust]),
    useCallback((next: readonly TrustMachineWire[]) => {
      setMachines(next);
      browse(next[0]?.id ?? THIS_MACHINE);
      // `browse` is this render's; the machines are read once.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const add = () => {
    if (listing === undefined) return;
    setFailure(undefined);
    trust.trustParent(machine, listing.path).then(onDone, (error: unknown) => {
      setFailure(failureWords(error));
    });
  };

  return (
    <>
      <Group
        heading="フォルダ以下をすべて信頼"
        note="MCP サーバーは引き続き個別に確認する。"
      >
        <Row label="マシン">
          <Popup
            label="マシン"
            value={machine}
            options={(
              machines ?? [
                { id: THIS_MACHINE, label: machineLabel(THIS_MACHINE) },
              ]
            ).map((each) => [each.id, each.label] as const)}
            onChange={(next) => {
              setMachine(next);
              // The folders shown are the other machine's.
              setListing(undefined);
              browse(next);
            }}
          />
        </Row>
        <Row label="フォルダ">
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
              aria-label="フォルダのパス"
              spellCheck={false}
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
            <button type="submit" className="mac-button">
              移動
            </button>
          </form>
        </Row>
        <WideRow>
          <div
            className="sf-trust-folders"
            role="group"
            aria-label="中のフォルダ"
          >
            {listing?.parent != null ? (
              <button
                type="button"
                className="mac-list-row sf-trust-folder"
                onClick={() => {
                  browse(machine, listing.parent ?? undefined);
                }}
              >
                ‹ <PathLabel path={listing.parent} />
              </button>
            ) : null}
            {(listing?.folders ?? []).map((name) => (
              <button
                key={name}
                type="button"
                className="mac-list-row sf-trust-folder"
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
              <EmptyLine>中にフォルダはない。</EmptyLine>
            ) : null}
          </div>
          {machines === undefined ? (
            reading.failure === undefined ? (
              <Waiting line label="マシンの一覧を読み込み中…" />
            ) : (
              <Unlisted
                summary="マシンの一覧を読み込めませんでした"
                detail={reading.failure}
                again={reading.again}
              />
            )
          ) : unlisted !== undefined ? (
            <Unlisted
              summary={`${unlisted.path ?? "ホームフォルダ"} の中を読み込めませんでした`}
              detail={unlisted.reason}
              again={() => {
                browse(machine, unlisted.path);
              }}
            />
          ) : asked === undefined ? null : (
            <Waiting
              key={asked.path}
              line
              label={`${asked.path ?? "ホームフォルダ"} の中を読み込み中…`}
            />
          )}
        </WideRow>
      </Group>
      <Answers
        className="sf-trust-actions"
        by={{
          cancel: (
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                onDone();
              }}
            >
              キャンセル
            </button>
          ),
          default: (
            <button
              type="button"
              className="mac-button"
              data-kind="primary"
              disabled={listing === undefined}
              onClick={add}
            >
              {listing === undefined
                ? "その下をすべて信頼"
                : `${listing.path} 以下をすべて信頼`}
            </button>
          ),
        }}
      />
      <FailureNote reason={failure} />
    </>
  );
}

/** A row for each fact, as the trust question lists them. */
function FactRows({
  facts,
}: {
  readonly facts: readonly (readonly [string, string])[];
}) {
  return facts.map(([label, value]) => (
    <Row key={label} label={label}>
      <span className="sf-fact">{value}</span>
    </Row>
  ));
}

/** The entry of a folder a Workspace goes without something for want of the trust of. */
function untrustedEntry(one: UntrustedFolderWire): CollectionEntry {
  return {
    key: `untrusted\0${one.workspace}\0${one.folder}`,
    title: baseName(one.folder),
    path: one.folder,
    glyph: <span className="mac-severity mac-severity-warning" />,
    kind: UNTRUSTED_FOLDERS,
    group: UNTRUSTED_FOLDERS,
  };
}

/** One such folder: what it goes without, why, and trusting it. */
function UntrustedFolder({
  one,
  trust,
}: {
  readonly one: UntrustedFolderWire;
  readonly trust: TrustSettingsApi;
}) {
  const [failure, setFailure] = useState<string>();
  const waits = one.trust;
  return (
    <>
      <Group
        heading={UNTRUSTED_FOLDERS}
        {...("unit" in waits ? { note: FOLDER_TRUST_COVERS } : {})}
      >
        <Row
          label={
            one.own ? "ワークスペースのフォルダ" : "開いたファイルのフォルダ"
          }
        >
          <span className="sf-fact">{one.folder}</span>
        </Row>
        {(
          [
            ["起動していない言語サーバー", one.servers],
            ["起動していない拡張機能", one.extensions],
            ["読んでいないファイル", one.files],
          ] as const
        ).map(([label, names]) =>
          names.length === 0 ? null : (
            <Row key={label} label={label}>
              <span className="sf-fact">{names.join("、")}</span>
            </Row>
          ),
        )}
        {"unit" in waits ? (
          <>
            <Row label="マシン">
              <span className="sf-fact">
                {machineLabel(waits.unit.machine)}
              </span>
            </Row>
            <Row label={`信頼していない${unitKind(waits.unit)}`}>
              <span className="sf-fact">{unitPath(waits.unit)}</span>
            </Row>
            <FactRows facts={unitFacts(waits.unit)} />
          </>
        ) : (
          <Row label="信頼しているか判断できない理由">
            <span>{waits.unknown}</span>
          </Row>
        )}
      </Group>
      {"unit" in waits ? (
        <div className="sf-trust-actions">
          <button
            type="button"
            className="mac-button"
            data-kind="primary"
            onClick={() => {
              setFailure(undefined);
              trust
                .trustWaiting(one.workspace, waits.unit)
                .catch((error: unknown) => {
                  setFailure(failureWords(error));
                });
            }}
          >
            {`この${unitKind(waits.unit)}を信頼`}
          </button>
        </div>
      ) : null}
      <FailureNote reason={failure} />
    </>
  );
}

/** The entry of a folder whose repository's own programs git does not use. */
function gitEntry(one: GitFolderWire): CollectionEntry {
  return {
    key: `git\0${one.machine}\0${one.folder}`,
    title: baseName(one.folder),
    path: one.folder,
    glyph: <span className="mac-severity mac-severity-warning" />,
    kind: GIT_FOLDERS,
    group: GIT_FOLDERS,
  };
}

/** One such folder: what is not used, what comes of it, and the question of trust. */
function GitFolder({
  one,
  trust,
}: {
  readonly one: GitFolderWire;
  readonly trust: TrustSettingsApi;
}) {
  const [failure, setFailure] = useState<string>();
  return (
    <>
      <Group heading={GIT_FOLDERS} note={GIT_WITHOUT_PROGRAMS}>
        <Row label="フォルダ">
          <span className="sf-fact">{one.folder}</span>
        </Row>
        <Row label="マシン">
          <span className="sf-fact">{machineLabel(one.machine)}</span>
        </Row>
        <Row
          label="使っていないプログラム"
          help="リポジトリの Git の設定の項目か、フック。"
        >
          <span className="sf-fact">{one.programs.join("、")}</span>
        </Row>
      </Group>
      <div className="sf-trust-actions">
        <button
          type="button"
          className="mac-button"
          data-kind="primary"
          onClick={() => {
            setFailure(undefined);
            trust
              .askGitFolder(one.machine, one.folder)
              .catch((error: unknown) => {
                setFailure(failureWords(error));
              });
          }}
        >
          信頼を確認…
        </button>
      </div>
      <FailureNote reason={failure} />
    </>
  );
}

export function TrustSection({ trust }: { readonly trust: TrustSettingsApi }) {
  const [grants, setGrants] = useState<readonly TrustGrantWire[]>();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string>();

  useEffect(() => trust.onGrants(setGrants), [trust]);

  const [untrusted, setUntrusted] = useState<readonly UntrustedFolderWire[]>(
    [],
  );
  useEffect(() => trust.onUntrusted(setUntrusted), [trust]);
  const [gits, setGits] = useState<readonly GitFolderWire[]>([]);
  useEffect(() => trust.onGitFolders(setGits), [trust]);

  const needle = query.trim().toLowerCase();
  const all = grants ?? [];
  const shown = treeOf(
    all.filter((grant) => needle === "" || searchable(grant).includes(needle)),
  );
  const waiting = untrusted.filter(
    (one) => needle === "" || one.folder.toLowerCase().includes(needle),
  );
  const without = gits.filter(
    (one) => needle === "" || one.folder.toLowerCase().includes(needle),
  );
  const entries = [
    ...waiting.map(untrustedEntry),
    ...without.map(gitEntry),
    ...shown.map((each) => each.entry),
  ];
  const { selected, form, select } = useSelection(
    entries.map((each) => each.key),
  );
  const waits = selected === undefined ? undefined : waiting[selected];
  const git =
    selected === undefined ? undefined : without[selected - waiting.length];
  const grant =
    selected === undefined
      ? undefined
      : shown[selected - waiting.length - without.length]?.grant;

  const revoke = (id: string) => {
    setFailure(undefined);
    trust.revoke(id).catch((error: unknown) => {
      // Said where it was asked for: a revoke that did not happen must not
      // look as though it did.
      setFailure(failureWords(error));
    });
  };

  const cover =
    grant?.kind === "unit" ? coveringParent(grant.unit, all) : undefined;

  return (
    <Collection
      label="信頼したフォルダ、リポジトリ、MCP サーバーと、サイトへの答え"
      entries={entries}
      selected={adding ? undefined : selected}
      form={form}
      onSelect={(index) => {
        setAdding(false);
        select(entries[index]?.key, index);
      }}
      addLabel="フォルダ以下をすべて信頼…"
      onAdd={() => {
        setFailure(undefined);
        setAdding(true);
      }}
      removeLabel="選択した決定を取り消す"
      removable={waits === undefined && git === undefined}
      whyKept="まだ信頼していないので、取り消すものはありません。"
      onRemove={() => {
        if (grant !== undefined) revoke(grant.id);
      }}
      filter={{
        what: "信頼の決定",
        query,
        onQuery: (next) => {
          setQuery(next);
          // What was selected may not be among them.
          select(undefined, 0);
        },
      }}
      empty={{ title: "まだ何も信頼していません", message: "" }}
      emptyBody={
        adding ? (
          <AddParent
            trust={trust}
            onDone={() => {
              setAdding(false);
            }}
          />
        ) : grants !== undefined ? undefined : (
          <Waiting label="信頼の決定を読み込み中…" />
        )
      }
    >
      {waits !== undefined ? (
        <UntrustedFolder one={waits} trust={trust} />
      ) : git !== undefined ? (
        <GitFolder one={git} trust={trust} />
      ) : grant === undefined ? null : (
        <>
          <Group
            heading={kindOf(grant)}
            note={
              grant.kind === "site"
                ? "取り消すと、サイトが次に求めたときにもう一度確認する。"
                : "取り消しても、実行中のエージェントは止まらない。"
            }
          >
            {grant.kind === "site" ? (
              <>
                <Row label="サイト">
                  <span className="sf-fact">{grant.site}</span>
                </Row>
                <Row label={sitePermissionWords([grant.permission])}>
                  <span>{siteAnswer(grant)}</span>
                </Row>
              </>
            ) : (
              /* The machine by its name; its id, as the list is searched by, small under the label. */
              <Row label="マシン" help={<code>{machineOf(grant)}</code>}>
                <span className="sf-fact">
                  {machineLabel(machineOf(grant))}
                </span>
              </Row>
            )}
            {grant.kind === "unit" ? (
              <>
                <Row label={grant.unit.kind === "parent" ? "フォルダ" : "パス"}>
                  <span className="sf-fact">{unitPath(grant.unit)}</span>
                </Row>
                <FactRows facts={unitFacts(grant.unit)} />
                {cover === undefined ? null : (
                  <Row label="ほかに含まれる信頼">
                    <span className="sf-fact">
                      {unitPath(cover.unit)} 以下をすべて
                    </span>
                  </Row>
                )}
              </>
            ) : null}
            {grant.kind === "mcp-server" ? (
              <>
                <Row label="名前">
                  <span className="sf-fact">{grant.server.name}</span>
                </Row>
                <Row label="検出場所">
                  <span className="sf-fact">{grant.server.file}</span>
                </Row>
                <FactRows facts={identityFacts(grant.server.identity)} />
              </>
            ) : null}
            {grant.kind === "site" ? null : (
              <Row label="承認日時">
                <span>{grantedAtLabel(grant.grantedAt)}</span>
              </Row>
            )}
          </Group>
          <div className="sf-trust-actions">
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                revoke(grant.id);
              }}
            >
              取り消す
            </button>
          </div>
          <FailureNote reason={failure} />
        </>
      )}
    </Collection>
  );
}
