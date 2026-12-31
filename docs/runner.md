# Codex runner

The runner is a shared entry point for trusted local browser game tests. The [installer](../README.md#codex-on-windows) adds instructions for local Codex sessions. No package or template needs to be copied into each game. The following steps show what to look for when reviewing an automated test or troubleshooting a project.

## Review the project

From the game root in PowerShell, scan the project before starting a browser.

```powershell
$runner = Join-Path $env:LOCALAPPDATA 'PlaywrightPointerLockGuard\runner\run.mjs'
node.exe $runner --scan .
```

Review findings, npm scripts and the programs they call. The scanner looks for common launch APIs and browser tools. It skips generated and dependency directories and cannot prove that a script is safe. Even comments may match. Never run a flagged launcher to see what it does. For an existing test, move only the game interactions and assertions into a trusted scenario. Leave browser creation and cleanup to the runner.

The scan returns 0 for a clean review and 1 for findings or failure. The runner also scans an individual scenario before importing it. Keep helpers under the scenario directory and use explicit relative filenames. The scanner follows common literal script imports and flags unresolved paths, links, files over 2 MB, child process APIs and references outside that directory. It cannot follow every computed import or inspect installed packages. Review the scenario as executable Node.js code.

## Example scenario

The following `play.mjs` assumes a self-contained UTF-8 `index.html` with a canvas and a camera exposed as `window.camera`. Clicking the canvas requests a lock and pressing P pauses the game and releases it. Change the selectors, key and checks to match the game.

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

Run the scenario only after review.

```powershell
node.exe $runner play.mjs
```

- Use `await ctx.verify(page)` after each navigation or reload. The simulation counters belong to the current document. Check a release before leaving the page. A pause menu can appear before the asynchronous release completes.
- For a Vite project without a custom config, omit `files` and `origin`. The runner uses the game's installed Vite and starts a dedicated loopback server. Do not install Vite for a single HTML file.
- For your own dedicated server, set `options.origin` to an address such as `'http://127.0.0.1:5173'`. You own the server lifecycle. This mode routes requests and disables HTTP caching. See [network and frame limits](playwright.md#compatibility-and-tradeoffs).
- Optional settings include `path`, `viewport`, `hasTouch`, `video` and `timeoutMs`. Video needs Playwright's recording dependencies. Store artifacts under the scenario's `dir` argument. Use separate ports and output directories for parallel runs.
- Pass the same runner instructions to any delegated agent. Check each result independently. Keep test scripts, `test-results` and the mock out of game builds.

## Check the result

Require a successful process exit and a fresh `verified.json` in the reported directory. A completed run has `MOCK_READY` and `CLOSED` in its audit, with `state.mode` equal to `mock`. Check the expected lock counts and game behavior, including the final release. An unlocked 2D game can have zero lock requests. Preserve any failed run's terminal output for local diagnosis. A previous run's JSON cannot validate a later attempt.

`state` is the original page's main frame. `pages` counts open pages. `frames` includes each open page's main frame and its children, including `state`. Count each entry in `frames` only once. The final check requires `ok`, `guarded`, zero `errors`, zero `pending` and `locked: false`. It rejects uncaught page errors reported during the run, including errors from pages closed before the check. Keep the original page open and wait for navigation, popups and release handlers to finish.

If a command, launch or check fails, stop the affected test. Check your Node and Edge installation, the configured home and `Verify.cmd`. Do not bypass operating system restrictions, attach to a personal browser or retry without the guard.

## Installation options

The default installer uses the public npm registry. In a restricted environment, an existing trusted copy of both Playwright 1.65.1 packages can supply the dependencies. Run this from the extracted release directory in PowerShell, replacing the example path. The installer checks the contents of `playwright` and `playwright-core` against pinned hashes. If they differ, stop and obtain a clean copy.

```powershell
.\Install.cmd --yes --offline-from "$env:USERPROFILE\trusted-packages\node_modules"
```

`--yes` must be the first argument. It skips confirmation and the final Enter prompt. Use it only after reviewing the installer and target paths. Call `Verify.cmd --yes` or `Uninstall.cmd --yes` the same way. In a calling batch file, use `call` and check the exit code immediately. A failed subprocess normally returns its numeric exit code. Validation errors and cancellation return 1.

For installer testing, prepare an empty local directory and a `codex` subdirectory. Pass `--yes --profile-root "FULL_PATH"` to **each** of the three commands, before any offline option. This places the package and `codex\AGENTS.md` under that directory. Use a separate folder from the real installation and Codex home. Logs stay in the usual log folder. Keep Windows profile and temporary-directory variables intact. Changing them can also affect Edge and Playwright. This option isolates installation paths only. It still runs the guarded browser check.

## Interrupted changes

1. Stop tests and edits to the instructions. Check the account, `CODEX_HOME`, profile option and log. Commands targeting the same installation or home exclude each other. Other editors can still change the file.
2. Keep the installation directory, `original.bin` if present, `AGENTS.md` and any adjacent `.pending.json`, `.stage-*` or `.retired-*` files and directories private. Back them up before resolving any conflict. The pending record contains operation metadata and hashes. The original instructions are backed up only after the staged browser check passes.
3. Use the same extracted release and target. `Verify.cmd` inspects the installation without completing recovery. If the interrupted operation left a pending record, rerun the corresponding `Install.cmd` or `Uninstall.cmd`. The installer checks the instructions and recorded files before continuing. An installed maintenance script cannot switch to another installation. An incomplete stage from before the pending record may need manual review.
4. If a changed instruction block, damaged record or unknown file prevents recovery, preserve the files. Compare your instructions with the backup and marked section locally. Do not delete the runner while any instructions still reference it. Leave unresolved conflicts for manual review.

| Last step or code | What to check |
| --- | --- |
| Check runtime or startup | Check Node.js 22+ and npm on PATH. Missing launcher files, a missing runtime or an unreadable package.json trigger a short Windows PowerShell startup log. If files are missing or damaged, extract a fresh copy into an empty folder. |
| Fetch or verify dependencies | Check npm access, free space and the pinned versions. Avoid substituting a different package build. |
| BROWSER_START | Check the filtered Playwright cause and browser lifecycle messages. Confirm Edge is installed and the normal Windows profile and temporary folder are accessible. |
| CONTEXT_START, INIT_REGISTRATION or NO_INIT | The isolated context or mock could not be verified. Stop before interacting with the game. |
| LOCK_TIMEOUT, TIMEOUT or assertion failure | Check the last step, target, camera response and asynchronous release. The fixture allows 30 seconds for launch and a separate 60 seconds for its test callback. |
| FINAL_STATE or PAGE_ERROR | Check every open page and frame for unfinished work and uncaught exceptions. Release before closing or navigating. |
| DOC_GUARD, ROUTE_DENIED or DOC_UNSUPPORTED | Check the trusted origin, document type, redirects, bootstrap and content policy. Keep security checks enabled. |
| CLOSE_TIMEOUT, CLOSE_FAILED or ETIMEDOUT | Cleanup or a child process exceeded its deadline or failed. Check the log and whether this test is still active. Avoid terminating unrelated browser sessions. |
| Cannot lock the profile | Wait for another setup process to finish. Confirm that the account can use local named pipes. |
| Backup, instruction or inventory error | Preserve changes. Check the selected Codex home and any unfinished installation before removing files. |

The log path appears at startup. If storage is unavailable, the installer stops before making changes. A write error during execution can leave an incomplete log. The guard filters known sensitive fields, but cannot recognize every secret. Review diagnostics locally. npm has its own cache and logging settings.

For an optional two-browser check after installation, run the following.

```powershell
node.exe "$env:LOCALAPPDATA\PlaywrightPointerLockGuard\installer\smoke.mjs" --parallel
```
