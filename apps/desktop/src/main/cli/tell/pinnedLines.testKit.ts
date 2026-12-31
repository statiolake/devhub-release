/**
 * Command lines of every `devhub --tell` verb, and how what the app makes of
 * each is written down (`pinnedLines.test.ts`, `pins/lines.txt`): the command,
 * what it wants piped in or read, or the refusal word for word.
 *
 * A line is typed as in a shell: words apart by blanks, `'…'` one word.
 */

import type { TypedNode } from "../../../model/tellArguments.js";
import { type GitHubItem, gitHubItemUrl } from "../../../model/github.js";
import { isRecord, keysInOrder } from "../../../model/record.js";
import type { TellCommand, TypedPlace } from "./command.js";
import { tellFromWords } from "./request.js";

type Screening = Extract<
	TellCommand,
	{ readonly verb: "escalation-screen" | "trouble-screen" }
>;

export const BROWSER_LINES = `browser navigate http://localhost:5173/
browser navigate-back
browser navigate-forward
browser reload
browser snapshot
browser click --ref e1
browser type --ref e1 --text go
browser press-key Enter
browser hover --ref e1
browser drag --start-ref e1 --end-ref e2
browser select-option --ref e1 --value a
browser fill-form --fields '[{"name":"n","type":"textbox","ref":"e1","value":"v"}]'
browser wait-for --load
browser tabs
browser tabs new
browser tabs select 0
browser tabs close
browser take-screenshot
browser evaluate --function '() => 1'
browser console-messages
browser network-requests
browser handle-dialog --accept
browser file-upload --path a.txt
browser downloads
browser close
browser ask --text go
browser logins
browser fill-login
browser fill-secret --ref e1 devhub://local/pin
browser status
browser log
browser cdp-endpoint
browser run -`;

