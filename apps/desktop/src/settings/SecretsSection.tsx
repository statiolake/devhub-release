/**
 * Settings ▸ シークレット: what DevHub remembers for the person — API keys
 * and other values the settings name, logins, the passphrases of SSH keys —
 * and what it reads from 1Password (`docs/secrets.md`, "The Settings page";
 * `main/secrets/secretDesk.ts`).
 *
 * A collection, like Trust: the list in groups, what is not registered yet
 * first; the inspector says where the selected one is used and when it last
 * was, with a masked field that registers it or replaces it. `+` registers a
 * new one, `−` and the inspector's 削除 remove the selected one, asked first
 * with what stops working. A browser's saved passwords come in by the
 * command `import_from_browser`, run from here too; it asks in the main
 * window, and what it saved is listed as it ends. DevHub sends the person
 * here with one selected (`SecretsWire.asked`) when something is missing it.
 *
 * What is typed stays in its field (`SecretField`), outside React's state,
 * until it is handed to main, once; nothing main sends has a value.
 */

import { meantForSsh, sshLoginHost, sshOrigin } from "../model/sshLogin";
import { isImeComposing } from "../model/ime";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  SecretRowWire,
  SecretSaveWire,
  SecretsSettingsApi,
  SecretsWire,
} from "../ipc/secrets";
import {
  IMPORT_FROM_BROWSER,
  DEFAULT_NAMESPACE,
  REGISTER_SECRET,
} from "../model/secretRef";
import { Answers } from "../shell/components/shell/Answers";
import { Dialog } from "../shell/components/shell/Dialog";
import type { Readout } from "../ipc/failure";
import { failureLine } from "../model/failure";
import { failureWords } from "../shell/failure";
import { runCommandLine } from "../shell/window/runCommandLine";
import { Collection, type CollectionEntry, useSelection } from "./Collection";
import { FailureNote, Group, Popup, Row, useLeave, useTyped } from "./controls";
import { UnreadSurface } from "../shell/components/shell/SurfaceState";
import { recordedTime } from "../model/clockTime";

/** Why the page has no "show": said where a value would be looked for. */
function keptWords(store: string, issued: boolean): string {
  return `保存した値は、ここにも表示しない（画面の共有や、画面を読むエージェントから漏らさないため）。${issued ? "分からなくなったら、発行元で作り直して入れ替える。" : ""}保存先は ${store}。`;
}

const KIND_NAMES: Readonly<Record<SecretRowWire["kind"], string>> = {
  key: "API キーなど",
  login: "ログイン",
  passphrase: "SSH の鍵のパスフレーズ",
  onepassword: "1Password",
};

/** What is kept of each kind, which is typed and never shown. */
const VALUE_NAMES: typeof KIND_NAMES = {
  key: "値",
  login: "パスワード",
  passphrase: "パスフレーズ",
  onepassword: "値",
};

/** What a reference is to the person: the text a setting names the secret by. */
const REF_LABEL = "設定ファイルに書く名前";

/** The groups, in the order they are listed: what is missing comes first. */
export const SECRET_LISTS = ["未登録", ...Object.values(KIND_NAMES)];

function groupOf(row: SecretRowWire): string {
  return row.stored ? KIND_NAMES[row.kind] : SECRET_LISTS[0]!;
}

function searchable(row: SecretRowWire): string {
  return [
    row.title,
    row.note ?? "",
    row.ref,
    ...row.uses,
    ...(row.login === undefined
      ? []
      : [row.login.user, ...row.login.origins, ...row.login.hints]),
    ...(row.keyFiles ?? []).map((one) => one.file),
  ]
    .join("\n")
    .toLowerCase();
}

/** When it was last used; none where there is nothing to say. */
function whenWords(row: SecretRowWire): string | undefined {
  if (row.lastUsed !== undefined) return recordedTime(row.lastUsed);
  return row.stored && row.kind !== "onepassword" ? "記録がない" : undefined;
}

/** Where a login is for: the sites, and the ssh hosts by their names. */
function placesOf(login: NonNullable<SecretRowWire["login"]>) {
  return {
    sites: login.origins.filter((one) => sshLoginHost(one) === undefined),
    hosts: login.origins.flatMap((one) => sshLoginHost(one) ?? []),
  };
}

