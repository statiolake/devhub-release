/** What line `name` of a `/proc` listing (`status`, `meminfo`) says, in bytes; undefined when it has none. */
export function procBytes(text: string, name: string): number | undefined {
	const match = new RegExp(`^${name}:\\s+(\\d+) kB`, "mu").exec(text);
	return match ? Number(match[1]) * 1024 : undefined;
}