const LINES = `
help
--help
-h
agent send a1 --help
agent send a1 --text --help
agent send a1 -- --help

--json agent list
--as claude-desktop --json agent list
--as=claude-desktop agent list
--as
--as 'has space' agent list
agent --json list
nonsense
nonsense --help
'' x
-- agent list
-x
--bogus agent list

skill
skill --orchestrator
skill --config
skill --member
skill --terminal
skill --browser
skill --config --member
skill --other
skill x
skill --config=1

settings
settings lint
settings check
settings check --file a.toml
settings check --file ~/a.toml --as settings.toml
settings check --as settings.toml
settings check --workspace w1
settings check --file a.toml --workspace w1
settings check --file a --file b
settings check x

workspace
workspace x
workspace list
workspace list x
workspace list --json
workspace show w1
workspace show
workspace show w1 w2
workspace show -- -w
workspace show -w
workspace show -3
workspace manage w1
workspace manage
workspace open .
workspace open ~/src/app
workspace open /src/app --worktree feature/123-x
workspace open w1 --worktree b --worktree-name app_b
workspace open w1 --worktree-name app_b
workspace open
workspace open a b
workspace open a --worktree
workspace open a --worktree b --worktree c
workspace open a --managed
workspace close w1
workspace close w1 --worktree keep --agents stop --terminals close --discard-unsaved
workspace close w1 --worktree=remove
workspace close w1 --worktree delete
workspace close w1 --agents kill
workspace close w1 --terminals keep
workspace close w1 --discard-unsaved=yes
workspace close

profile
profile list
profile list x
profile show

agent
agent x
agent keep a1
agent list
agent list --workspace ./app
agent list --meta role=reviewer --meta parent=a1
agent list --meta role=a --meta role=b
agent list --meta role
agent list --meta 1bad=x
agent list a1
agent show a1
agent show
agent show a1 a2
agent new
agent new --workspace w1 --profile claude --managed --prompt -
agent new --workspace ~/src/app --profile claude --unmanaged --name 'Fix it' --prompt '[x] do it' --meta role=worker --model opus
agent new --profile claude --managed --task %12 --branch b --worktree-name app_b
agent new --managed --unmanaged
agent new --unmanaged --task 12
agent new --managed --task 12
agent new --managed
agent new --task twelve --managed
agent new --model 'two words'
agent new --model ''
agent new --tier high
agent new --purpose review
agent new --gui
agent new --tui
agent new --memo x
agent new --clear-memo
agent new --add x
agent new x
agent new --prompt '- one item'
agent new --prompt=two\\ words
agent manage a1
agent manage
agent rename a1 New name
agent rename a1 --clear
agent rename a1 x --clear
agent rename a1
agent rename a1 ' '
agent rename
agent rename a1 -- --clear
agent meta a1
agent meta a1 set role reviewer
agent meta a1 set note two words
agent meta a1 set note ''
agent meta a1 set 1bad x
agent meta a1 set
agent meta a1 set role
agent meta a1 unset role
agent meta a1 unset role x
agent meta a1 unset
agent meta a1 get role
agent meta
agent read a1
agent read a1 --last 5
agent read a1 --last 0
agent read a1 --last 1001
agent read a1 --last five
agent read a1 --last -3
agent read a1 --since c12 --full
agent read a1 --entry e1
agent read a1 --entry e1 --full
agent read a1 --entry e1 --last 3
agent read a1 --last 1 --last 2
agent read a1 --last
agent read
agent send a1 --text hello
agent send a1 --text -
agent send a1 --text='two words'
agent send a1 --text '-v is a flag'
agent send a1 --text '{"a":1}'
agent send a1 --text --force=yes
agent send a1 --text ''
agent send a1 hello
agent send a1
agent send --text hello
agent send a1 --text a --text b
agent send a1 --meta a=b
agent child --text "look at x"
agent child --text - --name helper --profile codex --model opus --resume s1 --background
agent child --text t --profile codex --model gpt-6.3-astra --effort low
agent new --effort High
agent child
agent interrupt a1
agent interrupt
agent ask a1 --text 'which file?'
agent ask a1 --text -
agent ask a1
agent goal a1 --text 'pass the tests'
agent goal a1 --text - --budget 5000
agent goal a1 pause
agent goal a1 resume
agent goal a1 clear
agent goal a1 stop
agent goal a1 pause --text x
agent goal a1 pause --budget 1
agent goal a1 --budget 1
agent goal a1 --text x --budget 0
agent goal a1 pause now
agent goal
agent loop a1 --every 10m --text 'look at the build'
agent loop a1 --every 1d --times 3 --text -
agent loop --every 45m --times 1 --text x
agent loop a1 --text x
agent loop a1 pause
agent loop resume
agent loop a1 stop
agent loop next 20m
agent loop a1 next 20m
agent loop a1 next
agent loop next soon
agent loop a1 --every soon --text x
agent loop a1 --every 10m
agent loop a1 stop --text x
agent loop a1 clear
agent loop stop now
agent loop
agent requests a1
agent answer a1 r1 --option 2
agent answer a1 r1 --option 1 --option 3 --text 'my words'
agent answer a1 r1 --text -
agent answer a1 r1 --text=-
agent answer a1 r1 --option 0
agent answer a1 r1 --option two
agent answer a1 r1
agent answer a1
agent answer
agent answer a1 r1 --allow
agent answer a1 r1 --deny
agent answer a1 r1 --text a --text b
agent answer a1 r1 --q 1 --option 1 --q Header --option 2 --option 3 --text other
agent answer a1 r1 --q 1
agent answer a1 r1 --option 1 --q 1 --option 2
agent answer a1 r1 --q 1 --text a --text b
agent answer a1 r1 --q
agent answer a1 r1 yes
agent answer a1 r1 -- --option 1
agent forward a1 r1
agent forward a1 r1 --note 'only the master knows'
agent forward a1 r1 --note -
agent forward a1
agent wait a1
agent wait a1 --until idle --timeout 30
agent wait a1 --until done
agent wait a1 --timeout 601
agent wait a1 --workspace w1
agent wait a1 a2
agent wait
agent wait --any
agent wait --any a1 a2 --workspace ./app --until waiting
agent wait --all --timeout 60
agent wait --any --all
agent wait-background
agent wait-background a1 --bogus
agent stop a1
agent stop
agent restart a1
agent restart a1 --profile codex
agent restart a1 --profile
agent resume s1
agent resume %12 --prompt -
agent resume %12 --profile codex --model gpt --workspace ~/src/app --name Back
agent resume
agent resume s1 --folder /src

session
session show
session list
session list --all --limit 5
session list --workspace ./app --profile claude --meta role=reviewer
session list --all --workspace w1
session list --limit 0
session list --limit 201
session list x
session meta s1
session meta s1 --workspace ./app --profile claude
session meta s1 --workspace w1 set role reviewer
session meta s1 set note two words
session meta s1 set 1bad x
session meta s1 set role
session meta s1 set
session meta s1 unset role
session meta s1 unset role x
session meta s1 set role x --workspace w1
session meta
session meta s1 s2

group
group ask codex-b claude-a
group ask
group show
group show ./app
group show w1 w2
group list

issue
issue show
issue actions
issue actions x
issue assign https://github.com/o/app/issues/1 --branch b --profile claude --action fix --managed
issue assign https://github.com/o/app/issues/1 --root --editor-only --offline
issue assign https://github.com/o/app/issues/1 --branch b --worktree-name app_b --profile p --action none --unmanaged --repo https://github.com/o/app --workspace ./app --name N --prompt - --meta role=x --model opus
issue assign https://github.com/o/app/issues/1 --branch b --profile p --action fix --managed --task 12
issue assign https://github.com/o/app/issues/1 --branch b --managed --task 12
issue assign https://github.com/o/app/issues/1 --root --worktree
issue assign https://github.com/o/app/issues/1 --prompt-extra -
issue assign https://github.com/o/app/issues/1 --prompt a --prompt-extra b
issue assign
issue assign u1 u2
issue assign u1 --tier high

browser
${BROWSER_LINES}
browser navigate
browser type --ref e5 --text -
browser fill-form --fields -
browser fill-form --fields - --tab x
browser run script.js --timeout 1000
browser ask --text 'Enter the code'
browser ask --text -
browser ask Enter the code
browser snapshot --bogus
browser fly
browser tabs new --tab 1
browser resize 800 600
browser handle-dialog --dismiss --prompt-text x

pane list
pane split right
pane split sideways
pane asks
pane
pane --help
term type self '[ -f x ] && make'
term type self -
term type self -- -
term --workspace w capture self
term capture self --lines x
term keys self [
term wait self --text='\\d+ passed'
term run -- make -j4
term
term fly self

command
command list
command list x
command run

secrets
secrets show
secrets set devhub://local/api-key
secrets set local/api-key
secrets set
secrets set devhub://local/api-key abc
secrets list
secrets list local
secrets list 'Not A Name'
secrets list a b
secrets delete devhub://local/api-key
secrets delete
secrets refs
secrets refs x
secrets migrate
secrets log
secrets log --last 3
secrets logins
secrets logins show
secrets logins add devhub://web/example --origin https://a.example.test --origin https://b.example.test --user alice --hint 'for tests'
secrets logins add devhub://web/example --user alice
secrets logins add devhub://web/example --origin https://a.example.test
secrets logins add web --origin https://a.example.test --user alice
secrets logins add
secrets logins edit devhub://web/example --user bob
secrets logins edit devhub://web/example --origin https://a.example.test --hint h --password
secrets logins edit devhub://web/example --no-hints
secrets logins edit devhub://web/example --no-hints --hint h
secrets logins edit devhub://web/example
secrets logins remove devhub://web/example
secrets logins remove
secrets logins list
secrets logins list --origin https://a.example.test
secrets logins list x
secrets approve
secrets approve q1
secrets approve q1 --user alice@example.test
secrets approve --user alice@example.test
secrets approve q1 q2
secrets exec --env GITHUB_TOKEN=devhub://local/github -- gh api user
secrets exec --stdin devhub://local/header -- curl -H @- https://api.example.com/
secrets exec -- ls
secrets exec --env GITHUB_TOKEN=devhub://local/github ls
secrets exec --env 1X=devhub://local/github -- ls
secrets exec --env X -- ls
secrets exec --env X=a --env X=b -- ls
secrets exec --env X=a --
secrets exec ls -- ls
secrets askpass 'alice@host.example.com'\\''s password: '
secrets askpass -- '-weird prompt: '
secrets askpass
secrets askpass a b

agent-access a1
agent-access a1 private=on ssh=off
agent-access a1 --settings
agent-access a1 private=off
agent-access a1 private
agent-access a1 flying=on
agent-access a1 private=yes
agent-access

extensions
extensions list
extensions update
extensions list x
extensions forget o/r
extensions forget o
extensions forget
extensions add o/r

run refresh_repositories
run
run a b
focus a1
focus orchestrator
focus

link
link robot x
link agent a1
link agent
link workspace w1
link file src/app.ts
link file src/app.ts:12
link file src/app.ts:12:3
link file src/app.ts:0
link task %12
link task twelve
link escalation '!4'
link escalation four
link orchestrator
link orchestrator x
link session s1
link agent a1 a2

board
board x
perf
perf x
debug keys
debug
debug mouse
debug -- keys
debug keys x
debug cpu-profile
debug cpu-profile 30
debug cpu-profile 121
debug cpu-profile ten
debug cpu-profile 10 20
status %12
status o/app#1
status

usage
usage --json
usage claude
usage --tokens
usage --by task
usage --by agent --since 7d --cache weighted --json
usage --by model --since 2026-11-12T00:00Z --until 2026-11-12T18:00Z
usage --by colour
usage --cache none
usage --since soon
usage --until 2026-11-12T18:00Z
usage --since 3d --until tonight
usage --by task --by role

notify --text done
notify --text -
notify done
notify

sure
bug new
attachment add shot.png
memo add x
review done 1
card move o/app#1

escalation
escalation new --task 12 --title T --body B
escalation new --task %12 --title T --body - --option はい --option いいえ --link https://github.com/o/app/pull/2=PR --attach shot.png=画面 --agent a1
escalation new --task 12 --title T --body B --step review
escalation new --task 12 --title T --body B --event ci_failing --pr https://github.com/o/app/pull/2
escalation new --task 12 --title T --body B --event no_such_event
escalation new --task 12 --title T --body B --pr https://github.com/o/app/pull/2
escalation new --task 12 --title T --body B --step s --event ci_failing
escalation new
escalation new --title T
escalation new --task 12 --title T --body B --no-visual-appropriate
escalation new --task 12 --title T --body B --to-master
escalation new --task 12 --title T --body B --kind approval --review
escalation new --task 12 --title T --body B --branch b
escalation new --task 12 --title T --body B --replaces 3
escalation new --task 12 --title T --body B --attach att-0a1b2c3d
escalation new --task 12 --title T --body B --attach =cap
escalation new --task 12 --title T --body B --link 'https://x.test/?a=b 検索結果'
escalation new x --task 12
escalation edit 4 --title T
escalation edit 4 --body - --attach ./shot.png --no-visual-appropriate
escalation edit 4 --agent a1
escalation edit 4
escalation edit 4 --attach shot.png --title T
escalation edit four --title T
escalation show 4
escalation show '!4' --body
escalation show
escalation revise 4
escalation reraise 4
escalation reraise 4 --title T
escalation list
escalation list --state open --task 12 --kind approval --cause gate.check
escalation list --state answered
escalation list --state waiting
escalation list --state new
escalation list --kind permission
escalation list --kind member_question
escalation list --kind other
escalation list --class a
escalation recheck
escalation withdraw 4
escalation withdraw 4 --note -
escalation return 4
escalation release 4
escalation screen 4 answer --text 'do it' --reason 'as before'
escalation screen 4 release --reason 'money'
escalation screen 4 answer --text - --reason -
escalation screen 4 answer --reason r
escalation screen 4 answer --text t
escalation screen 4 answer --text t --reason r --incomplete
escalation screen 4 release --reason r --text t
escalation screen 4 release --incomplete
escalation screen 4 leader
escalation screen 4 send-back
escalation screen 4 withdraw
escalation screen 4 maybe
escalation screen 4 release --reason r --as approval
escalation screen 4
escalation answer 4
escalation resolve 4
escalation hold 4
escalation fly

trouble
trouble 'CI is slow'
trouble new --title T --body B --task 12
trouble new --title T --body - --no-task
trouble new --title T --body B --task 12 --blocking
trouble new --title T --body B --no-task --blocking
trouble new --title T --body B
trouble new --title T --body B --task 12 --no-task
trouble new --title T --task 12
trouble new --title ' ' --body B --task 12
trouble new 'CI is slow' --body B --task 12
trouble list
trouble list --task 12
trouble show 3
trouble show three
trouble edit 3 --title T --body -
trouble edit 3
trouble edit 0 --title T
trouble separate 3
trouble separate 3 --reason -
trouble screen 3
trouble screen 3 resolve --reason found
trouble screen 3 answer --text T --reason ' found '
trouble screen 3 answer --reason found
trouble screen 3 answer --text T
trouble screen 3 release --reason -
trouble screen 3 release --reason ''
trouble screen 3 release --text T --reason other
trouble resolve 3 --reason found
trouble pass 3 --reason other

memory
memory show
memory add x
memory edit 2 --text 'one line'
memory edit 2 --text -
memory edit 2
memory edit two --text x
memory forget 2
memory forget
memory forget 0

task
task fly
task new --title T
task new --title T --issue https://github.com/o/app/issues/1 --after 3,g2 --before 4 --deadline 2026-11-10T09:00Z --estimate M --scope a --scope b --priority 5 --ephemeral
task new --title T --priority-before 3
task new --title T --priority-after %3
task new --title T --priority 1 --priority-after 3
task new --title T --priority high
task new --title T --deadline tomorrow
task new --title T --after x3
task new --title T --after ''
task new --title T --link https://x.test
task new
task new --title T --meta parent=a1
task new --title T --deadline 2026-11-10 18:00
task edit 12 --title T --estimate S --scope a
task edit 12 --no-scope
task edit 12 --scope a --no-scope
task edit 12
task edit twelve --title T
task deadline 12 2026-11-10
task deadline 12 --clear
task deadline 12
task deadline 12 2026-11-10 --clear
task deadline 12 soon
task deadline 12 2026-11-10 x
task deadline 12 2026-11-10 18:00
task deadline 12 '2026-11-10 (Tue)'
task after 12 3,g2 4
task after 12 3 --remove
task after 12
task after 12 ,
task before 12 3
task before 12 x
task before
task deps
task deps set 12=7,9 %13=
task deps set 12=7,7
task deps set 12
task deps set 12=1 12=2
task deps set
task plan
task plan --all
task plan x
task gate
task gate new --before 12 --until time:2026-11-10T09:00Z --expect 3d --by agent=a1 --note -
task gate new --before 12,g3 --after 4 --until 'changed:acme/web#9' --until 'external:'\\''CI is back'\\''' --expect 2026-11-20T09:00Z
task gate new --before 12 --until changed:o/app#1 --expect soon
task gate new --before 12 --until 'checks-green:x' --expect 3d
task gate new --until time:2026-11-10 --expect 3d
task gate new --before 12 --expect 3d
task gate new --before 12 --until time:2026-11-10
task gate new --before 12 --until time:2026-11-10 --expect 2026-12-20 18:00
task gate pass g3
task gate pass gate=3 --note ok
task gate pass 12x
task gate wait g3 --note 'still down'
task gate wait g3
task gate edit g3 --until time:2026-11-10 --expect 2h
task gate edit g3 --by agent=a1 --note -
task gate edit g3
task gate remove g3
task gate remove
task priority set 3 %4 5
task priority set
task priority
task priority set x
task unqueue 12
task status 12 waiting
task link 12 https://github.com/o/app/pull/2
task link 12 https://github.com/o/app/pull/2=PR
task link 12 https://github.com/o/app/pull/2 --under x
task link 12
task unlink 12 https://github.com/o/app/pull/2
task unlink 12
task bind 12 a1
task bind 12 a1 a2
task bind 12
task unbind 12 a1
task unbind 12
task done 12 --body B
task done 12 --body - --title T --agent a1 --link https://github.com/o/app/pull/2=PR --attach /tmp/shot.png=画面
task done 12 --body B --no-visual-appropriate
task done 12
task done 12 --follow-up x
task done 12 --then x
task done 12 --note x
task done twelve --body B
task drop 12
task drop
task cleanup 12
task cleanup 12 --discard
task show 12
task show T12
task show 0
task workflow
task workflow enter 12
task workflow enter 12 review --project o/3
task workflow enter 12 a b
task workflow leave 12
task list
task list --all
task list x

orchestrator
orchestrator fly
orchestrator start --root ~/work --prompt -
orchestrator start
orchestrator start --root /w --profile p
orchestrator start x
orchestrator status
orchestrator status x
orchestrator stop
orchestrator restart
orchestrator pause
orchestrator resume
orchestrator recheck
orchestrator request x
orchestrator mode
orchestrator mode full
orchestrator mode slow
orchestrator mode off x
orchestrator forks
orchestrator forks --json
orchestrator forks x
orchestrator forks stop fork-3
orchestrator forks stop
orchestrator forks drop fork-3 --words
orchestrator forks drop --all-waiting
orchestrator forks drop --all-waiting --words
orchestrator forks drop fork-3 --all-waiting
orchestrator forks drop
orchestrator events
orchestrator events --last 5 --json
orchestrator events --last 201
orchestrator emit --type custom.deploy --text 'it is out'
orchestrator emit --type custom.deploy --text -
orchestrator emit --type custom.deploy --text ' '
orchestrator emit --type deploy --text x
orchestrator emit --type custom.deploy
orchestrator emit x
orchestrator timer
orchestrator timer list
orchestrator timer set x
orchestrator timer list x
`;

