# Fake GitHub

A local GitHub stand-in for running an isolated DevHub's orchestrator end to
end without touching github.com: discovery, workflow states off Project
lanes, lane writes, events (comments, review threads, pushes), pull requests
made and merged, completion.

It covers only what DevHub and its agents were seen to ask in such a run.
That is the REST polls (with ETag/304 and rate-limit headers), the GraphQL
reading in `src/main/orchestrator/githubItems.ts`, the lane write, Projects
v2 items and fields over REST, pull requests and their check runs. Anything
else is a 404 that names itself and is logged as `unhandled`, so whatever
DevHub starts asking for shows up there. The unit tests' fakes
(`orchestratorService.test.ts`'s `fakeGitHub()`, `github.test.ts`'s `fakeGh`)
stand in for ports inside the process. This one is the HTTP layer under them,
for the real app.

## Running it

GraphQL answers come from the `graphql` package (a devDependency), so a
query the schema in `server.mjs` does not cover fails just as it would on
GitHub:

```sh
PORT=18555 STATE_FILE=/tmp/x/state.json LOG_FILE=/tmp/x/fake.log \
  node apps/desktop/test/fakeGitHub/server.mjs
```

The state is held in memory and written to `STATE_FILE` after every change.
If that file exists at start, it is read back, so the fake can be restarted
mid-run.

## Pointing an isolated DevHub at it

Start DevHub with the harness (`test/harness/app.mjs`) and pass these through
`startApp(paths, { env })`. Never start it with the inherited environment
(`CLAUDE.md`).

| What                                 | How                                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DevHub's REST and GraphQL            | `NODE_OPTIONS=--require <dir>/redirect.cjs` and `FAKE_GITHUB_URL=http://127.0.0.1:18555`. There is no API-base setting, so the hook rewrites `https://api.github.com` in `fetch`                                                                       |
| `gh auth token` and agents' `gh api` | `PATH=<dir>/bin:$PATH`, which puts the fake `gh` first                                                                                                                                                                                                 |
| The repository's GitHub name         | a clone whose `origin` is `https://github.com/<owner>/<repo>.git`, with `url.<local bare repo>.insteadOf` set to that URL in the scratch HOME's `.gitconfig`. `bin/git` makes `git remote get-url` show the configured URL, which is what DevHub reads |
| The Project                          | `[orchestrator.github] projects = ["<owner>/<n>"]` in the profile's settings                                                                                                                                                                           |

The agents DevHub starts inherit the same `PATH` and `FAKE_GITHUB_URL`, so a
member's `gh api …/projectsV2/<n>/items/<id> -X PATCH` moves a card on the
fake.

## Control: `POST /_sim/<action>` with a JSON body

| Action    | Body                                          | Does                                                                                                               |
| --------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `reset`   | `{viewer?, owner?, project?, title?, lanes?}` | A fresh world. The defaults are `octocat`, `acme`, 1, and lanes Todo / In Progress / In Review / Blocked / Standby |
| `issue`   | `{repo, title, body?, assignees?, lane?}`     | A new open issue, put on the Project when `lane` is given                                                          |
| `lane`    | `{repo, number, lane}`                        | Moves the card, adding it to the Project if it is missing                                                          |
| `assign`  | `{repo, number, assignees}`                   | Replaces the assignees                                                                                             |
| `comment` | `{repo, number, user, body}`                  | A comment by someone                                                                                               |
| `thread`  | `{repo, number, user, body}`                  | An unresolved review thread on a pull request, with changes requested                                              |
| `resolve` | `{repo, number}`                              | Resolves every thread                                                                                              |
| `push`    | `{repo, number}`                              | A new head commit whose checks have not run yet                                                                    |
| `state`   | `{}`                                          | The whole state                                                                                                    |
| `counts`  | `{}`                                          | Requests served, by method and path shape                                                                          |

Pull requests come from the agents' own `gh api repos/<r>/pulls -f …`. A
`Fixes #n` in the body closes issue n when `gh api -X PUT …/merge` merges the
pull request, as on GitHub.
