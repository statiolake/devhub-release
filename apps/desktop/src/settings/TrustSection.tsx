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

import { AskButton } from "../shell/components/AskButton";
import { hasTypedWords } from "../model/listFilter";
import { SeverityMark } from "../shell/components/SeverityMark";
import { byName } from "../model/nameOrder";
import { ASK_TRUST_LABEL } from "../model/noticeWords";
import { FolderGlyph } from "./glyphs";
import {
  isThisMachine,
  THIS_MACHINE,
  type MachineId,
} from "../model/machineId";
import { machineLabel } from "../model/machineName";
import { AnswerRow } from "../shell/components/shell/Answers";
import { useCallback, useEffect, useRef, useState } from "react";
import { sitePermissionWords } from "../model/sitePermissions";
import { identityTarget } from "../model/mcpIdentity";
import {
  MCP_SERVER_KIND,
  type TrustGrant,
  type TrustUnit,
  type UntrustedFolder,
  coveringParents,
  unitKind,
  unitPath,
  trustMachine,
  trustsUnit,
} from "../model/trust";
import type {
  GitFolderWire,
  SiteDecisionWire,
  TrustFolderListingWire,
  TrustGrantWire,
  TrustMachineWire,
  TrustSettingsApi,
} from "../ipc/trust";
import {
  FOLDER_TRUST_COVERS,
  GIT_WITHOUT_PROGRAMS,
} from "../model/settingsProblems";
import {
  identityFacts,
  shortHash,
  unitFacts,
  MACHINE_LABEL,
  FOUND_IN,
  belowWords,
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
  useAttempt,
} from "./controls";
import { type Unread, useReading, whileAsked } from "../shell/useReading";
import { recordedTime } from "../model/clockTime";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { PathLabel } from "../shell/components/shell/PathLabel";
import { baseName } from "../model/pathNames";
import { joinPath } from "../model/pathNames.js";

/** A listed folder as the page says it: none asked for is the machine's home. */
function folderNamed(path: string | undefined): string {
  return path ?? "ホームフォルダ";
}

/** Trusting a folder and all below it. */
const TRUST_BELOW = "フォルダ以下をすべて信頼";

const UNTRUSTED_FOLDERS = "信頼していないフォルダ";
const GIT_FOLDERS = "Git がプログラムを使っていないフォルダ";
const SITES = "サイト";

/** The lists of the page that have a title of their own; a machine's is its name. */
export const TRUST_LISTS = [
  UNTRUSTED_FOLDERS,
  GIT_FOLDERS,
  MCP_SERVER_KIND,
  SITES,
] as const;

/** What was said of a site: 「カメラの使用: いつも拒否」. */
function siteNote(grant: SiteDecisionWire): string {
  return `${sitePermissionWords([grant.permission])}: ${siteAnswer(grant)}`;
}

function siteAnswer(grant: SiteDecisionWire): string {
  return grant.allowed ? "いつも許可" : "いつも拒否";
}

function kindOf(grant: TrustGrantWire): string {
  if (grant.kind === "mcp-server") return MCP_SERVER_KIND;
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
  if (identity.transport === "http") return identityTarget(identity);
  const pkg = identity.package;
  if (pkg !== undefined)
    return pkg.resolved.kind === "resolved"
      ? `${pkg.name} ${pkg.resolved.version}`
      : `${pkg.spec}（未解決）`;
  if (identity.binary?.kind === "hashed")
    return `${identity.binary.path} · ${shortHash(identity.binary.sha256)}`;
  return identityTarget(identity);
}

/** Everything a filter can match. */
function searchable(grant: TrustGrantWire): readonly string[] {
  if (grant.kind === "site")
    return [kindOf(grant), grant.site, siteNote(grant)];
  const parts = [
    kindOf(grant),
    trustMachine(grant),
    machineLabel(trustMachine(grant)),
    nameOf(grant),
  ];
  if (grant.kind === "unit" && grant.unit.kind === "repository")
    parts.push(grant.unit.commonDir);
  if (grant.kind === "mcp-server") {
    parts.push(grant.server.file);
    for (const [label, value] of identityFacts(grant.server.identity))
      parts.push(label, value);
  }
  return parts;
}

/** When, in the window's locale; a decision from before times were kept says so. */
function grantedAtLabel(grantedAt: string | null): string {
  return grantedAt === null
    ? "DevHub が日時を記録する前"
    : recordedTime(grantedAt);
}

/** What is trusted on a machine, of all that is remembered: what is left is the sites'. */
function onMachines(all: readonly TrustGrantWire[]): readonly TrustGrant[] {
  return all.filter((grant) => grant.kind !== "site");
}

/** The nearest parent grant that covers `unit`; one that is a parent itself is under none. */
function coveringParent(unit: TrustUnit, grants: readonly TrustGrant[]) {
  return unit.kind === "parent"
    ? undefined
    : coveringParents(grants, unit.machine, unitPath(unit))[0];
}

