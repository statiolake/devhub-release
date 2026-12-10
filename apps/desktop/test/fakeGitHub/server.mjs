#!/usr/bin/env node
// A fake GitHub for driving an isolated DevHub's orchestrator end to end
// (README.md says how to point DevHub at it). It answers what DevHub's GitHub
// source reads and writes in a simulated week, and nothing more: the REST
// polls (with ETag/304 and rate headers), the GraphQL reading
// (`githubItems.ts`: viewer, rateLimit, search, repositoryOwner → projectV2
// Status field, resource(url), nodes(ids)) and the lane write
// (`updateProjectV2ItemFieldValue`), Projects v2 items and fields over REST
// as a member's `gh api` moves a card, pull requests made and merged with
// `gh api`, and their check runs.
//
// One owner, one Project with a single-select Status field, issues and pull
// requests in any repository of that owner. State is in memory, written to
// $STATE_FILE after each change (and read back at start), so a run can be
// stopped and resumed. The control API at /_sim/* seeds and changes it
// mid-run.
import http from "node:http";
import { createHash } from "node:crypto";
import {
  writeFileSync,
  readFileSync,
  existsSync,
  appendFileSync,
} from "node:fs";
import { buildSchema, graphql } from "graphql";

const PORT = Number(process.env.PORT ?? 18555);
const STATE_FILE = process.env.STATE_FILE;
const LOG_FILE = process.env.LOG_FILE;
const now = () => new Date().toISOString();
const log = (line) => {
  if (LOG_FILE !== undefined) appendFileSync(LOG_FILE, `${now()} ${line}\n`);
};
const sha = (s) => createHash("sha1").update(String(s)).digest("hex");

/** A fresh world; `reset` may name the viewer, the owner and the lanes. */
function fresh({
  viewer = "octocat",
  owner = "acme",
  project = 1,
  title = "Board",
  lanes = ["Todo", "In Progress", "In Review", "Blocked", "Standby"],
} = {}) {
  return {
    seq: 100,
    viewer,
    users: { [viewer]: { id: `U_${viewer}`, login: viewer } },
    repos: {},
    project: {
      owner,
      number: project,
      id: `PVT_${String(project)}`,
      title,
      field: {
        id: "PVTSSF_status",
        options: lanes.map((name, i) => ({ id: `opt_${String(i)}`, name })),
      },
      items: [],
    },
  };
}
let S =
  STATE_FILE !== undefined && existsSync(STATE_FILE)
    ? JSON.parse(readFileSync(STATE_FILE, "utf8"))
    : fresh();
const save = () => {
  if (STATE_FILE !== undefined)
    writeFileSync(STATE_FILE, JSON.stringify(S, null, 1));
};
const repoOf = (r) => (S.repos[r] ??= { issues: {}, pulls: {}, next: 1 });
const user = (login) => (S.users[login] ??= { id: `U_${login}`, login });

// ---------- the model ----------
function newIssue(repo, { title, body = "", assignees = [], lane }) {
  const R = repoOf(repo);
  const number = R.next++;
  const issue = {
    kind: "issue",
    repo,
    number,
    id: `I_${repo.replace("/", "_")}_${String(number)}`,
    title,
    body,
    state: "OPEN",
    stateReason: null,
    assignees,
    comments: [],
    updated_at: now(),
    created_at: now(),
  };
  R.issues[number] = issue;
  if (lane !== undefined) addItem(issue, lane);
  return issue;
}
function addItem(content, lane) {
  let item = itemOf(content);
  if (item === undefined) {
    item = {
      id: `PVTI_${String(++S.seq)}`,
      repo: content.repo,
      number: content.number,
      kind: content.kind,
      lane: null,
      updated_at: now(),
    };
    S.project.items.push(item);
  }
  if (lane !== undefined) item.lane = lane;
  return item;
}
function itemOf(c) {
  return S.project.items.find(
    (i) => i.repo === c.repo && i.number === c.number,
  );
}
function touch(c) {
  c.updated_at = now();
  const it = itemOf(c);
  if (it !== undefined) it.updated_at = c.updated_at;
}
function newPull(repo, { title, body = "", head = "feature", base = "main" }) {
  const R = repoOf(repo);
  const number = R.next++;
  // "Fixes #n" in the body: merging closes those issues, as on GitHub.
  const closes = [
    ...String(body).matchAll(
      /(?:fixes|closes|resolves)\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)/gi,
    ),
  ].map((m) => Number(m[1]));
  const pull = {
    kind: "pull",
    repo,
    number,
    id: `PR_${repo.replace("/", "_")}_${String(number)}`,
    title,
    body,
    state: "OPEN",
    merged: false,
    isDraft: false,
    head: {
      ref: head,
      sha: sha(`${repo}${String(number)}${String(Date.now())}`),
    },
    base: { ref: base },
    author: S.viewer,
    assignees: [S.viewer],
    comments: [],
    reviewThreads: [],
    reviewDecision: null,
    checks: [],
    updated_at: now(),
    created_at: now(),
    closes,
  };
  R.pulls[number] = pull;
  for (const n of closes) if (R.issues[n] !== undefined) touch(R.issues[n]);
  return pull;
}
function find(repo, number) {
  const R = S.repos[repo];
  return R === undefined ? undefined : (R.issues[number] ?? R.pulls[number]);
}
function byUrl(url) {
  const m = /github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/.exec(url ?? "");
  return m === null ? undefined : find(m[1], Number(m[3]));
}
const urlOf = (c) =>
  `https://github.com/${c.repo}/${c.kind === "issue" ? "issues" : "pull"}/${String(c.number)}`;
