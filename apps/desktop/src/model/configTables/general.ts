import { setting, type ConfigTable, type TableValues } from "./declare.js";

const NO_VS_CODE = "DevHub に VS Code はもうありません。";

/** `[general]`. */
export const GENERAL = {
  name: "general",
  docs: "README.md#configuration",
  keys: {
    import_login_environment: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "DevHub が起動するすべてのプログラム（ターミナル、エージェント、gh や git、言語サーバー）を、GUI アプリが受け取る素の環境ではなく、ログインシェルの環境（PATH など）で始める。",
        example: false,
        row: {
          label: "ログインシェル",
          help: "DevHub が起動するすべてのプログラム（ターミナル、エージェント、gh や git、言語サーバー）の環境。次回の起動時に反映。",
        },
      },
    ),
    /**
     * An OS notification when an Agent of the person's finishes, needs
     * them, or leaves something running in the background after its turn, when
     * an escalation reaches them, and when their own act asks them something or
     * fails while they are in another app
     * (`main/shell/systemNotifications.ts`).
     */
    notify_on_idle: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "見ていない自分のエージェントが番を終えたか助けを求めたとき、番を終えたあともバックグラウンドの作業が 10 分片づかないとき、エスカレーションが届くたび、また自分がしたことについて DevHub が尋ねるか、それが失敗したときにほかのアプリにいたら、デスクトップ通知を出す。Orchestrator 自身のエージェント（本体、その fork、管理下のエージェント）は番ごとには通知しない。",
        example: false,
        row: {
          label: "デスクトップ通知",
          help: "見ていないエージェントが終わったか助けを求めたとき、エスカレーションが届いたとき、ほかのアプリにいるあいだに DevHub が質問するか、したことが失敗したとき。",
        },
      },
    ),
    notify_sound: setting(
      { type: "boolean" },
      {
        default: true,
        means: "その通知で音を鳴らす。",
        example: false,
        row: { label: "サウンドを鳴らす" },
      },
    ),
    /**
     * How long one of DevHub's own notices stays on screen before it hides
     * itself into the notification history (`shell/toasts/autoHide.ts`).
     */
    notice_seconds: setting(
      { type: "number", minimum: 0 },
      {
        default: 8,
        means:
          "DevHub 自身の通知はこの時間がたつと通知の一覧にしまわれる。0: 残し続ける。",
        typeNote: "（秒）",
        example: 15,
        row: {
          label: "お知らせの表示時間",
          help: "0 なら閉じるまで表示する。",
          unit: "秒",
          most: 3_600,
        },
      },
    ),
    /**
     * How long a command in a Workspace terminal may print nothing before
     * the Sidebar counts it as finished (`main/terminal/paneActivity.ts`).
     */
    terminal_idle_seconds: setting(
      { type: "number", minimum: 0 },
      {
        default: 5,
        means:
          "ワークスペースの行は、そのターミナルのペーンのコマンドが出力している間は作業中、終わるかこの時間静かになると未読を示す。0: 終わったときだけ。",
        typeNote: "（秒）",
        example: 10,
        row: {
          label: "静止とみなす時間",
          help: "0 なら終了するまで処理中とみなす。",
          unit: "秒",
          most: 86_400,
        },
      },
    ),
    workbench: {
      removed: `${NO_VS_CODE}各ワークスペースのエディタ領域はターミナルで、ファイルはエディタタブで開きます（\`docs/editor.md\`）。`,
    },
    editor: {
      removed:
        "DevHub に VS Code はもうなく、選ぶエディタもありません。ファイルは DevHub のエディタタブで開き（`docs/editor.md`）、`nvim` はターミナルで動かす普通のプログラムです。",
    },
    workbench_freeze: {
      removed: `VS Code のワークベンチを凍結する設定でした。${NO_VS_CODE}`,
    },
    workbench_discard_minutes: {
      removed: `VS Code のワークベンチを破棄する設定でした。${NO_VS_CODE}`,
    },
  },
} as const satisfies ConfigTable;

export type GeneralConfig = TableValues<typeof GENERAL>;