/** A line's words, as a shell gives them: blanks apart, `'…'` as it is, `\` one character. */
export function shellWords(line: string): string[] {
	const words: string[] = [];
	for (const match of line.matchAll(/(?:'[^']*'|\\.|[^\s'\\])+/gu))
		words.push(
			match[0].replace(
				/'([^']*)'|\\(.)/gu,
				(_whole, quoted: string | undefined, escaped: string | undefined) =>
					quoted ?? escaped ?? "",
			),
		);
	return words;
}

const isItem = (value: unknown): value is GitHubItem =>
	isRecord(value) && "owner" in value && "repository" in value;

const isNode = (value: unknown): value is TypedNode =>
	isRecord(value) &&
	(value["kind"] === "task" || value["kind"] === "gate") &&
	typeof value["number"] === "number" &&
	Object.keys(value).length === 2;

const isPlace = (key: string, value: unknown): value is TypedPlace =>
	key === "priority" && isRecord(value);

const isScreening = (value: unknown): value is Screening =>
	isRecord(value) &&
	(value["verb"] === "escalation-screen" || value["verb"] === "trouble-screen");

/**
 * An Issue or a pull request in a command is pinned by its page, a node of the
 * plan and a place among the priorities as they are typed, a screening by its
 * verdict.
 */
