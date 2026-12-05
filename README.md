# Service Hub

Service Hub is a standard way for a coding agent to install always-on personal
apps on a Mac, with a local registry and health dashboard.

A Mac that collects small background tools (a notes server, a local dashboard,
a bot, an internal API) usually ends up with hand-written `launchd` plists,
colliding ports, hardcoded `/Users/…` paths, and no way to tell whether any of
it still works after a reboot. With Service Hub you point a coding agent
(Claude Code or Codex) at an app's repo and say "get this running." The agent
gets a strict target to aim for, `service-hub check` proves it got there, and
one page shows everything that's running. `launchd` still runs the apps;
Service Hub records, checks and shows them.

- **The agent** (the shipped `register-service` skill) reads the app, gets it
  working, registers it for a port, writes its LaunchAgent, and runs
  `service-hub check` until it passes. It fixes ordinary problems itself and
  reports what it changed.
- **The CLI** keeps the registry (`register` assigns ports and writes entries
  atomically) and checks installations (`check` compares the registry, the
  LaunchAgent, launchd, the port and the health route).
- **The hub** (`service-hub serve`) reads the registry, health-checks every
  service over localhost, and serves a dashboard at `http://127.0.0.1:9100`. It
  observes; it never starts or stops your apps.

Supervision uses launchd, so installing apps is macOS-only. The dashboard and
registry are plain Node. MIT licensed. Why it's split this way:
[DESIGN.md](DESIGN.md).

## Quickstart

You need:

