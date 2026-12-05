# Deploy

Service Hub is a compiled npm CLI. A local deployment means installing the current package, installing or restarting its public LaunchAgent, and proving the configured runtime.

## Install from a checkout

```sh
npm install
npm run verify
package_tarball="$(npm pack --silent)"
npm install --global "./$package_tarball"
service-hub service plist > "${TMPDIR:-/tmp}/service-hub.plist"
plutil -lint "${TMPDIR:-/tmp}/service-hub.plist"
service-hub service install
mkdir -p ~/.claude/skills                                     # or ~/.codex/skills
cp -R "$(npm root -g)/@heyalchang/service-hub/skills/"* ~/.claude/skills/
```

The last two lines give the agent its skills, as in README's Quickstart. They
are for a first install; refreshing them later is README's "Upgrading". If you
just cloned the repo and don't need to run tests, `dist/` is already committed:
skip `npm install` and `npm run verify` and start at `npm pack --silent`.

`service install` refuses to bootstrap while another process holds the configured port. Stop that process, or set a different port, before installing. The LaunchAgent label is `io.github.heyalchang.service-hub`. Its generated plist points at the installed Node executable and compiled `dist/cli.js`; it does not depend on this checkout.

## Update

From a checkout, build the package, then follow README's "Upgrading" (install,
restart the hub, refresh the skills):

```sh
npm run verify
package_tarball="$(npm pack --silent)"
npm install --global "./$package_tarball"
launchctl kickstart -k gui/$(id -u)/io.github.heyalchang.service-hub
```

`kickstart -k` is correct when the generated plist is unchanged (compare
`service-hub service plist` with the installed file). When it changed, after a
Node major-version or global-prefix change, run `service-hub service install --replace`.

## Verify

```sh
service-hub service status
launchctl print gui/$(id -u)/io.github.heyalchang.service-hub | grep -E 'state|pid'
curl -sS -o /dev/null -w '%{http_code}\n' "http://$(service-hub config show | jq -r '"\(.host):\(.port)"')/"
```

Don't gate on
`/api/selftest`'s `pass`: it is false whenever any registered service is down.

## Rollback

This runbook applies only when a deliberate install or restart introduced the problem. If Service Hub is broken without a deploy event, diagnose the live launchd job or runtime state instead of treating it as a rollback case.

Reinstall the previous retained package or checkout. For a packaged rollback,
run that package's `service install --replace` so any plist differences are
applied rather than only using `kickstart`. Never load two Service Hub jobs at once. The
config, registry, heartbeat state, and logs live outside the package and
survive application replacement.

## Runtime details

- Label: `io.github.heyalchang.service-hub`
- Default port: `9100`
- Plist: `~/Library/LaunchAgents/io.github.heyalchang.service-hub.plist`
- Logs: `~/Library/Logs/service-hub/server.stdout.log` and `server.stderr.log`
- KeepAlive: true (auto-restarts on crash)
- Compiled entry point: installed `dist/cli.js`

## Maintainers

```sh
npm run check
npm test
npm run compile
npm pack --dry-run
npm audit --omit=dev
```

`dist/` is compiled and committed, so `npm install --global github:heyalchang/service-hub`
needs no build toolchain. Run `npm run verify` (type check, compile, tests) before
packing; a test fails when `dist/` doesn't match a fresh compile, and CI runs it on
every push. Production never runs TypeScript from a checkout.

Don't add `build`, `prepack`, `prepare`, or install-hook scripts to `package.json`.
npm treats any of them as a sign that a git install needs preparing: it runs a nested
`npm install` in the clone, and with `--global` that links the temporary clone into
the global `node_modules` instead of extracting the package.

Test the packed tarball, under the published package name, on a fresh Mac before a
release; a checkout run doesn't exercise the install path.
