/**
 * The events that reach the Orchestrator (`[orchestrator] events`, the names
 * of its timers), and the words one is delivered in (`event_prompt`).
 */

/** The loop's turn that screens one member's escalation. */
export const SCREENING_KIND = "devhub.screening";

/** What the line that asks the leader to check a trouble begins with (`Troubles.#askScreening`). */
export const TROUBLE_SCREENING_TAG = "trouble_screening";

/** What the line begins with that puts a member's question to its leader (`CliAsks`). */
export const QUESTION_TAG = "member.question";

/** What the plan review's line begins with that says which tasks stand out of order. */
export const ORDER_LINE = "順番:";

export const EVENT_PLACEHOLDER = "{EVENT}";
/** An array of `{ "type": …, …fields }`. */
export const EVENT_JSON_PLACEHOLDER = "{EVENT_JSON}";

/** The longest NAME of a `timer.NAME`, and of a `custom.NAME`. */
export const EVENT_NAME_LENGTH = 40;

/** As the settings' refusal says it. */
export const TIMER_NAME = `英数字で始まる、英数字と - と _ の ${String(EVENT_NAME_LENGTH)} 文字までのタイマーの名前`;

export function isTimerName(name: string): boolean {
  return (
    name.length <= EVENT_NAME_LENGTH &&
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(name)
  );
}

/** `negated`: the `!` that takes out what it names was there. */
export function readEventPattern(pattern: string): {
  readonly body: string;
  readonly negated: boolean;
} {
  const negated = pattern.startsWith("!");
  return { body: negated ? pattern.slice(1) : pattern, negated };
}

/**
 * Whether `pattern` is none: a type (`gate.check`), a family (`timer.*`) or
 * `*`, any of them after `!`.
 */
export function eventPatternProblem(pattern: string): boolean {
  const { body } = readEventPattern(pattern);
  return !/^(\*|[a-z][a-z0-9_]*(\.([a-z0-9_-]+|\*))*)$/u.test(body);
}

/**
 * The last pattern that matches decides (`!` excludes), and none matching is
 * no. DevHub's own lines are not asked of it (`isDevhubs`,
 * `main/orchestrator/events.ts`).
 */
export function eventAllowed(
  type: string,
  patterns: readonly string[],
): boolean {
  let allowed = false;
  for (const pattern of patterns) {
    const { body, negated } = readEventPattern(pattern);
    if (patternMatches(body, type)) allowed = !negated;
  }
  return allowed;
}

function patternMatches(pattern: string, type: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) return type.startsWith(pattern.slice(0, -1));
  return pattern === type;
}

/** One with neither placeholder gets the event after it. */
export function renderEventPrompt(
  template: string,
  event: string,
  json?: string,
): string {
  const hasText = template.includes(EVENT_PLACEHOLDER);
  const hasJson = template.includes(EVENT_JSON_PLACEHOLDER);
  if (!hasText && !hasJson) return `${template}\n\n${event}`;
  return template
    .split(EVENT_JSON_PLACEHOLDER)
    .map((part) => part.split(EVENT_PLACEHOLDER).join(event))
    .join(json ?? "[]");
}
