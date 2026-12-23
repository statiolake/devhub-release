import { SSH_GRANTS } from "../grants.js";
import { sshKeyProblem } from "../sshKeys.js";
import { agentAccess } from "./agentAccess.js";
import {
  setting,
  type ConfigTable,
  type Entries,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";

const TEXT = { type: "string" } as const;

/** `[[ssh.keys]]`: the keys DevHub's own agent holds (`model/sshKeys.ts`). */
const SSH_KEYS = {
  header: "[[ssh.keys]]",
  docs: "docs/secrets.md",
  note: 'SSH の鍵。値はどこにも書かない: key は秘密鍵の中身を保存した参照、passphrase はパスフレーズの参照。key の鍵は DevHub 自身の SSH エージェントが署名のたびに参照から読んでメモリの中で署名し（ディスクに書かず、渡さない）、passphrase のある file の鍵も DevHub のエージェントがファイルを読んで復号し、署名する（パスフレーズは ssh にも誰にも渡さない）。SSH のパスワードは [credentials] sources のログイン情報で、オリジンは ssh://<ホスト>。DevHub 自身の SSH ワークスペースの接続は、ここの鍵と合うパスワードを承認なしで使う。エージェントの ssh が使うには「SSH を使う」の許可（[ssh] agent_access）と、そのたびのマスターの承認が要る（許可のないエージェントの ssh には署名せず、鍵のコメントでそう伝える）。\n\n```toml\n[[ssh.keys]]\nkey = "devhub://ssh/deploy"\npassphrase = "devhub://ssh/deploy-pass"\nhosts = ["build.example.com"]\n\n[[ssh.keys]]\nfile = "~/.ssh/id_ed25519"\npassphrase = "op://Private/Laptop SSH/passphrase"\n```',
  entry: {
    rule: (entry: {
      readonly key?: string;
      readonly file?: string;
      readonly passphrase?: string;
      readonly hosts?: readonly string[];
    }): ValueRefusal | undefined => {
      const found = sshKeyProblem(entry);
      return found === undefined
        ? undefined
        : {
            code: "invalid_ssh",
            at: found.at,
            hint: found.problem,
          };
    },
    keys: {
      key: setting(TEXT, {
        typeNote: "（シークレットの参照。file とどちらか一方）",
        means: `秘密鍵の中身（OpenSSH の形か PEM。ssh-keygen が書いたファイルそのまま）を保存した参照。署名のたびに参照から読み、暗号化されていれば passphrase で復号して、DevHub のエージェントがメモリの中でだけ使う（公開鍵だけを DevHub を終えるまで覚える）。設定ウインドウの「${SETTINGS_SECTION_NAMES.Secrets}」で、鍵のファイルの中身を貼り付けて登録する。`,
        example: "devhub://ssh/deploy",
        secret: () => ({ kind: "ssh-key" }),
      }),
      file: setting(TEXT, {
        typeNote: "（パス。絶対か ~/。key とどちらか一方）",
        means:
          "このマシンの鍵のファイル（既定の名前か ~/.ssh/config の IdentityFile で ssh が使うもの）。ファイルはそのまま。passphrase があれば、DevHub のエージェントが署名のたびにファイルを読み、passphrase で復号してメモリの中で署名する。ssh はパスフレーズを聞かず、DevHub もパスフレーズを誰にも渡さない（askpass はパスフレーズの問いに答えない）。passphrase がなければ、ssh が自分でファイルを読む。",
        example: "~/.ssh/id_ed25519",
        machine: true,
      }),
      passphrase: setting(TEXT, {
        typeNote: "（シークレットの参照）",
        means:
          "鍵のパスフレーズを保存した参照。暗号化されていない鍵にはいらない。",
        example: "devhub://ssh/deploy-pass",
        secret: ({ said }) => ({
          kind: "ssh-passphrase",
          key: said("file") ?? said("key") ?? "",
        }),
      }),
      hosts: setting(
        { type: "list", of: TEXT },
        {
          typeNote: "（ホスト名。key の鍵だけ）",
          means:
            "この鍵で署名するホスト。ほかのホストへの接続には使わない。接続先は ssh が知らせるホスト鍵（session-bind@openssh.com）で確かめ、その鍵が known_hosts でこの名前のものかを見る。ないとどのホストにも使う。",
          example: ["build.example.com"],
        },
      ),
    },
  },
} as const satisfies Entries;

/** One `[[ssh.keys]]` entry. */
export type SshKeyEntry = ValuesOf<typeof SSH_KEYS.entry>;

/**
 * `[ssh]`: what DevHub holds for ssh, beside what it needs no setting for
 * (a password is a login of origin `ssh://<host>`; a host reached through
 * Tailscale SSH authenticates on the server's side; the agent a host's
 * keys come from is ssh_config's `IdentityAgent`).
 */
export const SSH = {
  name: "ssh",
  docs: "docs/secrets.md",
  note: "ssh が何で認証するか。入り方ごとに 1 か所: パスワードは [credentials] sources のログイン情報（オリジン ssh://<ホスト>。なければ、接続のときに DevHub が尋ね、その場で覚えさせられる）、DevHub が持つ鍵は [[ssh.keys]]、それ以外の鍵はマスター自身の ssh-agent で、どれを使うかは ssh の設定（~/.ssh/config のそのホストの IdentityAgent。なければ DevHub を起動したときの SSH_AUTH_SOCK）が決める。DevHub の設定にエージェントのソケットを書くキーはない。Tailscale SSH のホストには設定はいらない（認証はホストの側で、check のときのサインインは DevHub が知らせる）。ssh はホストが受け付ける方法を ~/.ssh/config のとおりに順に試す。",
  keys: {
    /**
     * The grant every Agent's ssh starts with, as `[browser] agent_access` is
     * for the browser's: none by default (`docs/decisions/secrets.md`,
     * record 14).
     */
    agent_access: agentAccess(SSH_GRANTS, {
      default: [],
      means:
        'エージェントの ssh の許可の既定（[browser] agent_access と同じ仕組み）。エージェントごとに、マスターがそのエージェントのステータスバーの許可の項目（またはコマンド agent_access_ssh）でチェックを付け外しした許可はそのエージェントだけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いているエージェントにもすぐ届く）: "ssh"（SSH を使う: エージェントの ssh が、DevHub の鍵やマスターの ssh-agent の鍵での署名、パスワード、パスフレーズ、新しいホスト鍵の確認を DevHub に頼める。使うたびにマスターが承認するか入力する）。なければ、エージェントの ssh には何も渡さず、そう伝える。決めるのはマスター: エージェントは頼まれずにこのキーを書かない。',
      example: ["ssh"],
    }),
    keys: SSH_KEYS,
    agent: {
      moved:
        '接続先ごとのエージェントのソケットは `ssh` の設定に書きます。`~/.ssh/config` のそのホスト（すべてなら `Host *`）に `IdentityAgent <ソケットのパス>` を書いてください（パスに空白があれば引用符で囲みます。例: `IdentityAgent "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"`）。`SSH` ワークスペースの接続はそれを読んで使います（`docs/secrets.md` の「`SSH`」）。',
    },
  },
} as const satisfies ConfigTable;