/** How one of each kind is used, where no setting says it. */
const HOW_USED = {
  site: "許可したエージェントがログイン画面への入力を頼み、あなたが承認したときに、DevHub が入力する。エージェントはパスワードを読めない。",
  ssh: "DevHub がこのホストに SSH で接続するときに使う。エージェントの ssh が使うときは、そのたびに承認を求める。",
  passphrase:
    "DevHub の中で鍵を開くのに使う。エージェントにも ssh にも渡さない。",
} as const;

/** What the inspector says under the facts, where there is more to say. */
function rowNote(row: SecretRowWire): string | undefined {
  const said = row.fixed ?? row.unused;
  if (said !== undefined) return said;
  if (row.kind === "passphrase") return HOW_USED.passphrase;
  if (row.login === undefined) return undefined;
  const { sites, hosts } = placesOf(row.login);
  return `${sites.length === 0 ? "" : HOW_USED.site}${hosts.length === 0 ? "" : HOW_USED.ssh}`;
}

/** What is removed: never the key file, nor the account, only what is kept here. */
function removalTitle(row: SecretRowWire): string {
  const what =
    row.login !== undefined
      ? `${row.title} の ${row.login.user} のログイン`
      : row.kind === "passphrase"
        ? `${row.title} のパスフレーズ`
        : `「${row.title}」`;
  return `${what}を削除しますか？`;
}

/** Why the list's `−` does nothing for `row`. */
function whyKept(row: SecretRowWire): string | undefined {
  return row.stored
    ? (row.fixed ?? row.unused)
    : "まだ登録されていないので、削除するものはない。";
}

/** What goes when `row` is removed. */
function removalWords(row: SecretRowWire): string {
  return row.without.length === 0
    ? "どこからも使われていないので、止まるものはありません。"
    : `削除すると、${row.without.join("。")}。`;
}

function KindGlyph({ kind }: { readonly kind: SecretRowWire["kind"] }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {kind === "key" ? (
        <>
          <circle cx="6.6" cy="10" r="3.2" />
          <path d="M9.8 10h7.2M14.2 10v2.8M17 10v2" />
        </>
      ) : kind === "login" ? (
        <>
          <circle cx="10" cy="7" r="3" />
          <path d="M4 16.6c.6-3 3-4.6 6-4.6s5.4 1.6 6 4.6" />
        </>
      ) : kind === "passphrase" ? (
        <>
          <rect x="4.4" y="9" width="11.2" height="7.6" rx="1.6" />
          <path d="M7 9V6.6a3 3 0 0 1 6 0V9" />
        </>
      ) : (
        <>
          <circle cx="10" cy="10" r="7" />
          <path d="M8.6 7.6 10.4 6.4v7.2" />
        </>
      )}
    </svg>
  );
}

// ------------------------------------------------------------------- typing

/** What is in a `SecretField`, for whoever hands it to main. */
interface Typed {
  read(): string;
  clear(): void;
}

/**
 * The masked field a value is typed or pasted into. A value of several lines
 * (an SSH private key) cannot be in a field of one: pasted, it is held as it
 * is, and the field says so.
 */
