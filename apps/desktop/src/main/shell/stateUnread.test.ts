import { expect, it, vi } from "vitest";
import type { LoadMetadata } from "../storage/stateStore.js";
import { stateMended, stateUnread } from "./stateUnread.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const STATE = "/data/devhub/state.json";
const load = (overrides: Partial<LoadMetadata>): LoadMetadata => ({
	origin: "primary",
	setAside: [],
	migrated: false,
	migrationNotes: [],
	...overrides,
});

it("says nothing of a state that read, or of a first run", () => {
	expect(stateUnread(load({}), STATE)).toBeUndefined();
	expect(
		stateUnread(load({ origin: "fresh", recoveryReason: "missing" }), STATE),
	).toBeUndefined();
});

it("says which files were set aside, what is kept, and what the next start ends", () => {
	const aside = [`${STATE}.corrupt`, `${STATE}.bak.corrupt`];
	const said = stateUnread(
		load({
			origin: "fresh",
			recoveryReason: "corrupt_primary_and_backup",
			setAside: aside,
			corruptionDetail: "not JSON",
		}),
		STATE,
	);
	expect(said?.summary).toContain("空の状態で起動しました");
	for (const path of [...aside, `${STATE} に置いて`])
		expect(said?.detail).toContain(path);
	// A task's agent is known by its earlier id, and its left session is
	// ended first; one of no task is not, and would run twice.
	expect(said?.detail).toContain(
		"タスクのエージェントは、会話を再開すると、残っているセッションを先に終了します",
	);
	expect(said?.detail).toContain("タスクのないエージェントは動き続けるため");
	expect(said?.detail).toContain(
		"次に起動すると、残っているセッションは終了し",
	);
	expect(said?.technical).toBe("not JSON");
});

it("says that it began from the one before", () => {
	const said = stateUnread(
		load({
			origin: "backup",
			recoveryReason: "corrupt_primary",
			setAside: [`${STATE}.corrupt`],
		}),
		STATE,
	);
	expect(said?.summary).toContain("ひとつ前の記録で起動しました");
});

it("says that it began from the one before where the state was gone, with no file to put back", () => {
	const said = stateUnread(
		load({ origin: "backup", recoveryReason: "missing" }),
		STATE,
	);
	expect(said?.summary).toContain("記録がなかったため、ひとつ前の記録で");
	expect(said?.detail).not.toContain("元に戻すには");
	expect(said?.actions).toBeUndefined();
});

it("says what of a file did not read, once each, and where the file is kept", () => {
	const file = `${STATE}.corrupt`;
	const width = {
		what: "サイドバーの幅",
		reason: "sidebar.width should be a number",
		how: "default",
	} as const;
	expect(stateMended(load({}), STATE)).toBeUndefined();
	const value = stateMended(load({ mended: { file, mends: [width] } }), STATE);
	expect(value?.summary).toContain("そこだけ既定の値で起動しました");
	expect(value?.detail).toContain("既定の値にしたもの: サイドバーの幅。");
	expect(value?.detail).toContain(file);
	expect(value?.detail).not.toContain("セッション");
	expect(value?.technical).toBe(width.reason);
	expect(value?.detail).not.toContain("平文");
	expect(
		stateMended(load({ mended: { file, mends: [width] } }), STATE, true)
			?.detail,
	).toContain("キーが平文のまま入っています");
	const agent = {
		what: "エージェント「Codex」",
		reason: "x",
		how: "out",
	} as const;
	const name = { what: "名前「長い…」", reason: "x", how: "cut" } as const;
	const names = stateMended(load({ mended: { file, mends: [name] } }), STATE);
	expect(names?.summary).toContain("長すぎる名前を短くして起動しました");
	expect(names?.detail).toContain("256 文字に短くしたもの: 名前「長い…」。");
	expect(names?.detail).not.toContain("セッション");
	const loaded = load({
		setAside: [file],
		mended: { file, mends: [agent, agent, width] },
	});
	const entries = stateMended(loaded, STATE);
	expect(entries?.summary).toContain("それを除いて起動しました");
	expect(entries?.detail).toContain(
		"除いたもの: エージェント「Codex」（2 か所）。",
	);
	// Said of Agents alone: a history's entry or a pair of metadata left out
	// ends nothing.
	expect(entries?.detail).toContain("除いたエージェント（");
	expect(entries?.detail).toContain("次に起動すると、それらは終了し");
	// It is one notice: the file did read.
	expect(stateUnread(loaded, STATE)).toBeUndefined();
});
