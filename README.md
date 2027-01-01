# playwright-pointer-lock-guard

[![Guard checks](https://github.com/StoB528/playwright-pointer-lock-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/StoB528/playwright-pointer-lock-guard/actions/workflows/ci.yml)
[![Release v0.1.3](https://img.shields.io/badge/release-v0.1.3-blue)](https://github.com/StoB528/playwright-pointer-lock-guard/releases/tag/v0.1.3)
[![MIT license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Test a browser game's camera controls without capturing the desktop cursor.**

Even a headless game test can leave the Windows cursor stuck in a small rectangle. This library simulates Pointer Lock inside Playwright while keeping your game's input code unchanged.

**[Download v0.1.3 ZIP](https://github.com/StoB528/playwright-pointer-lock-guard/releases/download/v0.1.3/playwright-pointer-lock-guard-v0.1.3.zip)** · [Release notes and SHA-256](https://github.com/StoB528/playwright-pointer-lock-guard/releases/tag/v0.1.3) · [Windows investigation](INVESTIGATION.md)

## Quick start

[Codex on Windows](#codex-on-windows) · [Playwright without Codex](#playwright-without-codex) · [Test coverage](#test-coverage)

### Codex on Windows

Requires Windows 11, [Node.js 22+ with npm](https://nodejs.org/en/download), Microsoft Edge and a local Codex installation.

1. Stop running game tests. Extract the entire ZIP and review the files.
2. Run **`Install.cmd`** as your usual Windows user. Check the paths, enter **Y** and wait for `SUCCESS: install`.
3. Start a **new Codex chat** and ask it to test your game. Check that it scanned the project and used the installed `runner/run.mjs`.

The installer backs up your personal `AGENTS.md` if present and adds a marked section. Codex may skip the runner. [Check the result](docs/runner.md#check-the-result) on your first run.

| Task | Command |
| --- | --- |
| Check the installation and run a simulated test in Edge | `Verify.cmd` |
| Remove the runner and its instructions after stopping tests | `Uninstall.cmd` |

Both maintenance commands are in `%LOCALAPPDATA%\PlaywrightPointerLockGuard`. [Setup, logs and recovery](docs/runner.md) · [Projects with a Vite config](docs/runner.md#projects-with-a-vite-config)

### Playwright without Codex

Skip the Windows installer. With Node.js 22+, npm and Edge, try the [sample](examples/demo.mjs) from the extracted folder.

```sh
npm ci --ignore-scripts
npm run demo -- msedge
```

To use the library in another project, build the local package with `npm pack --ignore-scripts`. Then run this in your test project, adjusting the path as needed.

```sh
npm install --save-dev playwright@1.65.1 ../playwright-pointer-lock-guard/playwright-pointer-lock-guard-0.1.3.tgz
```

[See a `withGuard` example](docs/playwright.md#example) · [Slow Edge shutdown with in-memory files](docs/playwright.md#loopback-files)

## Test coverage

See the [v0.1.3 release notes](https://github.com/StoB528/playwright-pointer-lock-guard/releases/tag/v0.1.3) for the checks on this build. The [runner guide](docs/runner.md#browser-diagnostics) explains the startup and shutdown diagnostics.

The results below are for **v0.1.2**. Desktop tests used headless Microsoft Edge 159.0.4402.78, Playwright 1.65.1 and Node.js 22.21.0.

| Environment | Checks |
| --- | --- |
| One Windows 11 PC | Installation, verification, removal and settings restoration. A new subagent in the Codex desktop app recognized the runner instructions. The installed runner passed the simulated camera test. |
| CI on Windows and Ubuntu | Node.js 22 and 24. Formatting, types, unit tests and the packed library. |
| Additional Windows CI checks | Installer, CMD launchers, headless Edge and parallel sessions. |

**Untested with v0.1.2**

- macOS and browsers other than Edge
- Browser automation and desktop cursor behavior on Linux
- Automatic runner selection in the standalone Codex CLI or in a new chat in a separate project
- Integration with other coding agents

## How it works

The guard installs the simulation before game scripts run. An extra browser sandbox policy blocks native Pointer Lock in the test page. Tests can request a lock, move the camera and release the lock.

- Only trusted tests using the runner or `withGuard` are covered. If the runner stops, check the [scan results](docs/runner.md#scan-results) or [failure report](docs/runner.md#failed-runs). Stop on guard or cleanup failures. Never retry unguarded.
- Synthetic events cannot verify native permissions, cursor hiding or physical input. See [compatibility limits](docs/playwright.md#compatibility-and-tradeoffs).
- The guard has no telemetry. Installation normally uses npm. Games and browsers can still access the network.

## Development

[Run the checks](docs/playwright.md#development) · [Update Playwright](docs/playwright.md#updating-playwright) · [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE). Playwright and Playwright Core use [Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE). This is an independent community project.