const all = () =>
  Object.values(S.repos).flatMap((R) => [
    ...Object.values(R.issues),
    ...Object.values(R.pulls),
  ]);
const open = (c) => c.state === "OPEN" && !c.merged;
function merge(c) {
  c.merged = true;
  c.state = "CLOSED";
  touch(c);
  for (const n of c.closes) {
    const i = find(c.repo, n);
    if (i !== undefined) {
      i.state = "CLOSED";
      i.stateReason = "COMPLETED";
      touch(i);
    }
  }
}

// ---------- GraphQL: the fields DevHub's queries select ----------
const schema = buildSchema(`
scalar URI
scalar DateTime
enum SearchType { ISSUE }
enum IssueTimelineItemsItemType { CONNECTED_EVENT DISCONNECTED_EVENT }
interface Node { id: ID! }
interface RepositoryOwner { login: String! }
interface ProjectV2Owner { projectV2(number: Int!): ProjectV2 }
interface UniformResourceLocatable { url: URI! }
type User implements Node & RepositoryOwner & ProjectV2Owner { id: ID! login: String! projectV2(number: Int!): ProjectV2 }
type Organization implements Node & RepositoryOwner & ProjectV2Owner { id: ID! login: String! projectV2(number: Int!): ProjectV2 }
type RateLimit { cost: Int remaining: Int limit: Int resetAt: DateTime }
type PageInfo { hasNextPage: Boolean hasPreviousPage: Boolean endCursor: String }
type Repository { nameWithOwner: String! }
type Comment { url: URI body: String author: User }
type CommentConn { totalCount: Int nodes: [Comment] }
type UserConn { totalCount: Int nodes: [User] }
type PullConn { pageInfo: PageInfo nodes: [PullRequest] }
type IssueConn { pageInfo: PageInfo nodes: [Issue] }
union Referenced = Issue | PullRequest
type ConnectedEvent { subject: Referenced }
type DisconnectedEvent { subject: Referenced }
union TimelineItem = ConnectedEvent | DisconnectedEvent
type TimelineConn { pageInfo: PageInfo nodes: [TimelineItem] }
type ProjectV2SingleSelectFieldOption { id: String name: String }
type ProjectV2SingleSelectField { id: ID! options: [ProjectV2SingleSelectFieldOption] }
union ProjectV2FieldConfiguration = ProjectV2SingleSelectField
type ProjectV2 { id: ID! number: Int title: String owner: RepositoryOwner field(name: String!): ProjectV2FieldConfiguration }
type ProjectV2ItemFieldSingleSelectValue { name: String optionId: String }
union ProjectV2ItemFieldValue = ProjectV2ItemFieldSingleSelectValue
type ProjectV2Item { id: ID! fullDatabaseId: String project: ProjectV2 fieldValueByName(name: String!): ProjectV2ItemFieldValue }
type ProjectV2ItemConn { pageInfo: PageInfo nodes: [ProjectV2Item] }
type Issue implements Node & UniformResourceLocatable {
  id: ID! number: Int title: String url: URI! state: String stateReason: String updatedAt: DateTime repository: Repository
  comments(last: Int, first: Int): CommentConn assignees(first: Int): UserConn
  closedByPullRequestsReferences(first: Int, includeClosedPrs: Boolean): PullConn
  blockedBy(first: Int): IssueConn
  timelineItems(itemTypes: [IssueTimelineItemsItemType], last: Int): TimelineConn
  projectItems(first: Int, includeArchived: Boolean): ProjectV2ItemConn }
type ReviewThread { isResolved: Boolean comments(first: Int, last: Int): CommentConn }
type ReviewThreadConn { pageInfo: PageInfo nodes: [ReviewThread] }
type StatusCheckRollup { state: String }
type Commit { oid: String statusCheckRollup: StatusCheckRollup }
type PullRequestCommit { commit: Commit }
type CommitConn { nodes: [PullRequestCommit] }
type PullRequest implements Node & UniformResourceLocatable {
  id: ID! number: Int title: String url: URI! state: String isDraft: Boolean updatedAt: DateTime repository: Repository
  comments(last: Int, first: Int): CommentConn assignees(first: Int): UserConn
  closingIssuesReferences(first: Int): IssueConn
  timelineItems(itemTypes: [IssueTimelineItemsItemType], last: Int): TimelineConn
  projectItems(first: Int, includeArchived: Boolean): ProjectV2ItemConn
  reviewDecision: String additions: Int deletions: Int baseRefName: String headRefName: String author: User
  reviewThreads(first: Int): ReviewThreadConn commits(last: Int): CommitConn }
type SearchConn { pageInfo: PageInfo nodes: [Referenced] }
type Query {
  viewer: User!
  rateLimit: RateLimit
  search(type: SearchType, query: String!, first: Int, after: String): SearchConn
  repositoryOwner(login: String!): RepositoryOwner
  resource(url: URI!): UniformResourceLocatable
  nodes(ids: [ID!]!): [Node]!
}
input FieldValue { singleSelectOptionId: String }
input UpdateItemInput { projectId: ID! itemId: ID! fieldId: ID! value: FieldValue! }
type ItemPayload { projectV2Item: ProjectV2Item }
type Mutation { updateProjectV2ItemFieldValue(input: UpdateItemInput!): ItemPayload }
`);