function asPinned(key: string, value: unknown): unknown {
	if (isItem(value)) return gitHubItemUrl(value);
	if (isNode(value))
		return `${value.kind === "task" ? "t" : "g"}${String(value.number)}`;
	if (isPlace(key, value))
		return {
			[value.kind]: value.kind === "value" ? value.value : value.number,
		};
	if (isScreening(value)) {
		const { kind: verdict, ...rest } = value;
		return keysInOrder(key, { ...rest, verdict });
	}
	return keysInOrder(key, value);
}

export const PINNED_LINES: readonly string[] = LINES.split("\n").filter(
	(line) => line !== "",
);

export function pinned(line: string): string {
	const argv = shellWords(line);
	const said = [`$ ${line}`];
	let stdin: string | undefined;
	let files: Record<string, string> | undefined;
	for (;;) {
		const words = tellFromWords(argv, "/work", "/home/user", stdin, files);
		switch (words.kind) {
			case "help":
				said.push("(help)");
				return said.join("\n");
			case "invalid":
				said.push(`refused: ${words.message}`);
				return said.join("\n");
			case "needs-stdin":
				said.push("(stdin)");
				stdin = "piped\n";
				break;
			case "needs-files":
				said.push(`(files) ${words.paths.join(" ")}`);
				files = Object.fromEntries(words.paths.map((path) => [path, "AA=="]));
				break;
			case "tell": {
				const { kind: _kind, ...rest } = words;
				said.push(JSON.stringify(rest, asPinned));
				return said.join("\n");
			}
		}
	}
}
