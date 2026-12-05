---
name: register-service
description: Install a local application as a persistent, verified service with a registry port, a LaunchAgent and a passing service-hub check, or record a project in Service Hub; with --remove, take out a service or project registered this way.
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
---

# Register Service

Get the application working on this Mac, make it start at login, and prove it
with `service-hub check`. Leave a registry entry, a LaunchAgent and readable logs.

Fix ordinary problems yourself: dependencies, builds, startup and configuration
errors. A missing prerequisite that installs without `sudo` (a package, a
per-user runtime, an open-source tool, a venv) is yours to install, even when
the user didn't mention it; report it. Anything needing `sudo` or changing a
machine-wide default is an ask. Tokens, logins, paid apps and decisions are the
user's: report what's missing and what it disables, and ask when it blocks the
service itself. Report changes to the checkout; don't commit or push unless asked.

**Services** run persistently with a port and a health route. **Projects** are
listed but not run: CLIs, libraries, dev-only servers.

## Arguments

`$ARGUMENTS`: `[--project] <key> <app-path> [port]`, or `--remove <key>`

- `key`: registry id and LaunchAgent label suffix: lowercase letters, digits,
  `.`, `_`, `-`, starting with a letter or digit.
- `app-path`: the application's directory, not always the repo root.
- `port`: a requested port; otherwise registration assigns one.
- `--project`: record a project only.
- `--remove`: take the service or project out; see "Remove".

Without `--project`, an app with a server is a service, anything else a project.
Below, `APP`, `KEY`, `NAME` and `HEALTH` are the app directory, key, display name
and health route.

## Read the machine

1. If `service-hub` isn't on PATH, ask whether to install Service Hub. Never
   write the registry by hand.
2. `service-hub config show`, then read the registry at `registryPath` (a missing
   registry is empty). If
   `register-service.local.md` exists beside `configPath`, read it and apply it
   at the matching steps.
3. `service-hub service status` names the hub's job; `launchctl print
   "gui/$(id -u)/<label>"` shows whether it runs. Not installed: ask before
   `service-hub service install`. Stopped: read its logs, fix, reinstall. The hub
   is never registered as an application.

## Project mode

1. From the README and package metadata take a name, one-line description and
   category (`tools`, `apps`, `infrastructure`; default `tools`). A dev port or URL
   must not collide with a listener or registry port.
2. `service-hub register --project --id "$KEY" --name "$NAME" --description "…" --path "$APP" [--category …] [--port …] [--url …]`.
   For an existing entry pass only what changes.
3. Apply local instructions; `service-hub check "$KEY"` must pass.

## Service mode

### 1. Read the app

From its README, agent notes and deploy docs: runtime, foreground start command,
how it reads its port, health route, build steps. One repo can hold several
services: each gets its own key, port and job, with the same `--path`. Plists or
install scripts a repo ships from another Mac are not used or edited; report them.
If asked to set it up like service X, read X's registry entry and plist.

### 2. Look for an existing installation

`service-hub check "$KEY"`, `lsof -nP -iTCP -sTCP:LISTEN`, and any plist in
`~/Library/LaunchAgents` that runs this app under another label. Keep a working
installation: register its actual port, and `--label` for another label; skip
steps 5–6. If `check` warns that its plist is a symlink, confirm the file it
points to still matches the loaded job (`launchctl print`: arguments, working
directory, environment), then replace the link with a byte-identical copy and
reload (step 6); don't re-template it. Report what it does that a new
installation wouldn't (a secret in the plist, logs elsewhere, no `HOME`/`PATH`).
Replace it only when asked.

### 3. Check the health route

Read the handler and the helpers it calls; imports alone prove nothing. It must
answer 2xx within fifteen seconds, cheaply, with no LLM or external API calls: the hub
polls it every five minutes, forever. Add or fix a cheap route if needed.

### 4. Ports

The app's preference is its fallback when `PORT` is unset. With the default
range, an 81xx fallback means it prefers 91xx (same last two digits); a separate
dev frontend uses 71xx.

```sh
service-hub register --id "$KEY" --name "$NAME" --path "$APP" --health "$HEALTH" \
  --description "One line from the README" [--port 91xx] --json
