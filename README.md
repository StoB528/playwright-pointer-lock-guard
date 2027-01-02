# playwright-pointer-lock-guard

[![Guard checks](https://github.com/StoB528/playwright-pointer-lock-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/StoB528/playwright-pointer-lock-guard/actions/workflows/ci.yml)
[![Release v0.1.4](https://img.shields.io/badge/release-v0.1.4-blue)](https://github.com/StoB528/playwright-pointer-lock-guard/releases/tag/v0.1.4)
[![MIT license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Test a browser game's camera controls without capturing the desktop cursor.**

Even a headless game test can leave the Windows cursor stuck in a small rectangle. This library simulates Pointer Lock inside Playwright while keeping your game's input code unchanged.

**[Download v0.1.4 ZIP](https://github.com/StoB528/playwright-pointer-lock-guard/releases/download/v0.1.4/playwright-pointer-lock-guard-v0.1.4.zip)** · [Release notes and SHA-256](https://github.com/StoB528/playwright-pointer-lock-guard/releases/tag/v0.1.4) · [Windows investigation](INVESTIGATION.md)

## Quick start

[Codex on Windows](#codex-on-windows) · [Playwright without Codex](#playwright-without-codex) · [Test coverage](#test-coverage)

### Codex on Windows

Requires Windows 11 x64, [Node.js 22+ with npm](https://nodejs.org/en/download) and a local Codex installation. Allow about **291 MiB plus temporary space**. Setup prepares its own [Chromium Headless Shell and FFmpeg](docs/runner.md#chromium-headless-shell) automatically. Edge is no longer required.

1. Stop running game tests. Extract the entire ZIP and review the files.
2. Run **`Install.cmd`** as your usual Windows user. Check the paths, enter **Y** and wait for `SUCCESS: install`.
3. Start a **new Codex chat** and ask it to test your game. Check that it scanned the project and used the installed `runner/run.mjs`.

The installer backs up your personal `AGENTS.md` if present and adds a marked section. Codex may skip the runner. [Check the result](docs/runner.md#check-the-result) on your first run.

| Task | Command |
| --- | --- |
| Check the installation and run a simulated test in Headless Shell | `Verify.cmd` |
| Remove the runner and its instructions after stopping tests | `Uninstall.cmd` |

Both maintenance commands are in `%LOCALAPPDATA%\PlaywrightPointerLockGuard`. [Setup, logs and recovery](docs/runner.md) · [Projects with a Vite config](docs/runner.md#projects-with-a-vite-config)

### Playwright without Codex

The standalone library keeps your project's browser selection. To try the [sample](examples/demo.mjs) with Node.js 22+ and npm, run these commands in the extracted folder.

```sh
npm ci --ignore-scripts
node node_modules/playwright/cli.js install --only-shell chromium
npm run demo
```

To use the library in another project, build the local package with `npm pack --ignore-scripts`. Then run this in your test project, adjusting the path as needed.

```sh
npm install --save-dev playwright@1.65.1 ../playwright-pointer-lock-guard/playwright-pointer-lock-guard-0.1.4.tgz
```

[See a `withGuard` example](docs/playwright.md#example) · [Slow Edge shutdown with in-memory files](docs/playwright.md#loopback-files)

## Test coverage

The Codex runner targets **Windows 11 x64**. It does not support macOS or Linux. See the [v0.1.4 release notes](https://github.com/StoB528/playwright-pointer-lock-guard/releases/tag/v0.1.4) for checks on this build.

| Scope | Coverage |
| --- | --- |
| Earlier comparison on one Windows 11 x64 PC | Headless Shell passed a simulated camera test with WebGL 2 and recording in an isolated Codex environment. The v0.1.3 installer used Edge. |
| CI on Windows and Ubuntu | Node.js 22 and 24. Formatting, types, unit tests and the packed library. |
| Additional Windows CI steps | Installer, CMD commands, parallel runner sessions and standalone library tests with Headless Shell. |

Browser automation on macOS and Linux, automatic runner selection in the standalone Codex CLI and integration with other coding agents remain unverified.

## How it works

The guard installs the simulation before game scripts run. An extra browser sandbox policy blocks native Pointer Lock in the test page. Tests can request a lock, move the camera and release the lock.

- Only trusted tests using the runner or `withGuard` are covered. If the runner stops, check the [scan results](docs/runner.md#scan-results) or [failure report](docs/runner.md#failed-runs). Stop on guard or cleanup failures. Never retry unguarded.
- Synthetic events cannot verify native permissions, cursor hiding or physical input. See [compatibility limits](docs/playwright.md#compatibility-and-tradeoffs).
- The guard has no telemetry. Setup normally contacts npm and may download browser files through Playwright. Games and browsers can still access the network.

## Development

[Run the checks](docs/playwright.md#development) · [Update Playwright](docs/playwright.md#updating-playwright) · [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE). Playwright and Playwright Core use [Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE). This is an independent community project.
