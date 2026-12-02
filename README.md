# GitHub Fred (`bb-plugin-github-fred`)

GitHub issues and pull requests inside BB, with one-click agent dispatch.

Fred's standalone fork of BB's GitHub plugin. Its plugin id, panel route, CLI
command, and browser storage key use `github-fred`, so it can run alongside the
built-in `github` plugin.

Install the fork from GitHub:

```sh
bb plugin install https://github.com/frrad/bb-plugin-github
```

## What it does

- **Sidebar panel** (GitHub logo, full width): a stack of named searches across
  every tracked repo, with a Repo column in each list. Each search has its own Issues/Pull requests dropdown and filter.
  Use **Add search**, edit its name, collapse it with the chevron, reorder it with
  the up/down arrows, or remove it with the trash button. Names, filters, search
  types, order, and collapsed state are remembered in this browser. Your
  previous single search becomes the first section automatically. Clicking a row
  does not open a detail view; use the row's GitHub link. Issue searches include
  a New issue form.
  The Status column shows draft PRs in gray; published PRs show Open, while merged
  and closed PRs retain those statuses. Drafts still match `is:open` searches.
  Click a column header to cycle ascending, descending, and original order.
  PR tables include an Approval column: a green check for approved, a red X
  for changes requested, a clock for review required, and a dash when GitHub
  reports no decision. Hover an icon for its label.
  Drag the divider at a header's right edge to resize that column; double-click
  it to reset its width. Focus a divider and use the arrow keys to resize with
  the keyboard. Sorting and widths are saved separately for each search.
- **Commenter filter**: use `commenter:@me` (or a username), including exclusions
  such as `-commenter:octocat`. For example, `is:open commenter:@me -author:@me`
  finds open items you commented on but did not author. This uses GitHub conversation
  comments, not inline review comments, within the synced repository/item limits.
  Refresh after commenting to update the cached results; no separate follow list is stored.
- **Per-item notes**: expand the arrow beside an issue or PR title to edit notes.
  Notes autosave on the BB server and are available from any device connected to
  it, shared across searches for the same item. A small dot marks items with notes.
  Existing browser notes migrate automatically when that browser opens the panel.
  If a server note already differs, the browser copy is preserved and can be
  appended explicitly. Conflicting edits from different devices require choosing
  which version to keep. Notes are separate from GitHub comments; personal note
  contents live in the plugin's server database, outside this repository.
- **Slack references**: the expanded row includes a Slack thread link field.
  Save a message permalink, open it in Slack, or remove it. Links are saved on
  the BB server and available across devices. This link-only feature requires no
  Slack token and does not load message contents inline.
- **Send agent / Review with agent**: spawns a BB worker thread on the issue
  (or a review thread on the PR) in the repo's BB project. The issue/PR then
  shows a ⚡ pill linking to the thread. PR rows also discover existing visible,
  non-archived threads through BB's current environment/branch → PR association.
  Shared environments are queried once in batches of up to 200; hovering a bolt
  shows the thread title. Native associations take precedence over outdated
  explicit PR links, with explicit links retained as a fallback. The open panel
  rechecks links about every 30 seconds and after thread lifecycle changes.
  Issue links continue to come from Start actions.
- **Thread PR summary**: a linked thread shows its PR title, clickable Slack
  badge, and private note in the free space to the left of the transcript.
  It appears only when at least 220 px fits with padding, without moving the
  conversation. Narrow views and ambiguous split panes hide it. Notes are editable
  with autosave and conflict handling, sharing the board's saved data along with
  Slack references. Repository transfers resolve to the board's existing item
  identity. The summary uses cached board metadata without fetching full PR details
  from GitHub. Recent thread associations persist for five minutes in this window's
  session storage, so revisits render without waiting for background validation.
  First visits start resolving alongside the transcript.
- **Homepage section**: recent open issues with the same Send agent buttons.
- **Mentions**: `@` or `#` in any composer completes GitHub issues and PRs; the
  selected item's title/body/state is attached as agent context at send time.
