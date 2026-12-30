import {
  PASSPHRASE_KEPT,
  PASSWORD_IS_A_LOGIN,
  NOTHING_WITHOUT_GRANT,
  SIGNED_BY_DEVHUB,
  AGENT_CHOSEN,
} from "../sshWords.js";
import { SECRET_REFERENCE } from "./secrets.js";
import { ONE_PASSWORD_AGENT, SECRETS_PAGE } from "../secretRef.js";
import { EACH_SSH, SSH_GRANTS, grantCommand, grantLabel } from "../grants.js";
import { sshKeyProblem } from "../sshKeys.js";
import { agentAccess } from "./agentAccess.js";
import {
  setting,
  type ConfigTable,
  type Entries,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";

const TEXT = { type: "string" } as const;

const SSH_KEYS = {
  kind: "list",
  header: "[[ssh.keys]]",
  docs: "docs/secrets.md",
  note: `SSH の鍵。値はどこにも書かない: key は秘密鍵の中身を保存した参照、passphrase はパスフレーズの参照。key の鍵と、passphrase のある file の鍵は、DevHub 自身の SSH エージェントがメモリの中で開いて署名する。${PASSPHRASE_KEPT}。SSH の${PASSWORD_IS_A_LOGIN}。DevHub 自身の SSH ワークスペースの接続は、ここの鍵と合うパスワードを承認なしで使う。エージェントの ssh が使うには「${grantLabel("ssh")}」の許可（[ssh] agent_access）が要り、${EACH_SSH}。${NOTHING_WITHOUT_GRANT}（鍵のコメントでそう伝える）。\n\n\`\`\`toml\n[[ssh.keys]]\nkey = "devhub://ssh/deploy"\npassphrase = "devhub://ssh/deploy-pass"\nhosts = ["build.example.com"]\n\n[[ssh.keys]]\nfile = "~/.ssh/id_ed25519"\npassphrase = "op://Private/Laptop SSH/passphrase"\n\`\`\``,
  entry: {
    kind: "table",
    rule: (entry: {
      readonly key?: string;
      readonly file?: string;
      readonly passphrase?: string;
      readonly hosts?: readonly string[];
    }): ValueRefusal | undefined => {
      const found = sshKeyProblem(entry);
      return found === undefined
        ? undefined
        : { code: "invalid_ssh", ...found };
    },
    keys: {
      key: setting(TEXT, {
        typeNote: "（シークレットの参照。file とどちらか一方）",
        means: `秘密鍵の中身（OpenSSH の形か PEM。ssh-keygen が書いたファイルそのまま）を保存した参照。署名のたびに参照から読み、暗号化されていれば passphrase で復号して、DevHub のエージェントがメモリの中でだけ使う（公開鍵だけを DevHub を終えるまで覚える）。${SECRETS_PAGE}で、鍵のファイルの中身を貼り付けて登録する。`,
        example: "devhub://ssh/deploy",
        secret: () => ({ kind: "ssh-key" }),
      }),
      file: setting(TEXT, {
        typeNote: "（パス。絶対か ~/。key とどちらか一方）",
        means: `このマシンの鍵のファイル（既定の名前か ~/.ssh/config の IdentityFile で ssh が使うもの）。ファイルはそのまま。passphrase があれば、DevHub のエージェントが署名のたびにファイルを読み、passphrase で復号してメモリの中で署名する。${SIGNED_BY_DEVHUB}。${PASSPHRASE_KEPT}（askpass はパスフレーズの問いに答えない）。passphrase がなければ、ssh が自分でファイルを読む。`,
        example: "~/.ssh/id_ed25519",
        machine: true,
      }),
      passphrase: setting(TEXT, {
        typeNote: SECRET_REFERENCE,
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

export type SshKeyEntry = ValuesOf<typeof SSH_KEYS.entry>;

export const SSH = {
  kind: "table",
  name: "ssh",
  docs: "docs/secrets.md",
  note: `ssh が何で認証するか。入り方ごとに 1 か所。${PASSWORD_IS_A_LOGIN}で、なければ、接続のときに DevHub が尋ね、その場で覚えさせられる。DevHub が持つ鍵は [[ssh.keys]]、それ以外の鍵はマスター自身の ssh-agent のもの。${AGENT_CHOSEN}。DevHub の設定にエージェントのソケットを書くキーはない。Tailscale SSH のホストには設定はいらない（認証はホストの側で、check のときのサインインは DevHub が知らせる）。ssh はホストが受け付ける方法を ~/.ssh/config のとおりに順に試す。`,
  keys: {
    agent_access: agentAccess(SSH_GRANTS, {
      default: [],
      of: "エージェントの ssh の許可の既定",
      commands: `コマンド ${grantCommand("ssh")}`,
      besides: `${NOTHING_WITHOUT_GRANT}（断りの言葉でそう伝える）。`,
      example: ["ssh"],
    }),
    keys: SSH_KEYS,
    agent: {
      kind: "moved",
      moved: `接続先ごとのエージェントのソケットは \`ssh\` の設定に書きます。\`~/.ssh/config\` のそのホスト（すべてなら \`Host *\`）に \`IdentityAgent <ソケットのパス>\` を書いてください（パスに空白があれば引用符で囲みます。例: \`IdentityAgent "${ONE_PASSWORD_AGENT}"\`）。\`SSH\` ワークスペースの接続はそれを読んで使います（\`docs/secrets.md\` の「\`SSH\`」）。`,
    },
  },
} as const satisfies ConfigTable;