/** A grant, and the row of the list it is. */
interface GrantRow {
  readonly grant: TrustGrantWire;
  readonly entry: CollectionEntry;
}

/**
 * The list as a tree: per machine, parent grants with what they cover under
 * them, then the rest; then that machine's servers. The sites after them all.
 */
function treeOf(all: readonly TrustGrantWire[]): GrantRow[] {
  const grants = onMachines(all);
  const machines = [...new Set(grants.map(trustMachine))].sort((a, b) =>
    isThisMachine(a) ? -1 : isThisMachine(b) ? 1 : byName(a, b),
  );
  const out: GrantRow[] = [];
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
    byName(nameOf(a), nameOf(b));
  for (const machine of machines) {
    const here = grants.filter((grant) => trustMachine(grant) === machine);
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
      add(server, `${MCP_SERVER_KIND} · ${group}`, 0);
  }
  for (const site of all
    .filter((grant) => grant.kind === "site")
    .sort((a, b) => byPath(a, b) || byName(a.permission, b.permission)))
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
  return <FolderGlyph />;
}

/** What could not be listed among the folders, in their place. */
function Unlisted({
  what,
  unread: { failure, again },
}: {
  readonly what: string;
  readonly unread: Required<Unread>;
}) {
  return (
    <div className="sf-trust-unlisted">
      <p className="picker-note-failure" role="alert">
        {`${what}を読み込めませんでした: ${failure}`}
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
  const { failure, attempt, clear } = useAttempt();
  /** The folder that could not be listed, and why. */
  const [unlisted, setUnlisted] = useState<
    Required<Unread> & { readonly path: string | undefined }
  >();
  // The folder being listed; the newest asked for is the one listed.
  const [asked, setAsked] = useState<{ readonly path: string | undefined }>();
  const dropLast = useRef<() => void>(undefined);

  const browse = (on: MachineId, path?: string) => {
    dropLast.current?.();
    setAsked({ path });
    clear();
    setUnlisted(undefined);
    dropLast.current = whileAsked(
      trust.browse(on, path),
      (next) => {
        setAsked(undefined);
        setListing(next);
        setTyped(next.path);
      },
      {
        draw: (failure) => {
          setAsked(undefined);
          setUnlisted({
            path,
            failure,
            again: () => {
              browse(on, path);
            },
          });
        },
      },
    );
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
    if (listing === undefined) return Promise.resolve();
    return attempt(trust.trustParent(machine, listing.path), onDone);
  };

  return (
    <>
      <Group
        heading={TRUST_BELOW}
        note="MCP サーバーは引き続き個別に確認する。"
      >
        <Row label={MACHINE_LABEL}>
          <Popup
            label={MACHINE_LABEL}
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
                  browse(machine, joinPath(listing?.path ?? "", name));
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
                what="マシンの一覧"
                unread={{ ...reading, failure: reading.failure }}
              />
            )
          ) : unlisted !== undefined ? (
            <Unlisted
              what={`${folderNamed(unlisted.path)} の中`}
              unread={unlisted}
            />
          ) : asked === undefined ? null : (
            <Waiting
              key={asked.path}
              line
              label={`${folderNamed(asked.path)} の中を読み込み中…`}
            />
          )}
        </WideRow>
      </Group>
      <AnswerRow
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
            <AskButton
              data-kind="primary"
              disabled={listing === undefined}
              ask={add}
            >
              {listing === undefined
                ? "その下をすべて信頼"
                : `${belowWords(listing.path)}信頼`}
            </AskButton>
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
const untrustedEntry = ({
  workspace,
  folder,
}: UntrustedFolder): CollectionEntry =>
  folderEntry(`untrusted\0${workspace}\0${folder}`, folder, UNTRUSTED_FOLDERS);

/** A folder that goes without something, in the list under `kind`. */
const folderEntry = (
  key: string,
  folder: string,
  kind: string,
): CollectionEntry => ({
  key,
  title: baseName(folder),
  path: folder,
  glyph: <SeverityMark level="warning" />,
  kind,
  group: kind,
});

/** One such folder: what it goes without, why, and trusting it. */
function UntrustedDetail({
  one,
  trust,
}: {
  readonly one: UntrustedFolder;
  readonly trust: TrustSettingsApi;
}) {
  const { failure, attempt } = useAttempt();
  const waits = one.trust;
  return (
    <>
      <Group
        heading={UNTRUSTED_FOLDERS}
        {...("unit" in waits ? { note: FOLDER_TRUST_COVERS.note } : {})}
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
            <Row label={MACHINE_LABEL}>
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
          <AskButton
            data-kind="primary"
            ask={() => attempt(trust.trustWaiting(one.workspace, waits.unit))}
          >
            {trustsUnit(waits.unit)}
          </AskButton>
        </div>
      ) : null}
      <FailureNote reason={failure} />
    </>
  );
}