```

- **Retained installation (step 2) without an entry:** pass the port its job
  actually runs on, whatever its fallback says.
- **New installation with an 81xx fallback:** pass `--port 91xx` if no registry
  entry holds it and `lsof -nP -iTCP:91xx -sTCP:LISTEN` shows nothing
  (registration doesn't probe listeners for an explicit port). Taken: register
  without `--port` and report the mismatch. If the registry's `range` isn't
  the default, omit `--port` and let it allocate.
- **New installation without a preference:** omit `--port`; it gets the first
  free port.
- **Existing entry:** don't pass `--port` unless the user asked to move it;
  moving it pulls the registry out from under the running job. Pass only what
  changes.

Read `entry.port` as `APP_PORT`, and note `created` (for "If blocked"). The
entry is provisional until `check` passes.

Wire it: Node and Bun read `process.env.PORT`; Python must read `PORT` from the
environment and pass it to the server (uvicorn doesn't read it). With the
default range, if the app has no 81xx fallback (3000, 8080, the installed port
itself), set it once to the 81xx port matching `APP_PORT` and report it for
commit; never rewrite an existing 81xx fallback to match this machine. With
another range, leave the fallback as it is. Prefer an existing setting over a source edit
and change only this app. Confirm the dev and frontend ports are free (`lsof`)
and not held in the registry; if another app holds one, leave it alone and
report it. Update clients that should reach the installed copy.

### 5. Build and run it plain

Install dependencies, run builds, and confirm the built entry exists. Find the
absolute path of the runtime the app requires (`.nvmrc`, `engines`,
`.python-version`, README): `node -p process.execPath`, `bun -e
'console.log(process.execPath)'`, `python3 -c 'import sys;
print(sys.executable)'`. For Homebrew use the formula's `opt` path, never
`/opt/homebrew/bin/…` or a version-manager shim. Missing runtime: install it per
user and report it; a system installer needs `sudo`, so ask.

Run it from `APP` with that runtime and `PORT="$APP_PORT"`, without shell-only
variables, and poll for up to 30 seconds:

```sh
curl -sS --max-time 15 -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$APP_PORT$HEALTH"
```

Require 200–299; a redirect isn't health. Exercise the app's real job too. Then
stop the process you started, and only that one.

### 6. Write and load the LaunchAgent

`LABEL="com.$(whoami | tr '[:upper:]' '[:lower:]').$KEY"` (lowercase is what
`check` expects). Fill in `LaunchAgent.plist` from this skill's directory. A new
install writes it to `~/Library/LaunchAgents/$LABEL.plist`; if anything is
already at that path (file or symlink), don't write there: follow "Replacing a
plist" below.

- `ProgramArguments`: absolute runtime path, then arguments (relative to
  `WorkingDirectory`). A repo wrapper is fine if it `exec`s the server; then the
  program is its shebang interpreter and `PATH` must let it find what it calls.
  `check` doesn't look inside wrappers.
- `WorkingDirectory` `APP`; `EnvironmentVariables` `PORT`, `HOME`, a `PATH` led by
  the runtime's directory, and only variables the app needs. Secrets are read at
  runtime, never written here. How the app reads them is its own choice, by
  design: if it has no way that works under launchd, report that and let the
  user decide.
- `RunAtLoad` true; `KeepAlive` true unless the app manages its own lifecycle.
- Logs: `~/Library/Logs/service-hub/$KEY/server.stdout.log` and `server.stderr.log`.

Load a new install:

```sh
mkdir -p ~/Library/Logs/service-hub/"$KEY"
plutil -lint ~/Library/LaunchAgents/$LABEL.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/$LABEL.plist
```

Replacing a plist: work in a directory outside `~/Library/LaunchAgents`. Write
and lint the new one in it, and save the original in it as well (as a file, or
note its symlink target). A spare `.plist` left in LaunchAgents loads as a
second job at login. Then `launchctl
bootout "gui/$(id -u)/$LABEL"`, wait until `launchctl print` can't find it, move
the new file into place and bootstrap. If it fails: bootout and wait again,
restore the original entry exactly (file or symlink), and bootstrap it.
`kickstart -k` restarts the loaded definition without re-reading the file, so a
plist edit needs bootout and bootstrap; until then `check` reports "launchd
loaded <label> from <old path>".

Never add the plist, secrets or machine paths to tracked files.

### 7. Local domain, optional

A `.test` name needs the `setup-caddy` setup; add it with that skill's "Add a
domain for one service" (or what local instructions say). Adding a name needs
no `sudo`; the one-time setup does, and Homebrew, so it is an ask.
When `http://<key>.test$HEALTH` answers 2xx, record it with
`service-hub register --id "$KEY" --url http://<key>.test/`. Another proxy, or a
declined setup: leave proxies alone and say why.

### 8. Local instructions and check

