# playwright-pointer-lock-guard

If the desktop cursor jumps to the center of a smaller rectangle and gets stuck there during a background game test, check whether the game requests Pointer Lock. We observed this on Windows even when the test ran in headless Edge. See the [investigation](INVESTIGATION.md) for the measurements and their limits.

This project simulates Pointer Lock for **trusted browser games under Playwright**. The test can turn the camera, check movement and pause or resume play. Players still use the game's normal input code. The guard runs inside the test and needs no Windows input hook, background service or browser extension.

## Quick start

Choose one setup. The Codex installer uses the same library as the standalone integration.

### Codex on Windows

1. Use Windows 11 with [Node.js 22 or later and its bundled npm](https://nodejs.org/en/download), [Microsoft Edge](https://www.microsoft.com/edge/download) and a local Codex installation. Close running game tests and finish any edits to personal instructions.
2. Download the release ZIP or use **Code → Download ZIP**. Extract the whole archive. Review the files before running them.
3. Double-click **Install.cmd** as your usual Windows user. Check the displayed paths, type **Y** and press **Enter**. Wait for the simulated test and the final `SUCCESS: install` message. Press **Enter** to close. If setup stops, resolve the reported issue before running any game automation.
4. Start a **new Codex desktop chat or CLI session**. Ask for a game and an automated test as usual. No game-specific installation or template is needed.

For the first test, check that Codex ran the project scan and used the installed `runner/run.mjs`. Require exit code 0 and a new `test-results/guard-*/verified.json` with `MOCK_READY` and `CLOSED`. Every frame should have `guarded: true`, `ok: true`, zero errors, no pending operation and no remaining lock. For a game that uses Pointer Lock, also check acquisitions, moves, releases and actual camera or position changes. A passing install check alone cannot tell you which runner a chat used.

**Which files do I open?** Use only the three commands at the top level. Install once, use **Verify.cmd** to check an existing installation and use **Uninstall.cmd** to remove it. Keep the extracted folders together. The launcher inside `installer/` is shared by all three commands.

[Runner guide](docs/runner.md) · [Playwright API and compatibility](docs/playwright.md)

### Playwright without Codex

Use the library directly in your test harness. You can skip all three Windows scripts. With Node.js 22+, npm and Edge installed, run the following in the extracted project to try the guarded sample. In Windows PowerShell, use `npm.cmd` if the shell blocks `npm.ps1`.

```sh
npm ci --ignore-scripts
npm test
npm run demo -- msedge
```

To use the library in your own project, run `npm pack --ignore-scripts` in the extracted project. From your test project, install the resulting local archive as a development dependency. Adjust the path to the archive.

```sh
npm install --save-dev playwright@1.65.1 ../playwright-pointer-lock-guard/playwright-pointer-lock-guard-0.1.0.tgz
```

Replace each direct browser launch with `withGuard`. This example expects a trusted server running on the given port, a canvas that requests lock on click, a camera readout and a keyboard shortcut that releases the lock. Adapt these to your game. For Vite, WebSockets or HTTP cache tests, use the [paired server](docs/playwright.md#paired-server-for-vite-caching-and-websockets).

```js
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { withGuard, requireLock, moveRelative } from 'playwright-pointer-lock-guard'

await withGuard(chromium, {
  channel: 'msedge', origins: ['http://127.0.0.1:5173']
}, async guard => {
  const ctx = await guard.newContext()
  const page = await ctx.open('/')
  await page.click('canvas')
  await requireLock(page, 'canvas')
  const yaw = await page.evaluate(() => window.camera.yaw)
  await moveRelative(page, 60, -15)
  await page.waitForFunction(old => window.camera.yaw !== old, yaw)
  await page.keyboard.press('p')
  await page.waitForFunction(() => document.pointerLockElement === null)
  const { state } = await ctx.verifyFinal(page)
  assert.equal(state.locked, false)
})
```

See the [working demo](examples/demo.mjs) for a self-contained example. Keep test code, recordings and output directories out of game builds.

## How the guard works

Each run starts a fresh headless browser. An initialization script replaces the page's lock methods before game scripts run. The test document checks that the simulation is ready. An extra Content Security Policy sandbox also omits native Pointer Lock permission. A guarded request updates a simulated target and emits a change event. `moveRelative` dispatches a synthetic mouse event with the requested deltas. The wrapper closes its browser when the run finishes or fails.

If setup or verification fails, stop. Never retry in an unguarded browser. Only tests using this entry point are covered. The guard cannot control other scripts, built-in browser tools, manual gameplay or an existing browser session.

## Codex installation and maintenance

The installer places a per-user runner and its dependencies under `%LOCALAPPDATA%\PlaywrightPointerLockGuard`. It uses the npm lockfile with lifecycle scripts disabled. It backs up existing personal instructions in the installation directory and appends a marked section to `AGENTS.md` in `CODEX_HOME` (default `~/.codex`). If you set `CODEX_HOME`, use an absolute local path with an existing parent directory. Make sure Explorer sees the same setting as Codex. A global `AGENTS.override.md` can take precedence, so setup stops if it exists. Review any conflict before proceeding.

- **Verify** with `Verify.cmd` after installation or after changes to Node, Edge or Codex. It checks the installation, instructions and backup, then runs a local simulation. Reinstalling the same version checks the existing installation. Check the next new session as well.
- **Uninstall** with `Uninstall.cmd` after stopping automated tests. Confirm the paths before removal. Edits outside the intact instruction block are preserved. Unexpected files or a changed block can stop removal. Save your edits and resolve the reported differences before retrying. Start a fresh session afterward.
- **Update** by uninstalling the current version, extracting a reviewed new release into an empty directory and running its installer. Skip automated game tests during the gap.

Both maintenance scripts are available in the installed directory, so you can discard the ZIP and extracted source folder. Use the same account and Codex home for installation, use and removal. Standalone library users can remove the development dependency with `npm uninstall -D playwright-pointer-lock-guard` after retiring the affected tests. Keep Playwright if other tests use it.

### If a Windows command stops

Open the newest log in **`%LOCALAPPDATA%\PlaywrightPointerLockGuard-logs`**. Each command prints its log path. Look for the last failed step, the first error and any `Caused by` lines. The log keeps the exit code, progress, selected browser messages and source locations. It filters paths, credentials and command lines. Keep logs private. No log is uploaded. The folder retains up to 20 recent guard logs of up to 128 KiB each. Logs survive removal and may be deleted separately.

For automation, pass **`--yes` first** to confirm and skip both prompts. Redirected input or output and CI runs skip the exit prompt. Changes require confirmation, so a noninteractive install or uninstall without `--yes` fails safely. Zero means success. After an interruption, keep the original ZIP and the installation files. Read [recovery and error codes](docs/runner.md#interrupted-changes) before retrying.

## FAQ

**Will Codex always select this runner?** No. [Codex reads instructions at session startup](https://developers.openai.com/codex/guides/agents-md). An old chat may need a fresh session. Project-specific instructions, document size limits, a different home or restricted execution can affect selection. The scanner flags likely browser launchers for review and can miss indirect calls.

**Does this prove native Pointer Lock works?** No. The simulation cannot test real cursor hiding, hardware movement, permissions, Escape handling or trusted input. Raw movement requests fail. Service workers are blocked. Some popups, frames and strict content policies are incompatible. See [compatibility notes](docs/playwright.md#compatibility-and-tradeoffs).

**What has been tested?** The original Windows tests used Windows 11, Node.js 22.21.0, Playwright 1.65.1 and headless Edge 159.0.4402.78. The unit suite and the packed library also passed on Node.js 24.24.0. The [case study](INVESTIGATION.md) distinguishes the earlier personal setup from the public package. See the release notes for validation of the downloadable ZIP. Firefox and WebKit are outside the scope of this release.

**What leaves my computer?** The guard has no telemetry. By default, installation uses npm to fetch dependencies. An [offline install option](docs/runner.md#installation-options) is available. A game and its browser can still make network requests. Use trusted test endpoints. Keep personal instruction backups, reports, videos and screenshots private. Review scenarios before running them because they execute as local Node.js code.

## Development

The library and its TypeScript declarations live in `src/`. The shared Windows entry point and scanner live in `runner/`. The installer, diagnostic logs and recovery logic live in `installer/`. Examples and tests have their own directories. The installer omits the development tools. The local library archive excludes the Windows integration and tests.

In a fresh checkout run `npm ci --ignore-scripts`, then `npm test`, `npm run test:types` and `npm run format:check`. On Windows, run `npm run test:installer` for temporary profile tests with a stand-in and `npm run test:browser -- msedge` for real guarded browser checks. Run `node installer/smoke.mjs --parallel` to test two independent runner sessions. These checks use local fixtures and leave your Codex instructions alone.

Run `npm run test:package` to pack the library, install the tarball in a temporary project and check the exported API and types. On Windows with Edge installed, `npm run test:cmd` runs all three Windows commands in an isolated profile, using dependencies from the checkout. It checks that removal restores the original instruction file byte for byte. CI runs these checks on each supported test matrix entry where applicable.

See [dependency updates](docs/playwright.md#updating-playwright), [installation options](docs/runner.md#installation-options) and the [validation record](INVESTIGATION.md#public-package-checks).

## License

[MIT](LICENSE). Playwright and Playwright Core are separate [Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE) dependencies. The installer retains their license and notice files. This is an independent community project. It is unaffiliated with OpenAI, Microsoft, Chromium and Playwright.