function SecretField({
  label,
  typed,
  focus,
  busy,
  onEnter,
}: {
  readonly label: string;
  /** Set to what reads and clears the field, while it is on screen. */
  readonly typed: RefObject<Typed | undefined>;
  readonly focus: boolean;
  readonly busy: boolean;
  readonly onEnter: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const lines = useRef<string>(undefined);
  const [severalLines, setSeveralLines] = useState(false);
  // That it holds something is told, never what.
  const [holds, setHolds] = useState(false);
  useTyped(holds, () => false);

  const clear = useCallback(() => {
    lines.current = undefined;
    setSeveralLines(false);
    setHolds(false);
    if (input.current !== null) input.current.value = "";
  }, []);

  useEffect(() => {
    typed.current = {
      read: () => lines.current ?? input.current?.value ?? "",
      clear,
    };
    return () => {
      typed.current = undefined;
      lines.current = undefined;
    };
  }, [typed, clear]);

  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);

  return (
    <div className="sf-stack">
      <div className="sf-line">
        <input
          ref={input}
          type="password"
          className="mac-field sf-grow"
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          readOnly={severalLines}
          placeholder={severalLines ? "複数行の値を貼り付け済み" : undefined}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text/plain");
            if (!/[\r\n]/u.test(text.trim())) return;
            event.preventDefault();
            if (input.current !== null) input.current.value = "";
            lines.current = text;
            setSeveralLines(true);
            setHolds(true);
          }}
          onChange={(event) => {
            setHolds(event.target.value !== "");
          }}
          onKeyDown={(event) => {
            if (isImeComposing(event.nativeEvent)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              onEnter();
            } else if (event.key === "Escape") {
              event.preventDefault();
              clear();
            }
          }}
        />
        {severalLines ? (
          <button type="button" className="mac-button" onClick={clear}>
            消す
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A plain field of a form that is handed over whole. */
function FormField({
  label,
  value,
  placeholder,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly onChange: (next: string) => void;
}) {
  return (
    <div className="sf-stack">
      <div className="sf-line">
        <input
          type="text"
          className="mac-field sf-grow"
          aria-label={label}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      </div>
    </div>
  );
}

/**
 * Hand what is in the field to main, once: cleared when main has it, left to
 * be corrected when it was refused, with why.
 */
function useHandOver(onSave: (request: SecretSaveWire) => Promise<void>) {
  const typed = useRef<Typed>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const handOver = (request: (value: string) => SecretSaveWire) => {
    const field = typed.current;
    if (busy || field === undefined) return;
    const value = field.read();
    if (value.trim() === "") {
      setFailure("値を入力してください。");
      return;
    }
    setBusy(true);
    setFailure(undefined);
    onSave(request(value))
      .then(
        () => {
          field.clear();
        },
        (error: unknown) => {
          setFailure(failureWords(error));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  return { typed, busy, failure, handOver };
}

// ---------------------------------------------------------------- one entry

function Facts({ children }: { readonly children: readonly string[] }) {
  return (
    <div className="sf-stack">
      {children.map((one) => (
        <span key={one} className="sf-fact">
          {one}
        </span>
      ))}
    </div>
  );
}

/** What a secret is, and the field that registers or replaces it. */
function SecretInspector({
  row,
  store,
  asked,
  onSave,
  onRemove,
  onDismiss,
  onMakeAt,
}: {
  readonly row: SecretRowWire;
  readonly store: string;
  /** Something sent the person here to register this one. */
  readonly asked: boolean;
  readonly onSave: (request: SecretSaveWire) => Promise<void>;
  readonly onRemove: () => void;
  readonly onDismiss: () => void;
  readonly onMakeAt: () => void;
}) {
  const { typed, busy, failure, handOver } = useHandOver(onSave);
  const save = () => {
    handOver((value) => ({ kind: "row", ref: row.ref, value }));
  };
  const what = VALUE_NAMES[row.kind];
  const field = row.stored ? `新しい${what}` : what;
  const places = row.login === undefined ? undefined : placesOf(row.login);
  const when = whenWords(row);
  const note = rowNote(row);
  return (
    <>
      <Group
        heading={KIND_NAMES[row.kind]}
        {...(note === undefined ? {} : { note })}
      >
        {row.uses.length === 0 ? null : (
          <Row label="使う場所">
            <Facts>{row.uses}</Facts>
          </Row>
        )}
        {row.login === undefined ? null : (
          <>
            {places === undefined || places.sites.length === 0 ? null : (
              <Row label="サイト">
                <Facts>{places.sites}</Facts>
              </Row>
            )}
            {places === undefined || places.hosts.length === 0 ? null : (
              <Row label="ホスト名">
                <Facts>{places.hosts}</Facts>
              </Row>
            )}
            <Row label="ユーザー ID">
              <span className="sf-fact">{row.login.user}</span>
            </Row>
            {row.login.hints.length === 0 ? null : (
              <Row
                label="メモ"
                help="エージェントがどのログインか選ぶ手がかり。"
              >
                <Facts>{row.login.hints}</Facts>
              </Row>
            )}
          </>
        )}
        {(row.keyFiles ?? []).map((one) => (
          <Fragment key={one.file}>
            <Row label="鍵のファイル">
              <span className="sf-fact">{one.file}</span>
            </Row>
            <Row label="鍵の指紋">
              <span className="sf-fact">{one.fingerprint}</span>
            </Row>
          </Fragment>
        ))}
        {row.kind === "key" || row.kind === "onepassword" ? (
          <Row label={REF_LABEL}>
            <span className="sf-fact">{row.ref}</span>
          </Row>
        ) : null}
        {when === undefined ? null : (
          <Row label="最後に使った日時">
            <span>{when}</span>
          </Row>
        )}
      </Group>
      {row.fixed === undefined ? (
        <Group
          heading={`${what}の${row.stored ? "入れ替え" : "登録"}`}
          note={keptWords(store, row.kind === "key")}
        >
          {asked ? (
            <Row help="DevHub がこの値を必要としている。待っている操作があれば、登録すると続く。">
              {null}
            </Row>
          ) : null}
          {row.makeAt === undefined ? null : (
            <Row label="API キーの作成">
              <button type="button" className="mac-button" onClick={onMakeAt}>
                {row.makeAt.label}
              </button>
            </Row>
          )}
          <Row label={field}>
            <SecretField
              label={field}
              typed={typed}
              focus={asked}
              busy={busy}
              onEnter={save}
            />
          </Row>
        </Group>
      ) : null}
      <FailureNote reason={failure} />
      <Answers
        by={{
          // It asks before anything goes: the question's answer is the one
          // that destroys.
          alternative: row.removable ? (
            <button
              type="button"
              className="mac-button"
              disabled={busy}
              onClick={onRemove}
            >
              削除…
            </button>
          ) : undefined,
          cancel: asked ? (
            <button
              type="button"
              className="mac-button"
              disabled={busy}
              onClick={onDismiss}
            >
              今は登録しない
            </button>
          ) : undefined,
          default:
            row.fixed === undefined ? (
              <button
                type="button"
                className="mac-button"
                // Something is missing until it is registered; a value that
                // is there is replaced only when the person wants to.
                data-kind={row.stored ? undefined : "primary"}
                disabled={busy}
                onClick={save}
              >
                {row.stored ? "入れ替え" : "登録"}
              </button>
            ) : undefined,
        }}
      />
    </>
  );
}

// -------------------------------------------------------------------- a new one

const NEW_KINDS = [
  ["key", "API キーなど、設定ファイルで使う値"],
  ["site", "ウェブサイトのログイン"],
  ["ssh", "SSH のログイン"],
  ["passphrase", "SSH の鍵のパスフレーズ"],
] as const;

type NewKind = (typeof NEW_KINDS)[number][0];

const NEW_NOTES: Readonly<Record<NewKind, string>> = {
  key: "登録しただけでは使われない。設定ファイルの、値を使うところ（プロファイルの `secret_env` など）にこの名前を書く。",
  site: HOW_USED.site,
  ssh: HOW_USED.ssh,
  passphrase: `この鍵を開けることを確かめてから保存する。${HOW_USED.passphrase}`,
};

/** What the name of a new key begins with. */
const NEW_REF = `devhub://${DEFAULT_NAMESPACE}/`;

/** The form for one that is not listed yet. */
function NewSecret({
  store,
  onSave,
  onDone,
}: {
  readonly store: string;
  readonly onSave: (request: SecretSaveWire) => Promise<void>;
  readonly onDone: () => void;
}) {
  const [kind, setKind] = useState<NewKind>("key");
  const [ref, setRef] = useState(NEW_REF);
  const [site, setSite] = useState("");
  const [user, setUser] = useState("");
  const [hint, setHint] = useState("");
  const [file, setFile] = useState("");
  // Only 登録 saves them, all at once.
  useTyped(
    ref !== NEW_REF || [site, user, hint, file].some((text) => text !== ""),
    () => false,
  );
  const { typed, busy, failure, handOver } = useHandOver(onSave);
  const save = () => {
    handOver((value) => {
      switch (kind) {
        case "key":
          return { kind, ref, value };
        case "passphrase":
          return { kind, file, value };
        case "site":
        case "ssh":
          return {
            kind: "login",
            site:
              kind === "ssh" && !meantForSsh(site.trim())
                ? sshOrigin(site.trim())
                : site,
            user,
            hints: hint.trim() === "" ? [] : [hint.trim()],
            value,
          };
      }
    });
  };
  const field = VALUE_NAMES[kind === "site" || kind === "ssh" ? "login" : kind];
  return (
    <>
      <Group
        heading="新しいシークレット"
        note={`${NEW_NOTES[kind]}${keptWords(store, kind === "key")}`}
      >
        <Row label="種類">
          <Popup
            label="種類"
            value={kind}
            options={NEW_KINDS}
            onChange={(next) => {
              // What was typed was for the other kind.
              typed.current?.clear();
              setKind(next);
            }}
          />
        </Row>
        {kind === "key" ? (
          <Row label={REF_LABEL}>
            <FormField
              label={REF_LABEL}
              value={ref}
              placeholder="devhub://local/openai-api-key"
              onChange={setRef}
            />
          </Row>
        ) : kind === "passphrase" ? (
          <Row label="鍵のファイル">
            <FormField
              label="鍵のファイル"
              value={file}
              placeholder="~/.ssh/id_ed25519"
              onChange={setFile}
            />
          </Row>
        ) : (
          <>
            <Row label={kind === "ssh" ? "ホスト名" : "サイト"}>
              <FormField
                label={kind === "ssh" ? "ホスト名" : "サイト"}
                value={site}
                placeholder={
                  kind === "ssh"
                    ? "build.example.com"
                    : "https://console.example.com"
                }
                onChange={setSite}
              />
            </Row>
            <Row label="ユーザー ID">
              <FormField label="ユーザー ID" value={user} onChange={setUser} />
            </Row>
            {kind === "ssh" ? null : (
              <Row
                label="メモ"
                help="同じサイトに複数あるとき、エージェントが選ぶ手がかり。"
              >
                <FormField
                  label="メモ"
                  value={hint}
                  placeholder="管理者のテスト用"
                  onChange={setHint}
                />
              </Row>
            )}
          </>
        )}
        <Row label={field}>
          <SecretField
            label={field}
            typed={typed}
            focus={false}
            busy={busy}
            onEnter={save}
          />
        </Row>
      </Group>
      <FailureNote reason={failure} />
      <Answers
        by={{
          cancel: (
            <button
              type="button"
              className="mac-button"
              disabled={busy}
              onClick={onDone}
            >
              キャンセル
            </button>
          ),
          default: (
            <button
              type="button"
              className="mac-button"
              data-kind="primary"
              disabled={busy}
              onClick={save}
            >
              登録
            </button>
          ),
        }}
      />
    </>
  );
}

// -------------------------------------------------------------------- page

export function SecretsSection({
  secrets,
}: {
  readonly secrets: SecretsSettingsApi;
}) {
  const [list, setList] = useState<SecretsWire>();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<SecretRowWire>();
  const [failure, setFailure] = useState<string>();
  /** Why the newest reading of the list did not come. */
  const [unread, setUnread] = useState<string>();
  const seen = useRef<number>(undefined);
  const leave = useLeave();

  const needle = query.trim().toLowerCase();
  const all = list?.rows ?? [];
  const shown = SECRET_LISTS.flatMap((group) =>
    all.filter(
      (row) =>
        groupOf(row) === group &&
        (needle === "" || searchable(row).includes(needle)),
    ),
  );
  const { selected, form, select } = useSelection(shown.map((one) => one.ref));
  const row = selected === undefined ? undefined : shown[selected];

  // What main sends is the whole page; what it sent the person here for is
  // gone to once, and they are free to look elsewhere after.
  const hear = useCallback(
    (read: Readout<SecretsWire>) => {
      if ("unread" in read) {
        setUnread(failureLine(read.unread));
        return;
      }
      const next = read.value;
      setUnread(undefined);
      setList(next);
      if (next.asked === undefined || next.asked.serial === seen.current)
        return;
      seen.current = next.asked.serial;
      const { ref } = next.asked;
      leave(() => {
        setQuery("");
        setAdding(ref === undefined);
        if (ref !== undefined) select(ref, 0);
      });
    },
    [select, leave],
  );

  useEffect(() => secrets.onSecrets(hear), [secrets, hear]);
  const readAgain = () => {
    setUnread(undefined);
    secrets.readAgain().catch((error: unknown) => {
      setUnread(failureWords(error));
    });
  };

  const entries = shown.map(
    (one): CollectionEntry => ({
      key: one.ref,
      title: one.title,
      ...(one.note === undefined ? {} : { note: one.note }),
      glyph: <KindGlyph kind={one.kind} />,
      group: groupOf(one),
    }),
  );

  const save = async (request: SecretSaveWire) => {
    const ref = await secrets.save(request);
    if (request.kind !== "row") {
      setAdding(false);
      select(ref, 0);
    }
  };
  const dismiss = () => {
    if (list?.asked === undefined) return;
    secrets.dismiss().catch((error: unknown) => {
      setFailure(failureWords(error));
    });
  };

  let emptyBody: ReactNode;
  if (adding && list !== undefined)
    emptyBody = (
      <NewSecret
        store={list.store}
        onSave={save}
        onDone={() => {
          setAdding(false);
          dismiss();
        }}
      />
    );
  else if (list === undefined)
    emptyBody = (
      <UnreadSurface
        what="シークレットの一覧"
        reading={{ failure: unread, again: readAgain }}
      />
    );

  return (
    <>
      <Collection
        label="シークレット"
        entries={entries}
        selected={adding ? undefined : selected}
        form={form}
        onSelect={(index) => {
          setFailure(undefined);
          setAdding(false);
          select(shown[index]?.ref, index);
        }}
        addLabel={REGISTER_SECRET}
        onAdd={() => {
          setFailure(undefined);
          setAdding(true);
        }}
        removeLabel="選択したシークレットを削除…"
        removable={row?.removable === true}
        whyKept={row === undefined ? undefined : whyKept(row)}
        onRemove={() => {
          setRemoving(row);
        }}
        another={
          <button
            type="button"
            className="mac-button"
            onClick={() => {
              runCommandLine("import_from_browser");
            }}
          >
            {IMPORT_FROM_BROWSER}
          </button>
        }
        filter={{
          what: "シークレット",
          query,
          onQuery: (next) => {
            setQuery(next);
            // What was selected may not be among them.
            select(undefined, 0);
          },
        }}
        empty={
          list?.problem !== undefined
            ? {
                title: "読めなかった記録があります",
                message: list.problem,
              }
            : {
                title: "まだ何も登録していません",
                message: failure ?? unread ?? "",
              }
        }
        emptyBody={emptyBody}
      >
        {row === undefined || list === undefined ? null : (
          <>
            <FailureNote reason={unread ?? list.problem} />
            <SecretInspector
              // Asked for again, it starts again.
              key={list.asked?.ref === row.ref ? list.asked.serial : undefined}
              row={row}
              store={list.store}
              asked={list.asked?.ref === row.ref}
              onSave={save}
              onRemove={() => {
                setRemoving(row);
              }}
              onDismiss={dismiss}
              onMakeAt={() => {
                secrets.openMakeAt(row.ref).catch((error: unknown) => {
                  setFailure(failureWords(error));
                });
              }}
            />
            <FailureNote reason={failure} />
          </>
        )}
      </Collection>
      {removing === undefined ? null : (
        <Dialog
          title={removalTitle(removing)}
          question={removalWords(removing)}
          note={
            removing.kind === "key" && removing.uses.length > 0
              ? "値は元に戻せません。設定の記述は残るので、登録し直せばまた使えます。"
              : "値は元に戻せません。"
          }
          answers={{ destructive: { id: "remove", label: "削除" } }}
          onChoose={async () => {
            await secrets.remove(removing.ref);
            setRemoving(undefined);
          }}
          onCancel={() => {
            setRemoving(undefined);
          }}
        />
      )}
    </>
  );
}