- **`bb github-fred` CLI**: `repos`, `issues [repo]`, `prs [repo]`, `sync` — also
  discoverable by agents through the plugin-commands skill. Each command takes
  `--json` (`{"ok":true,…}` on success, `{"ok":false,"error":{…}}` on failure)
  and `--help`, which prints its arguments and options and exits 0.

## Auth

Uses the GitHub CLI. If `gh auth status` passes, the plugin works; otherwise
it reports needs-configuration. No tokens are stored by the plugin.

## Which repos are tracked

- Every BB project source whose checkout has a GitHub `origin` remote
  (repo → project mapping is also how spawn picks the project).
- Plus the `extraRepos` setting: comma-separated `owner/repo` list. Entries that
  are not `owner/repo` — a `owner/*` wildcard, a bare owner, a typo — are not
  tracked; `bb github-fred repos` names them on stderr and the plugin log warns once
  per distinct set. Wildcards are not supported.
- `defaultProject` setting: where threads spawn for repos with no project.

```
bb plugin config github-fred set extraRepos "owner/repo, owner/other"
bb plugin reload github-fred
```

A background service refreshes immediately on startup, then waits 15 minutes
after each completed sync. Each tracked repository uses one bounded `gh api graphql`
request per sweep, plus overflow pages for open PRs, comments and reviews, using the existing GitHub CLI authentication. Two repositories
are fetched concurrently, respecting BB's GitHub process limit. Refresh requests
share an active sweep, and the refresh button shows completed/total repositories
and any failed repository count. Failed repositories keep their cached rows. It fetches
100 open and 50 closed issues, plus all open and 30 closed or merged PRs,
ordered by creation time descending. Labels and assignees are each limited to
100 per item, matching the previous list commands. Repositories with Issues
disabled still sync PRs. Failed or incomplete repository responses retain that
repository’s cached rows.

Batching reduces list-fetch process invocations from four to one per repository
(75%). This does not measure GraphQL rate-limit point savings.
Background data may take 15 minutes plus sync time to refresh. Opening the panel
starts a background GitHub sync only if the last successful sync is at least ten
minutes old (or no sync time is known). While this app window stays open, previously
loaded rows, repository status, and thread links are kept in memory so returning
to the page shows cached results immediately. Reads revalidate in the background;
failed reads retain the previous results.

The existing Refresh button, the `refresh` RPC, or `bb github-fred sync` always
starts a sync immediately, regardless of data age. The button spins until the
GitHub sync and list revalidation finish; this can take longer than showing cached rows because it queries each
tracked repository. Automatic and manual page refreshes share in-flight work.

Transient authentication failures and failures across all repositories retain
the existing retry backoff: 30 seconds, doubling to a five-minute cap, reset
after a successful sync. Partial repository failures use the normal interval.
The interval is internal policy; there is no polling setting.

## Development

Requires Node.js 22 or newer and npm. No BB monorepo checkout is needed.

```sh
npm ci
npm run build
npm run typecheck
npm test
```

The pinned `bb-app` development dependency supplies the `bb` build CLI, so the
build does not need a running BB server or a global BB installation. Build output
is generated in `dist/`. Runtime libraries needed for a Git install are declared
in `dependencies`; development dependencies supply types, tests, and the CLI. The SDK is a runtime
dependency because the backend bundles its process and host helpers.

UI components are vendored under `components/ui/` and `lib/` from BB's
MIT-licensed registry, pinned in `components.json` to `desktop-v0.48.1`. The public
SDK is pinned to `0.6.104`. To add UI components, use
`npx shadcn add @bb/<component>`, then run `npm install`.

When updating BB/SDK versions, update the pinned CLI, SDK, engine range, and
registry tag together. In BB 0.48.1, `bb plugin types` recommends moving the SDK
into `devDependencies`. Keep it in `dependencies` here: the backend imports
`@get-bb/plugin-sdk/process` and `@get-bb/plugin-sdk/host`, which the build bundles
from the installed SDK. Git installs omit development dependencies.

For live development in BB:

```sh
bb plugin install .
bb plugin dev
```

This fork was split from `get-bb/bb`'s `plugins/github` at upstream commit
`55135d1e50`, retaining its history and MIT license.
