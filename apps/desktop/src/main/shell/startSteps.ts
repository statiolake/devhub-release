/** The person reads the name when a step fails. */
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

/** The startup trace's mark for the end of the step. */
export const stepTrace = (name: string): string => `main:${name}`;
