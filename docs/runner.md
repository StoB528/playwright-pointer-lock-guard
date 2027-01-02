# Codex runner for Windows

[Install the runner](../README.md#codex-on-windows) once per Windows user. Use it for trusted local browser games. Keep test scripts, dependencies and results out of the game build.

[Check a run](#check-the-result) · [Setup options](#installation-options) · [Logs](#logs) · [Recovery](#interrupted-changes)

## What setup changes

| Location | Purpose |
| --- | --- |
| `%LOCALAPPDATA%\PlaywrightPointerLockGuard` | Runner, pinned Playwright packages, dedicated browser files, maintenance commands and backup of existing instructions |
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

The project scan looks for possible launchers. Before importing a scenario, the runner also follows literal relative imports within the scenario folder. Use `node.exe $runner --scan scenario.mjs` to check that file and its helpers without running them. Keep helpers under the scenario folder and use explicit relative paths.

### Scan results

Scans create no result files. The terminal shows up to 50 findings with a reason, a relative file name and, when available, a one-based line and column. An import points to the start of its path. The scanner reports the first potential launcher per file and checks each matched import in a file scan. Stop if details are omitted. On exit 1, check the status and scope from this scan.

| Result | Next step |
| --- | --- |
| Exit 0 | Review package scripts and the programs they call. The scan skips generated files and dependencies and can miss indirect calls. |
| `SCAN_BLOCKED` with `scope=project` | Review flagged files, package scripts and the programs they call. Never run a flagged launcher. |
| `SCAN_BLOCKED` with `scope=file` | For a blocked scenario, follow the steps below. This includes the automatic check before import. |
| `SCAN_ERROR`, missing details or unclear output | Stop and report the problem. A partial scan cannot clear a test. |

For a blocked scenario, first confirm the runner printed `Scenario executed: No | Browser started: No`. If this evidence is missing, stop and report it.

1. Review every finding. Correct only a confirmed cause. Never disguise code to pass the scan.
2. Repeat `node.exe $runner --scan .` and `node.exe $runner --scan scenario.mjs` using the corrected scenario's file name.
3. Review both results. Proceed with the guarded test only if both exit 0. Otherwise stop and report the remaining findings.

A root-relative import such as `import('/src/ui.js')` can trigger a finding even inside `page.evaluate()`. The scanner cannot tell where that code will execute. When possible, test the same behavior through visible controls and page state.

## Example scenario

Save this as `scenario.mjs` beside a trusted, self-contained `index.html`. This example assumes clicking the canvas starts mouse look, `window.camera.yaw` tracks rotation and **P** pauses the game.

```js
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const options = { files: { '/': readFileSync('index.html', 'utf8') }, loopbackFiles: true }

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

The example, `Install.cmd` and `Verify.cmd` use [loopback files](playwright.md#loopback-files). This requires permission to reserve a temporary TCP port on `127.0.0.1`. Omit `loopbackFiles` in scenarios that rely on `mock.invalid`.

### Other setups

| Use case | Configuration |
| --- | --- |
| Vite project | Omit `files` and `origin`. The runner starts the project's Vite on loopback. Check for a project config first. |
| Existing local test server | Set `options.origin` to `'http://127.0.0.1:5173'` or your own loopback address. Routing disables HTTP caching. |
| Parallel tests | Give each run its own server and output directory. Pass the same instructions and runner path to delegated agents. |
| Recording or touch | Set `video: true` or `hasTouch: true`. Setup includes FFmpeg for recording. |

Other options include `path`, `viewport` and `timeoutMs`. Save artifacts under the scenario's `dir`. See [compatibility limits](playwright.md#compatibility-and-tradeoffs).

### Projects with a Vite config

The built-in server stops before loading Vite if the game root contains a name matching `vite.config.*`. The terminal and `failed.json` report `VITE_CONFIG_FOUND`. Review the config and choose one setup for the scenario.

| What the test needs | Scenario option |
| --- | --- |
| Self-contained HTML | Use `options.files` as in the [example](#example-scenario). |
| Project plugins, aliases or other custom behavior | Use `options.origin` with a dedicated, reviewed server on `127.0.0.1` that provides that behavior. |
| Standard Vite transforms only | Set `export const options = { ignoreViteConfig: true }`. |

The last option skips only the filename check. The built-in server still disables Vite config and environment file loading and applies the same HTML protection and sandbox headers. This test cannot verify behavior that depends on the omitted config. Keep the project config in place.

The default is `false`. A non-boolean value or combining `true` with `files` or `origin` produces `INVALID_VITE_OPTION`. Both Vite setup errors stop before browser launch and set `retryAfterFix: false`.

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

## Failed runs

If the runner stopped during the scan, follow [Scan results](#scan-results) above.

Look for `test-results/guard-*/failed.json` in the directory printed for **this run**. A failed scenario exits with code 1. Only a successful run produces `verified.json`. The runner never replays the scenario automatically.

| Field | What it tells you |
| --- | --- |
| `stage`, `category` | Where the run stopped and whether to investigate setup, the scenario, the guard, cleanup or output. |
| `error` | Error type and a short reason, plus a code and scenario location when available. A separate `scenarioError` preserves the original error type if final checks also fail. |
| `audit`, `finalCheck`, `cleanup` | Guard events, the final inspection of all open frames and shutdown status. `CLOSED` alone cannot prove the game released its lock. |
| `retryAfterFix` | Whether a corrected scenario may run again with the guard. |

For example, a timeout waiting for a control can leave the mock healthy. If the current report says `retryAfterFix: true`, identify and fix the cause, scan again and run a fresh guarded test. This is limited to scenario assertions and action timeouts that pass the final checks and cleanup. An expired test deadline, pending operation, remaining lock or uncaught page error blocks this path.

**Stop and report** if the cause is unclear, the report is missing, a guard or cleanup check failed, or `retryAfterFix` is false. Never retry unchanged, attach to an existing session or bypass the guard.

Keep the terminal output for invalid inputs, abrupt exits and write errors. The JSON omits exception messages, stack traces, URLs and paths. Keep test artifacts private and remove old run directories when no longer needed.

## Browser diagnostics

Read-only investigation is allowed even when `retryAfterFix` is false. Check these fields in the current result before changing the game.

| Field | What to check |
| --- | --- |
| `environment.profile` | `sandbox-hint`, `redirected`, `standard-paths` or `unknown`. This summarizes environment flags and Windows profile and temporary paths. It cannot establish which policies apply. |
| `environment.browser`, `environment.shell` | Check for `headless-shell` and the expected version, `159.0.8154.6`. |
| `launches` | One entry per browser launch with timing, outcome and, on failure, a reason and available pipe or Crashpad indicators. A broken pipe alone cannot establish why the browser exited. |
| `launches[].process` | The marked browser child observed by Node. Check its state, exit code, signal indicator and temporary profile status. `unobserved` means no matching child was identified. |
| `shutdown` | Separate context, browser, reserved file port (`file-port`) and built-in server outcomes with elapsed time and deadlines. A timeout may have a late outcome. Even a late close still fails the run. |

If `FILE_PORT` appears, check whether local TCP binding is available. The runner never switches to a shared port. `INVALID_LOOPBACK_FILES` means the option needs a boolean and a `files` map.

Success requires an observed clean browser exit and removal of the temporary profile. After a close failure, a read-only process check can show `present`, `clear` or `unknown`. It cannot rule out every detached descendant or stop processes.

**The runner makes one launch attempt.** It rejects `retryLaunch: true`. If upgrading a scenario, remove that option before the first test. A launch failure requires investigation. Never switch browsers or disable isolation to bypass a failure.

## Installation options

For normal setup, run `Install.cmd` without arguments. It fetches pinned npm packages with lifecycle scripts disabled and prepares [Chromium Headless Shell](#chromium-headless-shell) automatically.

**Offline setup** requires trusted copies of Playwright and Playwright Core 1.65.1 in the specified `node_modules` folder and matching Shell and FFmpeg builds in the standard user cache. Setup verifies both packages and browser builds. It stops if files are missing or differ.

```powershell
.\Install.cmd --yes --offline-from "$env:USERPROFILE\trusted-packages\node_modules"
```

- **Automation** — Put `--yes` first to confirm changes and skip both prompts. CI and redirected input or output skip the exit prompt. Noninteractive changes require `--yes`. In batch scripts use `call` and check the exit code immediately. Validation failures and cancellation return 1.
- **Test profile** — Create an empty folder with a `codex` subfolder. Pass `--yes --profile-root "FULL_PATH"` to all three commands, before any offline option. This redirects only installation and instruction paths. Keep the normal Windows profile and temporary folders. The browser check still runs.
- **Parallel check** — After installation, run `node.exe "$env:LOCALAPPDATA\PlaywrightPointerLockGuard\installer\smoke.mjs" --parallel` in a normal PowerShell session.

### Chromium Headless Shell

On Windows 11 x64, setup prepares Playwright 1.65.1's Chromium Headless Shell build 1255 and FFmpeg build 1013 under `%LOCALAPPDATA%\PlaywrightPointerLockGuard\browsers`. Allow about **291 MiB plus temporary space**.

1. If both builds match the pinned contents in `%USERPROFILE%\AppData\Local\ms-playwright`, setup copies them without changing that cache.
2. Otherwise, normal setup uses Playwright's installer to download the files into dedicated storage. Setup verifies the contents before use.

The runner and `Verify.cmd` use only the installed copies, even if you later clear the shared cache. A changed build stops the run. The runner isolates Shell's working directory during launch to keep its startup log out of the game project.

Leave the empty `browsers\shell\debug.log` directory in place. It prevents Chromium from adding a log file beside the executable and changing the verified installation.

As in previous versions, this tool relies on trusted tests. Playwright defaults to `chromiumSandbox: false`. The guard adds a document policy to block native Pointer Lock. This policy and Windows process isolation are separate protections.

## Maintenance

Use the same Windows account and Codex home throughout. The installed folder includes both maintenance commands, so you can discard the extracted source after successful setup.

- **Verify** — Run `Verify.cmd` after changing Node.js, the browser or Codex. It checks the files, instructions and backup, then runs a local simulation. Installing the same version again verifies the existing installation.
- **Uninstall** — Stop automated tests, run `Uninstall.cmd` and confirm the paths. Removal includes the dedicated Shell and FFmpeg copies. The shared cache and edits outside the intact instruction block are preserved. If removal stops, keep the files and review the log.
- **Update** — Uninstall the current version, extract the new ZIP into an empty folder and run its installer. Wait for success before resuming tests.

## Logs

The Windows setup and maintenance commands print their log paths. Check the last step, first error, `Caused by` lines and exit code. The guard keeps up to 20 command logs of up to 128 KiB each, locally.

Keep logs, backups and recordings private. Filters can miss sensitive details. npm has its own logs. If logging fails, check permissions and free space before retrying.

## Interrupted changes

1. Stop tests and edits. Confirm the account, Codex home and profile. Preserve the original ZIP, installation, `AGENTS.md`, `original.bin` and any adjacent `.pending.json`, `.stage-*` or `.retired-*` items.
2. Inspect the log. `Verify.cmd` checks the installation without completing recovery. If a pending operation exists, rerun the matching install or uninstall command from the same extracted release with the original settings.
3. If the instruction block changed, the record is damaged or staging stopped before a pending record was written, review the files manually. Keep the runner while instructions reference it. Avoid overwriting edits.

### Troubleshooting

| Last step or code | What to check |
| --- | --- |
| Check runtime or startup | Confirm Node.js 22+ and npm are on PATH. Re-extract the full ZIP if any files are missing. |
| Fetch or verify dependencies | Check npm and Playwright download access, disk space and the pinned versions. Offline setup also needs both cached builds. |
| `SHELL_UNAVAILABLE` | Check Windows 11 x64, the [dedicated browser files](#chromium-headless-shell), local launch settings and temporary folder access. |
| `BROWSER_START` | Compare the launch reason, environment hints and process evidence with a successful run. Check temporary folder access and the installed Shell. |
| `CONTEXT_START`, `INIT_REGISTRATION`, `NO_INIT` | Stop before interacting with the game. Check context and simulation setup. |
| `LOCK_TIMEOUT`, `TIMEOUT`, assertion failure | Check the target, camera response and release timing. |
| `FINAL_STATE`, `PAGE_ERROR` | Check all frames for errors, pending requests and remaining locks. |
| `DOC_GUARD`, `ROUTE_DENIED`, `DOC_UNSUPPORTED` | Check origins, HTML format, redirects and content policy. Keep security checks enabled. |
| `CLOSE_TIMEOUT`, `CLOSE_FAILED`, `ETIMEDOUT` | Check if the test is still running. Leave unrelated browser sessions alone. |
| Cannot lock the profile | Wait for other setup commands to finish. Check local named pipe access. |
| Backup, instruction or inventory error | Preserve files and check the Codex home and pending changes. |