const none = { hasNextPage: false, hasPreviousPage: false, endCursor: null };
const userG = (login) => ({
  __typename: "User",
  ...user(login),
  projectV2: () => null,
});
function projectG() {
  const P = S.project;
  return {
    __typename: "ProjectV2",
    id: P.id,
    number: P.number,
    title: P.title,
    owner: {
      __typename: "Organization",
      id: `O_${P.owner}`,
      login: P.owner,
      projectV2: () => null,
    },
    field: () => ({
      __typename: "ProjectV2SingleSelectField",
      id: P.field.id,
      options: P.field.options,
    }),
  };
}
function itemG(it) {
  const opt = S.project.field.options.find((o) => o.name === it.lane);
  return {
    id: it.id,
    // REST's number for the item (`PVTI_<n>`), as DevHub's lane write reads it.
    fullDatabaseId: it.id.replace(/^PVTI_/, ""),
    project: projectG(),
    fieldValueByName: () =>
      it.lane === null
        ? null
        : {
            __typename: "ProjectV2ItemFieldSingleSelectValue",
            name: it.lane,
            optionId: opt?.id,
          },
  };
}
function toG(c) {
  if (c === undefined) return null;
  const comments = ({ last, first }) => {
    const list = c.comments.map((m) => ({
      url: `${urlOf(c)}#issuecomment-${String(m.id)}`,
      body: m.body,
      author: userG(m.user),
    }));
    return {
      totalCount: list.length,
      nodes: last ? list.slice(-last) : first ? list.slice(0, first) : list,
    };
  };
  const common = {
    id: c.id,
    number: c.number,
    title: c.title,
    url: urlOf(c),
    updatedAt: c.updated_at,
    repository: { nameWithOwner: c.repo },
    comments,
    assignees: () => ({
      totalCount: c.assignees.length,
      nodes: c.assignees.map(userG),
    }),
    timelineItems: () => ({ pageInfo: none, nodes: [] }),
    projectItems: () => ({
      pageInfo: none,
      nodes: itemOf(c) === undefined ? [] : [itemG(itemOf(c))],
    }),
  };
  if (c.kind === "issue") {
    const closing = Object.values(S.repos[c.repo].pulls).filter((p) =>
      p.closes.includes(c.number),
    );
    return {
      __typename: "Issue",
      ...common,
      state: c.state,
      stateReason: c.stateReason,
      closedByPullRequestsReferences: () => ({
        pageInfo: none,
        nodes: closing.map(toG),
      }),
      blockedBy: () => ({ pageInfo: none, nodes: [] }),
    };
  }
  const rollup =
    c.checks.length === 0
      ? null
      : c.checks.some((k) => k.conclusion === "failure")
        ? "FAILURE"
        : c.checks.some((k) => k.conclusion === null)
          ? "PENDING"
          : "SUCCESS";
  return {
    __typename: "PullRequest",
    ...common,
    state: c.merged ? "MERGED" : c.state,
    isDraft: c.isDraft,
    closingIssuesReferences: () => ({
      pageInfo: none,
      nodes: c.closes.map((n) => toG(find(c.repo, n))),
    }),
    reviewDecision: c.reviewDecision,
    additions: 10,
    deletions: 2,
    baseRefName: c.base.ref,
    headRefName: c.head.ref,
    author: userG(c.author),
    reviewThreads: () => ({
      pageInfo: none,
      nodes: c.reviewThreads.map((t) => ({
        isResolved: t.resolved,
        comments: () => ({
          totalCount: 1,
          nodes: [{ body: t.body, author: userG(t.user) }],
        }),
      })),
    }),
    commits: () => ({
      nodes: [
        {
          commit: {
            oid: c.head.sha,
            statusCheckRollup: rollup === null ? null : { state: rollup },
          },
        },
      ],
    }),
  };
}
const root = {
  viewer: () => userG(S.viewer),
  rateLimit: () => ({
    cost: 1,
    remaining: 4900,
    limit: 5000,
    resetAt: new Date(Date.now() + 3600e3).toISOString(),
  }),
  // DevHub searches what is assigned to the viewer and open.
  search: () => ({
    pageInfo: none,
    nodes: all()
      .filter((c) => open(c) && c.assignees.includes(S.viewer))
      .map(toG),
  }),
  repositoryOwner: ({ login }) =>
    login === S.project.owner
      ? {
          __typename: "Organization",
          id: `O_${login}`,
          login,
          projectV2: ({ number }) =>
            number === S.project.number ? projectG() : null,
        }
      : S.users[login] === undefined
        ? null
        : userG(login),
  resource: ({ url }) => toG(byUrl(url)),
  nodes: ({ ids }) => ids.map((id) => toG(all().find((c) => c.id === id))),
  updateProjectV2ItemFieldValue: ({ input }) => {
    const it = S.project.items.find((i) => i.id === input.itemId);
    const opt = S.project.field.options.find(
      (o) => o.id === input.value.singleSelectOptionId,
    );
    it.lane = opt.name;
    touch(find(it.repo, it.number));
    save();
    log(`GraphQL lane ${it.repo}#${String(it.number)} -> ${opt.name}`);
    return { projectV2Item: itemG(it) };
  },
};

