# Codex runner for Windows

[Install the runner](../README.md#codex-on-windows) once per Windows user. Use it for trusted local browser games. Keep test scripts, dependencies and results out of the game build.

[Check a run](#check-the-result) · [Setup options](#installation-options) · [Logs](#logs) · [Recovery](#interrupted-changes)

## What setup changes

| Location | Purpose |
| --- | --- |
| `%LOCALAPPDATA%\PlaywrightPointerLockGuard` | Runner, pinned Playwright packages, maintenance commands and backup of existing instructions |
| `AGENTS.md` in `CODEX_HOME` (default `~/.codex`) | A marked section that asks Codex to scan the project and use the runner |
| `%LOCALAPPDATA%\PlaywrightPointerLockGuard-logs` | Local diagnostics, retained after removal |

[Codex reads instructions at session startup](https://developers.openai.com/codex/guides/agents-md). Start a new chat after installation or removal. Project instructions, document size limits and execution restrictions can affect runner selection.

If you use a custom `CODEX_HOME`, use an absolute local path with an existing parent directory. Explorer and Codex must see the same value. Setup stops if a global `AGENTS.override.md` could take precedence.

## Review the project

In PowerShell, run the scan from the game root before any browser automation.

```powershell
$runner = Join-Path $env:LOCALAPPDATA 'PlaywrightPointerLockGuard\runner\run.mjs'
node.exe $runner --scan .
```

If a sandbox redirects `LOCALAPPDATA`, use the absolute path in your installed instructions.

- **Exit 0** means the scan found no matches. Still review package scripts and their targets. The scanner skips generated files and dependencies and can miss indirect calls.
- **Exit 1** means a finding or a scan failure. Review the output before continuing. Never execute a flagged launcher. Move only the game actions and assertions into a scenario.
- The runner also scans each scenario before import. Keep helpers below the scenario folder. Use explicit relative paths. Links, unresolved paths, files over 2 MB and child process APIs can trigger findings.

## Example scenario

Save this as `scenario.mjs` beside a trusted, self-contained `index.html`. This example assumes clicking the canvas starts mouse look, `window.camera.yaw` tracks rotation and **P** pauses the game.

```js
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const options = { files: { '/': readFileSync('index.html', 'utf8') } }

export default async function ({ page, ctx, requireLock, moveRelative, inspectMock }) {
  await ctx.verify(page)
  await page.click('canvas')
  await requireLock(page, 'canvas')
  const before = await page.evaluate(() => window.camera.yaw)
  await moveRelative(page, 50, -10)
  await page.waitForFunction(yaw => window.camera.yaw !== yaw, before)
  await page.keyboard.press('p')
  await page.waitForFunction(() => document.pointerLockElement === null)
  assert.equal((await inspectMock(page)).locked, false)
}
```

Review scenarios before running them. They execute as local Node.js programs.

```powershell
node.exe $runner scenario.mjs
```

### Other setups

| Use case | Configuration |
| --- | --- |
| Vite project | Omit `files` and `origin`. The runner starts the project's Vite on loopback without custom config. |
| Existing local test server | Set `options.origin` to `'http://127.0.0.1:5173'` or your own loopback address. Routing disables HTTP caching. |
| Parallel tests | Give each run its own server and output directory. Pass the same instructions and runner path to delegated agents. |
| Recording or touch | Set `video: true` or `hasTouch: true`. Video requires Playwright's recording dependencies. |

Other options include `path`, `viewport` and `timeoutMs`. Save artifacts under the scenario's `dir`. See [compatibility limits](playwright.md#compatibility-and-tradeoffs).

## Check the result

`Verify.cmd` tests the installation. For each game test, check the command Codex actually ran and the **new** `test-results/guard-*/verified.json`.

| Check | Expected result |
| --- | --- |
| Commands | Project scan and scenario both used the installed runner and exited with code 0 |
| `audit` | Includes `MOCK_READY` and ends with `CLOSED` |
| Every entry in `frames` | `mode: "mock"`, `guarded: true`, `ok: true`, `errors: 0`, `pending: 0`, `locked: false` |
| Game behavior | Expected camera or position changes. For games using Pointer Lock, check acquisitions, moves and releases. |

`state` repeats the main frame of the original page. Count it only once. A game that never requests a lock can have zero acquisitions.

Call `await ctx.verify(page)` after navigation or reload. Wait for release before navigating or closing a page. Keep the original page open for the final check. Uncaught errors can fail a run even if the affected page has closed.

If a check fails, **stop**. Keep the output for diagnosis. Never retry in an unguarded browser or attach to an existing session.

## Installation options

By default, npm fetches pinned packages with lifecycle scripts disabled. For an offline install, supply trusted copies of both Playwright and Playwright Core 1.65.1. The installer checks both package hashes.

```powershell
.\Install.cmd --yes --offline-from "$env:USERPROFILE\trusted-packages\node_modules"
```

- **Automation** — Put `--yes` first to confirm changes and skip both prompts. CI and redirected input or output skip the exit prompt. Noninteractive changes require `--yes`. In batch scripts use `call` and check the exit code immediately. Validation failures and cancellation return 1.
- **Test profile** — Create an empty folder with a `codex` subfolder. Pass `--yes --profile-root "FULL_PATH"` to all three commands, before any offline option. This redirects only installation and instruction paths. Keep the normal Windows profile and temporary folders. The Edge check still runs.
- **Parallel check** — After installation, run `node.exe "$env:LOCALAPPDATA\PlaywrightPointerLockGuard\installer\smoke.mjs" --parallel` in a normal PowerShell session.

## Maintenance

Use the same Windows account and Codex home throughout. The installed folder includes both maintenance commands, so you can discard the extracted source after successful setup.

- **Verify** — Run `Verify.cmd` after changing Node.js, Edge or Codex. It checks the files, instructions and backup, then runs a local simulation. Installing the same version again verifies the existing installation.
- **Uninstall** — Stop automated tests, run `Uninstall.cmd` and confirm the paths. Edits outside the intact instruction block are preserved. If removal stops, keep the files and review the log.
- **Update** — Uninstall the current version, extract the new ZIP into an empty folder and run its installer. Wait for success before resuming tests.

## Logs

The command prints its log path. Check the last step, first error, `Caused by` lines and exit code. The guard keeps up to 20 logs of up to 128 KiB each, locally.

Keep logs, backups and recordings private. Filters can miss sensitive details. npm has its own logs. If logging fails, check permissions and free space before retrying.

## Interrupted changes

1. Stop tests and edits. Confirm the account, Codex home and profile. Preserve the original ZIP, installation, `AGENTS.md`, `original.bin` and any adjacent `.pending.json`, `.stage-*` or `.retired-*` items.
2. Inspect the log. `Verify.cmd` checks the installation without completing recovery. If a pending operation exists, rerun the matching install or uninstall command from the same extracted release with the original settings.
3. If the instruction block changed, the record is damaged or staging stopped before a pending record was written, review the files manually. Keep the runner while instructions reference it. Avoid overwriting edits.

### Troubleshooting

| Last step or code | What to check |
| --- | --- |
| Check runtime or startup | Confirm Node.js 22+ and npm are on PATH. Re-extract the full ZIP if any files are missing. |
| Fetch or verify dependencies | Check npm access, disk space and the pinned versions. |
| `BROWSER_START` | Check the Playwright error, Edge installation, user profile and temporary folder. |
| `CONTEXT_START`, `INIT_REGISTRATION`, `NO_INIT` | Stop before interacting with the game. Check context and simulation setup. |
| `LOCK_TIMEOUT`, `TIMEOUT`, assertion failure | Check the target, camera response and release timing. |
| `FINAL_STATE`, `PAGE_ERROR` | Check all frames for errors, pending requests and remaining locks. |
| `DOC_GUARD`, `ROUTE_DENIED`, `DOC_UNSUPPORTED` | Check origins, HTML format, redirects and content policy. Keep security checks enabled. |
| `CLOSE_TIMEOUT`, `CLOSE_FAILED`, `ETIMEDOUT` | Check if the test is still running. Leave unrelated browser sessions alone. |
| Cannot lock the profile | Wait for other setup commands to finish. Check local named pipe access. |
| Backup, instruction or inventory error | Preserve files and check the Codex home and pending changes. |
