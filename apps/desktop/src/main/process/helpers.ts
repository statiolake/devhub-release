/**
 * The helper processes DevHub starts as Electron utility processes: the name
 * each runs under, which Electron's metrics give back, and what the Task
 * Manager calls it.
 */
export const HELPERS = {
	ptyHost: {
		serviceName: "DevHub Pty Host",
		label: "ターミナルホスト（pty）",
	},
	processHost: {
		serviceName: "DevHub Process Host",
		label: "コマンド起動プロセス",
	},
	agentEngine: {
		serviceName: "DevHub Conversation Engine",
		label: "会話エンジン",
	},
	uiHost: {
		serviceName: "DevHub UI Host",
		label: "拡張機能ホスト（UI）",
	},
} as const;

export type HelperServiceName =
	(typeof HELPERS)[keyof typeof HELPERS]["serviceName"];