- a Mac with [Homebrew](https://brew.sh) (or Node 22+ if installing via npm);
- Claude Code or Codex: the installer is a skill that one of them runs;
- Bun, only for the bundled example;
- an administrator password, only to set up `.test` names (Local domains).

### Install with Homebrew (recommended)

```bash
brew install heyalchang/tap/service-hub
service-hub service install    # starts the hub LaunchAgent and links skills into ~/.claude/skills & ~/.codex/skills
```

`service-hub service install` symlinks the bundled skills (`register-service`, `setup-caddy`) into `~/.claude/skills` and/or `~/.codex/skills` for whichever agent home directories exist (without overwriting any existing custom skills; pass `--no-skills` to skip). Symlinking from `$(brew --prefix service-hub)/share/service-hub/skills/` means future `brew upgrade service-hub` runs update them automatically.

Optional: for local `.test` domains (including `http://hub.test`), run `/setup-caddy` in Claude Code or Codex (one-time setup; see [Local domains](#local-domains)).

### Or install with npm

If you prefer npm (requires Node 22+ and `git` able to read this repository):

```bash
npm install --global github:heyalchang/service-hub   # or: npm install --global ./heyalchang-service-hub-<version>.tgz
service-hub service install                          # the hub, as a LaunchAgent
mkdir -p ~/.claude/skills                            # or ~/.codex/skills
cp -R "$(npm root -g)/@heyalchang/service-hub/skills/"* ~/.claude/skills/
```

(If using the nodejs.org installer where `/usr/local` is root-owned, set `npm config set prefix ~/.local` and add `~/.local/bin` to `PATH` first. From a local clone, pack with `npm pack` instead of `npm install --global .`; see [DEPLOY.md](DEPLOY.md#install-from-a-checkout).)

### Try the bundled example

Try it on the bundled example, a small [Bun](https://bun.sh) app (install Bun first if you don't have it: `curl -fsSL https://bun.sh/install | bash`, installed at `~/.bun/bin/bun`). Copy it somewhere permanent first; the package directory is replaced on every reinstall:

```bash
mkdir -p ~/apps
cp -R "$(brew --prefix service-hub)/share/service-hub/examples/counter" ~/apps/counter
# (If installed via npm: cp -R "$(npm root -g)/@heyalchang/service-hub/examples/counter" ~/apps/counter)
```

Then ask your agent to register `~/apps/counter` with the `register-service` skill. Open `http://127.0.0.1:9100` to see it.

## What an installation leaves behind

For an application with id `<key>`:

| What | Where |
| --- | --- |
| Registry entry (name, port, health route, path) | `~/.config/service-hub/registry.json` |
| LaunchAgent | `~/Library/LaunchAgents/com.<user>.<key>.plist` |
| stdout / stderr | `~/Library/Logs/service-hub/<key>/server.stdout.log`, `server.stderr.log` |

Nothing machine-specific goes into the app's repo: no plist, no logs, no
absolute paths. How to run the app (its start command, the port it reads, its
health route, any build step) belongs in the app's own README, where anyone can
read it, whether or not they use Service Hub.

The agent can still change the application it installs. It reports each change
and doesn't commit: a dependency or build fix, a cheap health route when there
is none, and the port the app falls back to when `PORT` is unset (Ports, below).

### The LaunchAgent

A real file (not a symlink into a repo), one per application. The template is
[`skills/register-service/LaunchAgent.plist`](skills/register-service/LaunchAgent.plist);
it travels with the skill, so the agent writes from the same file you would:

- **The first program argument is the absolute path of the runtime the app
  needs**: not a version-manager shim, and for Homebrew a formula's `opt` path
  (`/opt/homebrew/opt/node@24/bin/node`) rather than `/opt/homebrew/bin/node`,
  which moves when another formula is linked. Other arguments are relative to
  `WorkingDirectory`. A wrapper script in the repo (`./run.sh`) is fine; it
  should `exec` the server so it stays in the foreground.
- **`PORT` is the registry's port.** An app that takes its port another way gets
  it from a flag in the arguments or its wrapper.
- **The environment is only what's listed.** launchd passes nothing from your
  shell. How an app gets its secrets is left to the app on purpose (a file it
  loads, the keychain, its own wrapper): Service Hub has no mechanism for it,
  and the agent reports a secret the service needs rather than choosing where
  it lives.

To install it by hand (the agent does the same):

```bash
mkdir -p ~/Library/Logs/service-hub/counter
plutil -lint ~/Library/LaunchAgents/com.you.counter.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.you.counter.plist
service-hub check counter
```

To replace one, work in a directory outside `~/Library/LaunchAgents`: write and
lint the new plist in it, and copy the original into it as well. A spare
`.plist` left in LaunchAgents loads at the next login as a second job. Then
`launchctl bootout gui/$(id -u)/com.you.counter`, wait until `launchctl print`
can't find it, move the new file into place and bootstrap it. If it fails,
bootout and wait again, restore the original exactly (file or symlink), and
bootstrap that.

### Ports

`register` gives a new service the first free port in the registry range
(default 9100–9199): no other entry holds it or its last two digits, it isn't the
hub's port, and nothing is listening on it. An explicit `--port` is checked
against the registry and the hub's port but not for listeners, so it can record a
job that is already running. An existing entry keeps its port unless `--port`
moves it.

The last two digits belong to one application, across three ports. With the
default range:

| Port | What runs there |
| --- | --- |
| 91xx | the installed service: the registry's port, `PORT` in its LaunchAgent |
| 81xx | the same app run by hand from its checkout: its fallback when `PORT` is unset |
| 71xx | its separate dev frontend, if it has one |

A copy you run while developing then never lands on the installed one, and a
port tells you whose it is. It is also why two entries can't share their last
two digits: an entry on 8130 blocks 9130, whose dev copy would want 8130.

An app whose fallback is something else (3000, say) gets it set once, by the
agent, to the 81xx that matches the port it was given; the agent reports the
edit for you to commit. From then on that fallback is the app's port
preference: on another Mac the agent asks for the matching 91xx, and never
rewrites the fallback to suit a machine. With a range other than the default,
the agent leaves fallbacks alone.

## Commands

### The hub

```bash
service-hub service install      # generate and start io.github.heyalchang.service-hub, and link bundled skills (--no-skills to skip)
service-hub service status
service-hub service plist        # print the plist without installing it
service-hub service uninstall    # remove the hub's LaunchAgent; the registry is untouched
service-hub serve                # run the dashboard in the foreground
```

`service install` refuses while something else holds the hub's port. If its
plist is unchanged it does nothing; a plist that differs is replaced only with
`--replace`.

### Applications

```bash
service-hub register --id <key> --name <name> --path <dir> --health <route> [--port N] [--json]
service-hub check [<key>] [--json]
service-hub unregister --id <key>
```

- **`register`** creates or updates one registry entry and prints its port. A new
  service needs `--name`, `--path` and `--health`. An existing entry changes only
  in the fields passed (`--name`, `--path`, `--health`, `--port`,
  `--description`, `--url`, `--category`, `--label`); everything else in it,
  including fields other tools added, stays. Repeating a command changes
  nothing. `--json` prints `{id, created, changed, entry}`, where `entry` is what
  was saved. Registering doesn't install anything; the entry is provisional
  until `check` passes.
- **`check`** reads what is installed and says whether it agrees. It changes
  nothing and exits 1 if anything fails, printing the job's recent stderr;
  non-fatal convention issues report `warn` and still exit 0. Per service it
  checks:
  - the registry entry: no port or suffix conflict, the recorded path exists;
  - the plist in `~/Library/LaunchAgents`: lints, is the file launchd loaded, and
    starts at login (`RunAtLoad`, `KeepAlive` true, or a `SuccessfulExit` condition);
  - the program: exists, isn't a version-manager shim or a moving Homebrew link;
    `PORT` matches the registry; the working directory exists; stderr is captured;
  - launchd: the job is running;
  - the port: held by this job, possibly as a child of a wrapper;
  - health: 2xx within fifteen seconds, redirects not followed (the hub's rule too).

  The job is the entry's `label`, else `com.<user>.<key>`. A required check that can't run fails (an entry
  without a health route, say). It's a point-in-time look, and it doesn't check
  where logs go. Without `<key>` it checks every entry and shows only what needs
  attention. After editing a plist, reload it (`bootout`, then `bootstrap`):
  `kickstart -k` doesn't re-read the file, and until the reload `check` reports
  "launchd loaded <label> from <old path>".
- **`unregister`** deletes the registry entry and nothing else. Run alone it
  leaves the job loading at every login on a port the registry now treats as
  free. To take a service out, ask the agent for `register-service --remove
  <key>`: it boots the job out, moves its plist into the logs directory, removes
  a `.test` domain, and unregisters last.

Things that don't run as daemons (CLIs, libraries, dev servers) can be listed
too:

```bash
service-hub register --project --id notes --name "Notes" --description "…" --path ~/code/notes
```

### Agent skills

The skills ship in the package's `skills/` directory: copy them (Quickstart)
into `~/.claude/skills` or `~/.codex/skills`, or symlink them there so a later
`npm install --global` updates them too. `setup-caddy` is optional; see Local
domains.

Machine-specific steps for the agent (an inventory doc to update, a webhook to
notify, your existing Caddyfile's location) go in `register-service.local.md`
beside your config file. The skill reads it first; start from
`examples/register-service.local.md.example`.

## Upgrading

The registry, config and LaunchAgents live outside the package, so they survive.

### Homebrew

```bash
brew upgrade service-hub
launchctl kickstart -k gui/$(id -u)/io.github.heyalchang.service-hub   # the hub runs the new code
```

If you symlinked the skills from `$(brew --prefix service-hub)/share/service-hub/skills/`, they're already current. If the Node runtime changed, compare `service-hub service plist` with the installed plist and run `service-hub service install --replace` instead of the kickstart. Then `service-hub check`.

### npm

```bash
npm install --global github:heyalchang/service-hub   # or ./heyalchang-service-hub-<version>.tgz
launchctl kickstart -k gui/$(id -u)/io.github.heyalchang.service-hub   # the hub runs the new code
rm -rf ~/.claude/skills/register-service ~/.claude/skills/setup-caddy   # or ~/.codex/skills
cp -R "$(npm root -g)/@heyalchang/service-hub/skills/"* ~/.claude/skills/
```

`service install` alone won't restart the hub when its plist hasn't changed. If the Node runtime or install prefix changed, run `service-hub service install --replace` instead of the kickstart. Then `service-hub check`.

## Uninstalling

Take the services out first, while the registry still names them: ask the agent
for `register-service --remove <key>`, once per service. Then:

```bash
service-hub service uninstall                    # stop the hub and delete its LaunchAgent
brew uninstall service-hub                       # or: npm uninstall --global @heyalchang/service-hub
rm -r ~/.claude/skills/register-service ~/.claude/skills/setup-caddy   # or ~/.codex/skills
```

What remains is data, yours to keep or delete:

| What | Where |
| --- | --- |
| Config, registry, local instructions, the Caddyfile | `~/.config/service-hub/` |
| The hub's heartbeat log | `~/.local/state/service-hub/` |
| Logs, and the plists of removed services | `~/Library/Logs/service-hub/` |

If you set up `.test` names, that is two more jobs and a resolver file, and
removing them needs sudo: the `setup-caddy` skill's step 9 lists them.

## Configuration

Settings live in one file, `~/.config/service-hub/config.json` (or the file named
by `SERVICE_HUB_CONFIG`). `config.example.json` is a template;
`service-hub config show` prints the resolved settings, with the webhook key
masked.

```json
{
  "host": "127.0.0.1",
  "port": 9100,
  "registryPath": "registry.json",
  "notesPath": "~/notes.md",
  "stateDir": "~/.local/state/service-hub",
  "notifySkipKeys": []
}
```

Relative paths resolve from the config file's directory. `notesPath`, if set, is
rendered below the service list. `service install` writes the resolved settings
to the config file if it doesn't exist yet, so the LaunchAgent never depends on
your shell's environment.

## The registry

```json
{
  "range": [9100, 9199],
  "services": {
    "counter": { "name": "Counter", "port": 9101, "health": "/health", "path": "/Users/you/apps/counter" }
  },
  "projects": {
    "notes": { "name": "Notes", "description": "A non-daemon project", "url": "http://notes.test/" }
  }
}
```

- A **service** needs `name` and `port`. Optional fields: `description`, `health`
  (default `/health`), `category`, `url` (default `http://localhost:<port>/`),
  `path`, and `label`: the launchd job running it, when that isn't
  `com.<user>.<key>`.
- A **project** needs `name`. It is shown when it has a `port` or `url`, or with
  `?show=all`.

`register` preserves fields it doesn't know, so other tools can add their own.
Writes are atomic, but two `register` runs at the same moment aren't serialized:
the later write wins. A missing registry is an empty one. An unreadable one is
an error on the dashboard and in selftest.

## The hub's own view

The hub polls once when it starts and then every five minutes. A service
registered since the last poll shows as pending until the next one, and a
service that was still starting when the hub polled shows down until then.
`service-hub check <key>` looks right away.

`GET /api/status` is the latest poll for each registered service; one not polled
yet is listed with `pending: true` and no `up`. An unreadable registry is a 503
with `registryError`. `GET /api/selftest` checks the registry and
every service live, returning 503 (with details) if anything fails, so read it
without `curl -f`. To prove one installation, use `service-hub check <key>`.
Up/down durations reset when the hub restarts.

## Notifications

When a service goes from up to down, the hub POSTs once to a webhook. Recoveries
and the first poll after a restart don't notify. Configure it in the config file:

```json
{
  "webhookUrl": "https://example.test/hook",
  "webhookSenderKey": "<sender key>",
  "notifySkipKeys": ["key-to-ignore"]
}
```

The sender key is sent only as `Authorization: Bearer <key>`. The body is JSON:
`id`, `name`, `port`, `from` (`"up"`), `to` (`"down"`), `ts`, plus `health` and
`detail` when known. A failed POST is logged once and never affects the
dashboard. After editing the config:

```bash
launchctl kickstart -k gui/$(id -u)/io.github.heyalchang.service-hub
```

## Local domains

Services work at `http://localhost:<port>/`. For `http://<key>.test` names (and
`http://hub.test/` for the dashboard), the `setup-caddy` skill sets things up
once. That needs Homebrew and sudo: Caddy as a root LaunchDaemon on
127.0.0.1:80, and a small dnsmasq with `/etc/resolver/test`, so every `.test`
name resolves to this Mac. After that no name needs sudo: `register-service`
adds a service's block to the Caddyfile and reloads Caddy as you, and
`register-service --remove` takes it out again. An existing proxy you manage
yourself is left alone; point it at `127.0.0.1:<port>` and record the URL with
`register … --url`.

## More

- [DESIGN.md](DESIGN.md): why the hub, the CLI and the agent are separate.
- [DEPLOY.md](DEPLOY.md): installing from a local checkout, updating an installed hub, and notes for maintainers.
- [CHANGELOG.md](CHANGELOG.md).
