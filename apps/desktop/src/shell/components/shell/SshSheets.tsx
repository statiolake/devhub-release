/**
 * The two questions an SSH Workspace needs: which machine, and which folder.
 *
 * Neither sheet connects to anything. DevHub does not resolve the alias, does
 * not check the machine is reachable and does not list the remote folder: each
 * needs the connection that opening the Workspace is *for*, and the person
 * would wait for it before they have said where they are going. Connecting and
 * failing are said on the Workspace's own row and pane
 * (`docs/window-and-pages.md`, "A Workspace being opened"): a
 * person must be able to move on from one that is asking for a passphrase.
 */

import { sshHostWords } from "../../../model/location";
import type { SshConfigHost } from "../../../model/sshConfig";
import { useState } from "react";
import { usePicker } from "../../picker/PickerContext";
import { Picker, type PickerItem } from "./Picker";
import { searchNames } from "../../../model/fuzzy";
import { useReading, type PageReading } from "../../useReading";
import { isAbsolutePath } from "../../../model/pathNames";

const CONNECT_TYPED = "devhub:ssh-connect-typed";
const OPEN_TYPED = "devhub:ssh-open-typed";

export interface SshDestination {
  readonly host: string;
  readonly path?: string;
}

export interface SshHostRow extends PickerItem {
  readonly alias: string;
}

export function HostGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M2.4 3.4h11.2a1 1 0 0 1 1 1v3.2a1 1 0 0 1-1 1H2.4a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1z" />
      <path d="M2.4 10.4h11.2a1 1 0 0 1 1 1v0.2a1 1 0 0 1-1 1H2.4a1 1 0 0 1-1-1v-0.2a1 1 0 0 1 1-1z" />
      <path d="M4 6h0.01" />
    </svg>
  );
}

/**
 * The hostname and user behind the alias: six aliases in a list are six words
 * that mean nothing without them. They are shown, never sent.
 */
function hostDetail(host: SshConfigHost): string | undefined {
  const behind = [host.user, host.hostName].filter(Boolean).join("@");
  return behind.length > 0 ? behind : undefined;
}

export function sshHostItems(
  hosts: readonly SshConfigHost[],
): readonly SshHostRow[] {
  return hosts.map((host) => ({
    id: `devhub:ssh-host:${host.alias}`,
    alias: host.alias,
    label: sshHostWords(host.alias),
    names: searchNames(["ssh", host.alias, hostDetail(host) ?? ""]),
    detail: hostDetail(host),
    glyph: <HostGlyph />,
  }));
}

/** A machine with no config answers with an empty list, which is no failure. */
export function useSshHosts(): Pick<PageReading, "failure"> & {
  readonly hosts: readonly SshConfigHost[];
  /** Before that, "no machines" is not yet true. */
  readonly read: boolean;
} {
  const { listSshHosts } = usePicker();
  const [hosts, setHosts] = useState<readonly SshConfigHost[]>();
  const { failure } = useReading(listSshHosts, setHosts);
  return {
    hosts: hosts ?? NO_HOSTS,
    read: hosts !== undefined || failure !== undefined,
    failure,
  };
}

/**
 * A typed destination, split the way `scp` writes one: `user@host:/path`. With
 * the path half the folder question has already been answered.
 *
 * The colon that separates them is the *last* one, because `host:2222` is a
 * port and `[::1]` is an address: both put colons in the half before the path.
 */
export function splitDestination(typed: string): SshDestination {
  const trimmed = typed.trim();
  const colon = trimmed.lastIndexOf(":");
  if (colon < 0) return { host: trimmed };
  const after = trimmed.slice(colon + 1);
  if (after.length > 0 && /^[0-9]+$/.test(after)) return { host: trimmed };
  if (!isAbsolutePath(after)) return { host: trimmed };
  return { host: trimmed.slice(0, colon), path: after };
}

/**
 * Where the folder field starts.
 *
 * `~` is not it, however much it looks like the right default: a Workspace's
 * folder is an absolute path, which nothing expands. The remote home is a fact
 * only the machine knows, and DevHub has not connected to it yet, so this is
 * the best guess it can make honestly.
 */
export function defaultRemoteFolder(host: SshConfigHost | undefined): string {
  const user = host?.user;
  return user === undefined || user.length === 0 ? "/" : `/home/${user}/`;
}

export interface SshDestinationSheetProps {
  readonly step?: number;
  readonly onChoose: (destination: SshDestination) => void;
  readonly onCancel: () => void;
}

export function SshDestinationSheet({
  step,
  onChoose,
  onCancel,
}: SshDestinationSheetProps) {
  const { hosts, read, failure } = useSshHosts();
  return (
    <Picker<SshHostRow | PickerItem>
      preview={{ kind: "none" }}
      title="SSH で接続"
      question={undefined}
      placeholder="user@host"
      step={step}
      items={sshHostItems(hosts)}
      // Nothing true can be said yet about what the config names.
      waiting={read ? undefined : "SSH の設定を読み込み中…"}
      problem={failure}
      pinned={[
        {
          id: CONNECT_TYPED,
          label: "この接続先に接続",
          english: "Connect to This Host",
          detail: "user@host または user@host:/path/to/folder",
          needsQuery: true,
        },
      ]}
      emptyNoItems="SSH 設定にマシンがありません。上に user@host を入力してください。"
      emptyNoMatch="SSH 設定に一致するマシンはありません。"
      onChoose={(choice) => {
        if ("alias" in choice.row) {
          onChoose({ host: choice.row.alias });
          return;
        }
        onChoose(splitDestination(choice.query));
      }}
      onCancel={onCancel}
    />
  );
}

export interface SshFolderSheetProps {
  readonly host: string;
  readonly configured?: SshConfigHost;
  readonly step?: number;
  readonly onChoose: (path: string) => void;
  readonly onCancel: () => void;
}

/**
 * Typed, not browsed: listing the remote's directories needs the connection
 * this is on the way to making.
 */
export function SshFolderSheet({
  host,
  configured,
  step,
  onChoose,
  onCancel,
}: SshFolderSheetProps) {
  return (
    <Picker
      preview={{ kind: "none" }}
      title={`${host} で開く`}
      question={`絶対パス（${host} 上のパス）`}
      step={step}
      initialQuery={defaultRemoteFolder(configured)}
      items={[]}
      pinned={[
        {
          id: OPEN_TYPED,
          label: "このフォルダをワークスペースとして開く",
          english: "Open This Folder as a Workspace",
          needsQuery: true,
        },
      ]}
      onChoose={(choice) => {
        onChoose(choice.query.trim());
      }}
      onCancel={onCancel}
    />
  );
}

const NO_HOSTS: readonly SshConfigHost[] = [];