/** The entry of a folder whose repository's own programs git does not use. */
const gitEntry = ({ machine, root }: GitFolderWire): CollectionEntry =>
  folderEntry(`git\0${machine}\0${root}`, root, GIT_FOLDERS);

/** One such folder: what is not used, what comes of it, and the question of trust. */
function GitFolder({
  one,
  trust,
}: {
  readonly one: GitFolderWire;
  readonly trust: TrustSettingsApi;
}) {
  const { failure, attempt } = useAttempt();
  return (
    <>
      <Group heading={GIT_FOLDERS} note={GIT_WITHOUT_PROGRAMS.note}>
        <Row label="フォルダ">
          <span className="sf-fact">{one.root}</span>
        </Row>
        <Row label={MACHINE_LABEL}>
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
        <AskButton
          data-kind="primary"
          ask={() => attempt(trust.askGitFolder(one.machine, one.root))}
        >
          {ASK_TRUST_LABEL}
        </AskButton>
      </div>
      <FailureNote reason={failure} />
    </>
  );
}

export function TrustSection({ trust }: { readonly trust: TrustSettingsApi }) {
  const [grants, setGrants] = useState<readonly TrustGrantWire[]>();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const { failure, attempt, clear } = useAttempt();

  useEffect(() => trust.onGrants(setGrants), [trust]);

  const [untrusted, setUntrusted] = useState<readonly UntrustedFolder[]>([]);
  useEffect(() => trust.onUntrusted(setUntrusted), [trust]);
  const [gits, setGits] = useState<readonly GitFolderWire[]>([]);
  useEffect(() => trust.onGitFolders(setGits), [trust]);

  const all = grants ?? [];
  const shown = treeOf(
    all.filter((grant) => hasTypedWords(query, ...searchable(grant))),
  );
  const waiting = untrusted.filter((one) =>
    hasTypedWords(query, UNTRUSTED_FOLDERS, one.folder),
  );
  const without = gits.filter((one) =>
    hasTypedWords(query, GIT_FOLDERS, one.root),
  );
  const entries = [
    ...waiting.map(untrustedEntry),
    ...without.map(gitEntry),
    ...shown.map((each) => each.entry),
  ];
  const { selected, form, select, selectFirst } = useSelection(
    entries.map((each) => each.key),
  );
  const waits = selected === undefined ? undefined : waiting[selected];
  const git =
    selected === undefined ? undefined : without[selected - waiting.length];
  const grant =
    selected === undefined
      ? undefined
      : shown[selected - waiting.length - without.length]?.grant;

  const revoke = (id: string) => attempt(trust.revoke(id));

  const cover =
    grant?.kind === "unit"
      ? coveringParent(grant.unit, onMachines(all))
      : undefined;

  return (
    <Collection
      label="信頼したフォルダ、リポジトリ、MCP サーバーと、サイトへの答え"
      entries={entries}
      selected={adding ? undefined : selected}
      form={form}
      onSelect={(index) => {
        // A failure was the other entry's.
        clear();
        setAdding(false);
        select(entries[index]?.key, index);
      }}
      addLabel={`${TRUST_BELOW}…`}
      onAdd={() => {
        clear();
        setAdding(true);
      }}
      removeLabel="選択した決定を取り消す"
      removable={waits === undefined && git === undefined}
      whyKept="まだ信頼していないので、取り消すものはありません。"
      onRemove={() => {
        if (grant !== undefined) void revoke(grant.id);
      }}
      filter={{
        what: "信頼の決定",
        query,
        onQuery: (next) => {
          clear();
          setQuery(next);
          selectFirst();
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
        <UntrustedDetail
          key={untrustedEntry(waits).key}
          one={waits}
          trust={trust}
        />
      ) : git !== undefined ? (
        <GitFolder key={gitEntry(git).key} one={git} trust={trust} />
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
                <Row label={SITES}>
                  <span className="sf-fact">{grant.site}</span>
                </Row>
                <Row label={sitePermissionWords([grant.permission])}>
                  <span>{siteAnswer(grant)}</span>
                </Row>
              </>
            ) : (
              /* The machine by its name; its id, as the list is searched by, small under the label. */
              <Row
                label={MACHINE_LABEL}
                help={<code>{trustMachine(grant)}</code>}
              >
                <span className="sf-fact">
                  {machineLabel(trustMachine(grant))}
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
                      {belowWords(unitPath(cover.unit))}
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
                <Row label={FOUND_IN}>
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
            <AskButton key={grant.id} ask={() => revoke(grant.id)}>
              取り消す
            </AskButton>
          </div>
          <FailureNote reason={failure} />
        </>
      )}
    </Collection>
  );
}