// ---------- REST ----------
function restIssue(c) {
  return {
    id: c.id,
    node_id: c.id,
    number: c.number,
    title: c.title,
    body: c.body,
    state: open(c) ? "open" : "closed",
    html_url: urlOf(c),
    url: `https://api.github.com/repos/${c.repo}/issues/${String(c.number)}`,
    updated_at: c.updated_at,
    created_at: c.created_at,
    assignees: c.assignees.map((login) => ({ login })),
    assignee: c.assignees.length === 0 ? null : { login: c.assignees[0] },
    comments: c.comments.length,
    user: { login: c.author ?? S.viewer },
    repository: { full_name: c.repo },
    ...(c.kind === "pull"
      ? {
          pull_request: {
            url: `https://api.github.com/repos/${c.repo}/pulls/${String(c.number)}`,
            html_url: urlOf(c),
          },
        }
      : {}),
  };
}
function restPull(p) {
  return {
    ...restIssue(p),
    merged: p.merged,
    draft: p.isDraft,
    head: { ref: p.head.ref, sha: p.head.sha },
    base: { ref: p.base.ref },
    mergeable: true,
    mergeable_state: "clean",
  };
}
function restItem(it) {
  const opt = S.project.field.options.find((o) => o.name === it.lane);
  return {
    id: Number(it.id.split("_")[1]),
    node_id: it.id,
    content_type: it.kind === "issue" ? "Issue" : "PullRequest",
    content: restIssue(find(it.repo, it.number)),
    updated_at: it.updated_at,
    created_at: it.updated_at,
    fields: [
      {
        id: 1,
        name: "Status",
        data_type: "single_select",
        value:
          opt === undefined
            ? null
            : { id: opt.id, name: { raw: opt.name, html: opt.name } },
      },
    ],
  };
}

