# Playwright integration

Use the library in trusted test code. Keep it out of the shipped game. [Install the local package](../README.md#playwright-without-codex) or try the [self-contained demo](../examples/demo.mjs).

The Codex runner manages [its own Headless Shell](runner.md#chromium-headless-shell). Standalone `withGuard` tests use your project's Playwright installation. The examples below select Edge with `channel: 'msedge'`. Omit `channel` for Playwright's default headless Chromium.

[Example](#example) · [Vite and WebSockets](#paired-server-for-vite-caching-and-websockets) · [Compatibility](#compatibility-and-tradeoffs) · [Development](#development)

## Example

Replace each direct browser launch with `withGuard`. This example expects a trusted game at the specified loopback address. Adapt the canvas selector, camera variable and pause key to your game.

```js
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { withGuard, requireLock, moveRelative } from 'playwright-pointer-lock-guard'

await withGuard(chromium, {
  channel: 'msedge', origins: ['http://127.0.0.1:5173']
}, async guard => {
  const ctx = await guard.newContext()
  const page = await ctx.open('/')
  await ctx.verify(page)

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

## Test lifecycle

| Step | What to check |
| --- | --- |
| Open | Use `ctx.open` for new pages. Call `ctx.verify(page)` after navigation, reloads and popup loads. |
| Acquire | `requireLock(pageOrFrame, selector)` waits up to 2 seconds for the target. Skip lock assertions for games that never request one. |
| Move | Use `moveRelative(pageOrFrame, dx, dy)` with signed integers. Assert camera or position changes. Normal Playwright mouse actions can add movement while locked. |
| Release | Wait for the lock to clear before navigating or closing a page. A pause menu can appear before release finishes. |
| Finish | Call `ctx.verifyFinal(page)` once per context with an open page. The [Codex runner](runner.md) does this automatically. |

`inspectMock(pageOrFrame)` exposes the lock and counters. The final check returns the main frame's `state`, all open `frames` and the number of `pages`. It catches initialization errors, mismatched contexts, pending operations, held locks and uncaught page exceptions.

TypeScript projects using NodeNext can import `GuardOptions`, `GuardContext`, `MockState` and `FinalVerification` as types. Include Node.js types in the consuming project.

## Choose a document source

| Source | Setup | Limits |
| --- | --- | --- |
| In-memory files | `files: { '/': html }` | Use a string or `{ type: 'text/html', body: Buffer.from(html) }`. Binary assets keep their bytes. |
| Existing server | List exact HTTPS or loopback HTTP `origins` | Requires status 200 and no redirects. [Routing disables HTTP caching](https://playwright.dev/docs/api/class-browsercontext#browser-context-route). Local network checks may block assets. |
| Paired server | Share one `site` between the guard and a dedicated test server | Preserves asset caching and normal network loading. Protect every HTML response. |

Use UTF-8 HTML starting with `<!doctype html>`. HTML buffers may include a UTF-8 byte order mark. Invalid UTF-8 stops navigation with `DOC_UNSUPPORTED`. Only use trusted endpoints. Network requests can still leave the machine.

### Loopback files

Use `{ files: { '/': html }, loopbackFiles: true }` in the runner or `withGuard` for a separate origin per test. This reduced Edge shutdown time for short standalone tests on one Windows PC. Omit the option to keep the default `mock.invalid` origin.

Playwright still serves files from memory. The guard reserves a temporary TCP port on `127.0.0.1`, drops incoming connections without serving data and releases it after browser cleanup. The page sees an HTTPS origin with that port. Use relative URLs or read `guard.origin` for this run. A port separates origins but does not isolate cookies. Each guard uses fresh browser contexts.

With this option, `onClose` also reports `file-port`. In TypeScript, use `LoopbackCloseReport` or let the compiler infer the callback argument. The original `CloseReport` still covers the default setup.

Use this option only with trusted, self-contained files. It does not isolate all network traffic. For a real server or WebSockets, use the setup below.

### Paired server for Vite, caching and WebSockets

For a Node HTTP server, call `site.send(res, html)` after setting existing headers. For Vite, use this test-only configuration with the game's installed Vite.

```js
import { createServer } from 'vite'
import { chromium } from 'playwright'
import { createTestSite, withGuard } from 'playwright-pointer-lock-guard'

const site = createTestSite()
const server = await createServer({
  configFile: false, envFile: false,
  plugins: [{
    name: 'guard-for-tests', apply: 'serve', enforce: 'post',
    transformIndexHtml: { order: 'post', handler: html => site.html(html) }
  }],
  server: { host: '127.0.0.1', port: 0, open: false, headers: site.headers() }
})
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  await withGuard(chromium, { channel: 'msedge', site, origins: [origin] }, async guard => {
    const ctx = await guard.newContext()
    const page = await ctx.open('/')
    await ctx.verify(page)
    // Run the game's assertions here.
    await ctx.verifyFinal(page)
  })
} finally {
  await server.close()
}
```

Cover fallback documents, frames, form results and popups. Preserve existing plugins and policies. Use `site.headers(existingHeaders)` to combine policies. Keep the server on loopback and separate cache and output directories for concurrent runs.

## How it works

Each run starts a fresh headless browser. The context installs the simulation before game scripts. The document waits for the bootstrap check, and an additional Content Security Policy sandbox omits `allow-pointer-lock`. Initialization failures stop the test. There is no native fallback.

- **Diagnostics** — Pass `onStage(name)`, `onEvent(code)` and optionally `onClose(record)` to `withGuard`. A `MockFailure` may include the original exception in `cause`. Redact private paths and arguments before sharing.
- **Timeouts** — Browser launch has a 30-second deadline. The callback defaults to 60 seconds in the library and 420 seconds in the runner. Each context, the browser and the optional file port have separate 10-second close deadlines. Configure `timeoutMs` and `closeTimeoutMs` in the library.
- **Cleanup** — The guard closes contexts in parallel, then the browser, then the optional file port. A test error takes precedence over cleanup errors. Close your own servers after `withGuard` returns or throws. Use `ctx.close()` to flush video early.
- **Close reports** — `onClose` receives the resource, outcome, elapsed time and deadline in milliseconds. On timeout it observes the same close for up to two more seconds (at most the configured close timeout), including this wait in `elapsedMs`. A late result of `closed`, `failed` or `pending` leaves the timeout in effect. The library never relaunches the browser. The [optional launch retry](runner.md#browser-diagnostics) is specific to the Windows runner.

## Compatibility and tradeoffs

The following observations include **earlier personal builds** on Windows 11 with headless Edge. See the [public release tests](../INVESTIGATION.md#public-package-checks) for v0.1.0 results.

| Area | Limits |
| --- | --- |
| Input | Events are synthetic (`isTrusted === false`). Raw movement requests fail. Native cursor hiding, permissions, Escape, timing and hardware input need separate testing. |
| Frames and windows | Prefer separate guarded pages. Cross-origin frames, opaque sandbox frames and embedded objects are unsupported. A popup with an opener failed initialization. |
| Content policies | Existing restrictions still apply. Strict nonces, Trusted Types or parser-sensitive pages may block initialization. Keep security checks enabled. |
| Networking | Service workers are blocked. Test PWA caching and offline reload separately. Local WebSocket and Vite tests do not validate production services. |
| Recording | Use [Playwright video](https://playwright.dev/docs/videos) with its recording dependencies. In-page `MediaRecorder` produced an unplayable WebM in one test. |

Firefox and WebKit are outside the supported scope. See [test coverage](../README.md#test-coverage) for operating systems and coding agents.

## Development

Run these checks from a clean source checkout. Use `npm.cmd` in Windows PowerShell if script policy blocks `npm.ps1`. The [CI workflow](../.github/workflows/ci.yml) runs the first group on Ubuntu and Windows with Node.js 22 and 24.

```sh
npm ci --ignore-scripts
npm run format:check
npm run test:types
npm test
npm run test:package
```

The package check installs the tarball into a temporary project, tests imports and compiles TypeScript examples. On Windows, CI also prepares the standard Playwright cache and runs the following checks. The CMD test uses temporary profiles and runs parallel sessions with the installed runner. The final command exercises the standalone library with Headless Shell.

```powershell
node.exe node_modules/playwright/cli.js install --only-shell chromium
npm.cmd run test:installer
npm.cmd run test:cmd
npm.cmd run test:browser
```

To remove a standalone installation, retire the affected tests and run `npm uninstall -D playwright-pointer-lock-guard` in the consuming project. Keep Playwright if other tests use it.

## Updating Playwright

1. Review upstream changes. Pin the exact peer version in `package.json`. In a clean source copy on Windows, run `npm install --package-lock-only --ignore-scripts`. Check the registry URLs, integrity values, licenses, transitive packages and versions before running `npm ci --ignore-scripts`. Review any new dependencies before changing the installer.
2. From that clean directory, compute the two Windows tree fingerprints. Compare them against an independent extraction of the reviewed packages. Update `expected` in `installer/dependencies.mjs` and the version examples only after the contents agree. Retain the offline checks.

```sh
node --input-type=module -e "import {inventory} from './installer/files.mjs'; import {fingerprint} from './installer/dependencies.mjs'; for (const n of ['playwright','playwright-core']) console.log(n, fingerprint(inventory('node_modules/'+n)))"
```

3. Compare the Shell and FFmpeg revisions in `node_modules/playwright-core/browsers.json` with `installer/shell.mjs` and the [setup guide](runner.md#chromium-headless-shell). Compute both directory digests from a reviewed clean Windows x64 download. Check the temporary Winldd helper and its digest too. Update the fingerprints, registry paths and expected browser version together.
4. Run the [development checks](#development). Exercise normal setup with and without cached browser files, offline setup, verification and removal in separate [test profiles](runner.md#installation-options). Confirm that the runner uses its own browser files and rejects launch retries. Check video recording, instruction restoration and preservation of the shared cache. Recheck the library archive in a separate project.
