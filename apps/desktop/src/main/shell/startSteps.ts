/** The steps of a start (`bootstrapShell.ts`) known by name elsewhere too: the person reads the name when one fails. */
export const START_STEPS = {
	commands: "devhubコマンドの受付",
	settings: "設定の読み込み",
	window: "ウインドウの作成",
	owner: "DevHubの識別情報の読み取り",
	lastState: "前回の状態の読み込み",
	screen: "画面の表示",
	loginEnvironment: "ログインシェルの環境の読み取り",
	terminals: "ターミナルの起動",
	record: "起動の記録",
} as const;

/** What the startup trace says as the step `name` is done. */
export const stepTrace = (name: string): string => `main:${name}`;