function send(req, res, status, body) {
  const text = JSON.stringify(body);
  const etag = `"${sha(text)}"`;
  const rate = {
    "x-ratelimit-limit": "5000",
    "x-ratelimit-remaining": "4999",
    "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
  };
  if (
    req.method === "GET" &&
    status === 200 &&
    req.headers["if-none-match"] === etag
  ) {
    res.writeHead(304, { etag, ...rate });
    return res.end();
  }
  res.writeHead(status, { "content-type": "application/json", etag, ...rate });
  return res.end(text);
}
async function read(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString();
  return text === "" ? {} : JSON.parse(text);
}

const counts = {};
async function rest(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  let m;
  if (p === "/graphql" && method === "POST") {
    const b = await read(req);
    const result = await graphql({
      schema,
      source: b.query,
      variableValues: b.variables,
      rootValue: root,
    });
    if (result.errors)
      log(
        `GraphQL errors ${JSON.stringify(result.errors.map((e) => e.message))}`,
      );
    return send(req, res, 200, result);
  }
  if (p.startsWith("/_sim/") && method === "POST")
    return control(req, res, p.slice(6), await read(req));
  // `?filter=assigned`: the open issues and pull requests assigned to the viewer.
  if (p === "/issues" && method === "GET")
    return send(
      req,
      res,
      200,
      all()
        .filter((c) => open(c) && c.assignees.includes(S.viewer))
        .map(restIssue),
    );
  if (p === "/notifications" && method === "GET")
    return send(req, res, 200, []);
  if ((m = /^\/(?:orgs|users)\/([^/]+)\/projectsV2\/(\d+)(\/.*)$/.exec(p))) {
    if (m[1] !== S.project.owner || Number(m[2]) !== S.project.number)
      return send(req, res, 404, { message: "Not Found" });
    if (m[3] === "/items" && method === "GET") {
      const mine = (url.searchParams.get("q") ?? "").includes("assignee:@me");
      const items = S.project.items.filter((it) => {
        const c = find(it.repo, it.number);
        return open(c) && (!mine || c.assignees.includes(S.viewer));
      });
      return send(req, res, 200, items.map(restItem));
    }
    if (m[3] === "/fields" && method === "GET") {
      const { id, options } = S.project.field;
      return send(req, res, 200, [
        {
          id: 1,
          node_id: id,
          name: "Status",
          data_type: "single_select",
          options: options.map((o) => ({
            id: o.id,
            name: { raw: o.name, html: o.name },
          })),
        },
      ]);
    }
    const item = /^\/items\/(\d+)$/.exec(m[3]);
    if (item !== null && method === "PATCH") {
      const it = S.project.items.find((i) => i.id === `PVTI_${item[1]}`);
      if (it === undefined)
        return send(req, res, 404, { message: "Not Found" });
      for (const f of (await read(req)).fields ?? []) {
        const opt = S.project.field.options.find(
          (o) => o.id === f.value || o.name === f.value,
        );
        it.lane = opt === undefined ? null : opt.name;
      }
      touch(find(it.repo, it.number));
      save();
      log(`REST lane ${it.repo}#${String(it.number)} -> ${String(it.lane)}`);
      return send(req, res, 200, restItem(it));
    }
  }
  if (
    (m = /^\/repos\/([^/]+\/[^/]+)\/(issues|pulls)\/(\d+)(\/merge)?$/.exec(p))
  ) {
    const c = find(m[1], Number(m[3]));
    if (c === undefined || (m[2] === "pulls" && c.kind !== "pull"))
      return send(req, res, 404, { message: "Not Found" });
    if (m[4] === undefined && method === "GET")
      return send(req, res, 200, m[2] === "pulls" ? restPull(c) : restIssue(c));
    if (m[4] === "/merge" && method === "PUT") {
      merge(c);
      save();
      log(`REST merge ${urlOf(c)}`);
      return send(req, res, 200, { merged: true });
    }
  }
  if ((m = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(p))) {
    if (method === "POST") {
      const b = await read(req);
      const pr = newPull(m[1], b);
      save();
      log(`REST pull ${urlOf(pr)} closes ${JSON.stringify(pr.closes)}`);
      return send(req, res, 201, restPull(pr));
    }
    const head = url.searchParams.get("head");
    const pulls = Object.values(repoOf(m[1]).pulls).filter(
      (x) =>
        head === null || head === x.head.ref || head.endsWith(`:${x.head.ref}`),
    );
    return send(req, res, 200, pulls.map(restPull));
  }
  if (
    (m =
      /^\/repos\/([^/]+\/[^/]+)\/commits\/([^/]+)\/(check-runs|status)$/.exec(
        p,
      ))
  ) {
    const pr = Object.values(repoOf(m[1]).pulls).find(
      (x) => x.head.sha === m[2],
    );
    const checks = pr?.checks ?? [];
    if (m[3] === "check-runs")
      return send(req, res, 200, {
        total_count: checks.length,
        check_runs: checks.map((k, i) => ({
          id: i + 1,
          name: k.name,
          head_sha: m[2],
          status: k.conclusion === null ? "in_progress" : "completed",
          conclusion: k.conclusion,
          html_url: `https://github.com/${m[1]}/runs/${String(i + 1)}`,
        })),
      });
    return send(req, res, 200, {
      state: "pending",
      statuses: [],
      total_count: 0,
      sha: m[2],
    });
  }
  log(`unhandled ${method} ${req.url}`);
  return send(req, res, 404, {
    message: "Not Found (fake GitHub: not something DevHub was seen to ask)",
  });
}

