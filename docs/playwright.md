# Playwright integration

Use the [installation instructions and minimal example](../README.md#playwright-without-codex) first. The guard is test infrastructure. Keep the game and the shipped build free of the simulation.

## Test lifecycle

Use optional `onStage(name)` on `withGuard` for setup progress and `onEvent(code)` for audit codes. A `MockFailure` can include an original exception in `cause`. Playwright exceptions can include browser arguments and private paths. Keep raw errors local and redact them before sharing diagnostic information.

Replace direct `chromium.launch` calls inside **every** test entry point. Use `ctx.open` for new pages, `await ctx.verify(page)` after navigation, reload and popup loads, and `requireLock` at each expected acquisition. Check release and the game outcome too. Use normal Playwright input while unlocked. A 2D game needs no lock assertions. Normal mouse moves and clicks can still generate extra movement during a simulated lock. Use `moveRelative` for aiming and a keyboard action for menus when appropriate.

Before returning, call `await ctx.verifyFinal(page)` once per context with an open page. The Windows runner does this automatically. Direct users must call it explicitly. It checks initialization, the context ID, simulated errors, pending operations, locks and uncaught page exceptions. The result has the selected main frame's `state`, an array of all open `frames` and the number of open `pages`. This is a snapshot. Check game behavior and release before closing a page or navigating away. The intermediate `verify` check allows a held lock.

TypeScript projects using NodeNext can import `GuardOptions`, `GuardContext`, `MockState` and `FinalVerification` as types from the package root. Include Node.js types in the consuming project.

### Paired server for Vite, caching and WebSockets

Use a dedicated loopback test server. Pass the **same** `site` to the server and wrapper. Every HTML response must have both the additional policy and the guarded bootstrap, including fallback pages, same-origin frames, form results and popups. For plain Node HTTP use `site.send(res, html)` after setting existing headers. For Vite put the following in the Node test runner only, with `vite` installed by the game.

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

This example assumes an otherwise unconfigured Vite app. Preserve existing plugins, headers, CSP and security rules when adapting it. Use `site.headers(existingHeaders)` to combine policies. Do not ship the plugin in a build, expose the server, navigate to unguarded documents or use an unrestricted proxy. Use distinct cache and output directories for concurrent runs.

## How it works

- `withGuard` launches a fresh headless browser. `guard.newContext` installs a simulation before page scripts. Guarded HTML stays inert until a matching bootstrap check passes. An additional CSP sandbox omits `allow-pointer-lock`. Registration, integrity and simulated denial failures stop the run. There is no native fallback. Keep errors fatal.
- `inspectMock(pageOrFrame)` exposes `requests`, `acquired`, `released`, `errors`, `moves` and `locked`. `requireLock(pageOrFrame, css, timeoutMs)` checks the current target with a 2 s default. `moveRelative` dispatches a bubbling `mousemove` with signed integer deltas. Call `ctx.verify` on a Page. Use `ctx.open('/', { prepare })` only for trusted setup before navigation. Do not navigate in `prepare`.
- `timeoutMs` on the wrapper defaults to 60,000. The runner uses 420,000 by default. Browser launch has its own 30-second limit. After the callback, the wrapper closes contexts in parallel, then the browser. Each close has a separate `closeTimeoutMs` deadline (10,000 by default). `CLOSE_TIMEOUT` means cleanup could not be confirmed. A timeout cannot cancel arbitrary Node.js code or guarantee process termination. The original test error takes precedence if cleanup also fails. Track both through `onEvent`. Use `ctx.close()` to flush video early. Clean up your own servers, timers and files. Do not attach to existing sessions or create raw contexts from a Page.
- For offline HTML fixtures use `files: { '/': html }` with a string, or `files: { '/': { type: 'text/html', body: Buffer.from(html) } }`. Documents must start with `<!doctype html>`. An HTML buffer can have a UTF-8 byte order mark. Invalid UTF-8 stops navigation with `DOC_UNSUPPORTED`. Binary assets such as images retain their original bytes.
- For existing servers without `site`, the wrapper routes documents, accepts an explicit list of exact HTTPS or loopback HTTP origins and requires UTF-8, status 200, standard `<!doctype html>` and no redirects. [Playwright routing disables the HTTP cache](https://playwright.dev/docs/api/class-browsercontext#browser-context-route). Browser local-network checks may block subresources in this mode. The paired server keeps normal network loading and caching of assets. Neither mode is a network firewall. Use test endpoints only.

## Compatibility and tradeoffs

The compatibility observations below come from tests of the library in the earlier personal setup on Windows 11, Node 22.21.0, Playwright 1.65.1 and headless Edge 159.0.4402.78. Some tests ran on an isolated desktop. See the [interactive desktop measurements](../INVESTIGATION.md) for the subset observed on the Windows input desktop.

| Area | Scope in 0.1.0 |
| --- | --- |
| Networking and assets | Paired mode passed local two-page WebSocket exchange, Vite HMR, CORS POST, cross-port image, font, audio and video decoding, GLB, glTF and cache reuse. Existing CSP and CORS still apply. No production multiplayer or CDN validation. |
| Frames and windows | Same-origin iframe, form, attachment download and same-origin `noopener` popup tested. An opener-linked popup failed initialization. Cross-origin frames, opaque sandbox frames and embedded objects are unsupported. Use separate guarded pages. |
| Recording | Screenshots, [Playwright video](https://playwright.dev/docs/videos) and reading a `canvas.captureStream()` frame worked. In-page `MediaRecorder` produced an unplayable WebM here. Prefer `recordVideo` with Playwright's video dependencies. |
| Offline | Service workers are blocked. A loaded scene survived a temporary offline interval. Service-worker startup, PWA caching and offline reload need separate isolation. |
| CSP | Policies are additive. Routed mode tested with `script-src 'self'`. Paired mode needs its inline bootstrap to be permitted. Strict nonce-only policies, Trusted Types or parser-sensitive pages may fail. Do not disable security checks to make tests pass. |
| Fidelity | Synthetic events have `isTrusted === false`. No true cursor hiding, raw movement, hardware timing, native retargeting, permission, activation or Escape guarantees. Raw movement requests fail. No shadow-root or pointer-event emulation. Assert game state and keep native checks in a dedicated isolated environment. |

Other OSes, browser builds and AI tools are unverified. Firefox and WebKit are outside the supported scope.

## Updating Playwright

1. Review upstream changes. Pin the exact peer version in `package.json`. In a clean source copy on Windows, run `npm install --package-lock-only --ignore-scripts`. Check the registry URLs, integrity values, licenses, transitive packages and versions before running `npm ci --ignore-scripts`. Review any new dependencies before changing the installer.
2. From that clean directory, compute the two Windows tree fingerprints. Compare them against an independent extraction of the reviewed packages. Update `expected` in `installer/dependencies.mjs` and the version examples only after the contents agree. Retain the offline checks.

```sh
node --input-type=module -e "import {inventory} from './installer/files.mjs'; import {fingerprint} from './installer/dependencies.mjs'; for (const n of ['playwright','playwright-core']) console.log(n, fingerprint(inventory('node_modules/'+n)))"
```

3. Run the [development checks](../README.md#development). Exercise fresh and offline installs, verification and removal under separate [test profiles](runner.md#installation-options). Confirm that only runtime dependencies were deployed and that the original instructions were restored. Recheck the local library archive in a separate project.
