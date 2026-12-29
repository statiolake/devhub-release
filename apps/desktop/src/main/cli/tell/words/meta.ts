/** The key/value pairs an Agent's program left (`agent meta`, `session meta`), one to a line; `whose` has none: that. */
export function metaShown(
	whose: string,
	meta: Readonly<Record<string, string>>,
): string {
	const entries = Object.entries(meta);
	return entries.length === 0
		? `${whose} にはメタデータがありません。`
		: entries.map(([key, value]) => `${key}=${value}`).join("\n");
}