// ---------- control: POST /_sim/<action> with a JSON body ----------
function control(req, res, action, b) {
  const repo = b.repo;
  const content = () => {
    const c = find(repo, b.number);
    if (c === undefined)
      throw new Error(`no ${String(repo)}#${String(b.number)}`);
    return c;
  };
  let out = { ok: true };
  switch (action) {
    case "reset": // { viewer?, owner?, project?, title?, lanes? }
      S = fresh(b);
      break;
    case "issue": // { repo, title, body?, assignees?, lane? }
      out = restIssue(newIssue(repo, b));
      break;
    case "lane": // { repo, number, lane }: puts it on the Project if it is not
      out = restItem(addItem(content(), b.lane));
      touch(content());
      break;
    case "assign": // { repo, number, assignees }
      content().assignees = b.assignees;
      touch(content());
      break;
    case "comment": // { repo, number, user, body }
      content().comments.push({
        id: ++S.seq,
        user: user(b.user).login,
        body: b.body,
        created_at: now(),
      });
      touch(content());
      break;
    case "thread": // { repo, number, user, body }: an unresolved review thread, changes requested
      content().reviewThreads.push({
        resolved: false,
        user: user(b.user).login,
        body: b.body,
      });
      content().reviewDecision = "CHANGES_REQUESTED";
      touch(content());
      break;
    case "resolve": // { repo, number }: every thread resolved
      for (const t of content().reviewThreads) t.resolved = true;
      touch(content());
      break;
    case "push": // { repo, number }: a new head commit, its checks not run yet
      content().head.sha = sha(`${String(Date.now())}${String(Math.random())}`);
      content().checks = [];
      touch(content());
      out = { sha: content().head.sha };
      break;
    case "state":
      out = S;
      break;
    case "counts": // requests served, by method and path shape
      out = counts;
      break;
    default:
      return send(req, res, 404, { message: `no control action ${action}` });
  }
  save();
  log(`control ${action} ${JSON.stringify(b)}`);
  return send(req, res, 200, out);
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://fake");
    const key = `${req.method} ${url.pathname.replace(/\d+/g, "N")}`;
    counts[key] = (counts[key] ?? 0) + 1;
    rest(req, res, url).catch((e) => {
      log(`error ${req.method} ${req.url}: ${e.stack}`);
      send(req, res, 500, { message: String(e) });
    });
  })
  .listen(PORT, "127.0.0.1", () => log(`listening on ${String(PORT)}`));