Run the local file's service actions, then `service-hub check "$KEY"`. Fix every
`FAIL` and rerun; a slow starter can fail its first seconds, so allow a minute.
A `warn` is a convention this installation doesn't follow: fix it or report why.
Registration is complete only when `check` passes.

## Verification

`check` proves the mechanics. Confirm these yourself:

- [ ] The health handler and its helpers make no LLM or external API calls.
- [ ] `PORT` reaches the server; dev and frontend ports don't collide, and with the default range follow the suffix (or a reported exception).
- [ ] The plist's runtime is the one the app requires.
- [ ] The app does its job, not only its health route.
- [ ] This launch's stderr shows no crash, traceback or restart loop (framework warnings are fine).
- [ ] No plist, secrets or machine paths were added to tracked files.
- [ ] Local extra checks pass.

## If blocked

Report the failing step and what's missing. Remove only what this run created,
with the "Remove" steps: boot out and delete a new plist, `service-hub
unregister --id "$KEY"` for a new entry. Restore anything replaced from its
saved copy. Never remove a retained installation or entry.

## Remove

`--remove <key>` reverses a registration, whole or partial. Every step is "if
present", so a second run finishes what the first left. The registry entry goes
last: until then it names what remains.

1. Read: the entry (section, `port`, `label`, `url`); the job, `LABEL` =
   `entry.label`, else `com.<user>.<key>`; `launchctl print
   "gui/$(id -u)/$LABEL"` (its pid, and the path it was loaded from); the plist
   at `~/Library/LaunchAgents/$LABEL.plist` (file or symlink); `lsof -nP
   -iTCP:$PORT -sTCP:LISTEN`; a Caddy block for the key. No entry:
   look in `~/Library/LaunchAgents` for a plist whose label, log path or working
   directory names the key, and take `PORT` from it; none does, ask the user for
   the label. The hub's label, or one
   another entry also uses: stop, and report it. Nothing found: nothing to
   remove; say so.
2. If the job is loaded, `launchctl bootout "gui/$(id -u)/$LABEL"`, and wait until
   `launchctl print` can't find it. Don't kill the process first: `KeepAlive` restarts it.
3. Nothing may still hold the port. The job's old pid or a child of it: kill it.
   Anything else: leave it and report it.
4. Move the plist to `~/Library/Logs/service-hub/$KEY/$LABEL.plist` (create the
   directory); a plist left
   in LaunchAgents loads again at login. A symlink is removed as a link and its
   target named, not touched. A job loaded from elsewhere: report that path.
5. A domain: follow `setup-caddy`'s "Remove a domain for one service" (or what
   local instructions say). It needs no `sudo`. Failed, or a block it leaves
   alone: stop here and report the leftover block. The entry stays: it holds
   the port the old name still proxies to, and a rerun finishes from it.
6. Run the local file's `## Remove` actions; one fails: stop and report, the
   entry stays. Without that section, report which of its registration actions
   weren't reversed.
7. With an entry, `service-hub unregister --id "$KEY"`.
8. Confirm: `launchctl print` can't find the job, no plist at the LaunchAgents
   path, nothing listens on the port, and `service-hub check "$KEY"` says the key
   isn't in the registry (it exits 1 saying so).

A project is steps 1, 6, 7 and 8. A retained installation comes out the same way
when the user asks; its own log location stays. Leave alone what other entries or
the user may still use: the checkout (other services can share it), changes made
to it, installed prerequisites, the logs directory, the hub's history. The hub
drops the entry at its next poll. Report what was removed, what was left, and
where the saved plist is.

## Report

Use real values. Name the health handler and port setting you inspected; report
retained jobs, repo changes, installed prerequisites and anything not checked.
Health answering means that route answered, not that every feature works.

Worked example, the bundled Counter (Bun, `bun server.ts`, reads
`process.env.PORT` with fallback 3000, cheap `GET /health`, no build): it has no
81xx preference, so it gets the first free port, say 9142; its fallback becomes
8142 and its README URLs follow; the smoke test loads `/`, POSTs `/increment` and
sees the count rise.

```text
Registered service: counter
  URL:     http://127.0.0.1:9142/  (domain skipped)
  Port:    9142; dev 8142
  Health:  /health → 200
  Plist:   ~/Library/LaunchAgents/com.me.counter.plist
  Runtime: ~/.bun/bin/bun
  Logs:    ~/Library/Logs/service-hub/counter/
  Changes: dev fallback 3000 → 8142, README URLs
  Check:   service-hub check counter passed
  Not checked: restart after logout or reboot
```
