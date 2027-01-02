# Changelog

## 0.1.4

- The Codex runner on Windows 11 x64 now uses its own Chromium Headless Shell. Edge is no longer required.
- `Install.cmd` verifies and copies Shell and FFmpeg from the standard Playwright cache or downloads them into the installation. Offline setup requires a matching cache. Removal leaves shared files intact.
- Report the Shell version and require a clean exit and temporary profile removal. The runner rejects `retryLaunch: true`. Standalone library channels, the API and Pointer Lock protections are unchanged.

## 0.1.3

- Use a reserved loopback port for the Windows installation and verification samples to reduce slow Edge shutdowns.
- Add `loopbackFiles: true` for self-contained tests in the runner and `withGuard`. Existing `files` tests keep their original URL by default.
- Report port cleanup separately as `file-port`. The browser timeout and Pointer Lock checks are unchanged.

## 0.1.2

- Show scan findings with file names, reasons and source locations when available. Distinguish `SCAN_BLOCKED` from `SCAN_ERROR` and document when to correct a finding and scan again.
- Report launch attempts, timing, environment hints and the observed Edge process state in local runner results.
- Distinguish context, browser and server shutdown. Record late completion without clearing a missed deadline.
- Support one opt-in launch retry before page creation after a confirmed clean early exit on Windows. Never replay a scenario automatically.
- Clarify read-only diagnosis and retry limits in the installed Codex instructions.

## 0.1.1

- Save a local `failed.json` for failed runner scenarios, including the stage, error type, guard events and cleanup status. Successful runs still produce only `verified.json`.
- Check open pages and frames after a scenario exception. Distinguish a failed assertion or action timeout from a guard failure, an expired test deadline or incomplete cleanup.
- Explain when a corrected test can run again under the guard. The runner never retries automatically.
- Report `VITE_CONFIG_FOUND` with setup options. After reviewing a project's Vite config, use `ignoreViteConfig: true` to run a test that does not need it.
- Keep `.env` loading disabled without a deprecation warning on Vite 8.

## 0.1.0

First public version.

- Simulate Pointer Lock acquisition, relative mouse movement and release in trusted Playwright tests.
- Check initialization before running game scripts and add a test-only Content Security Policy sandbox.
- Support in-memory HTML as a string or a UTF-8 buffer, routed test documents and paired local servers. Preserve binary assets unchanged.
- Provide a per-user Windows installer, verification and removal for Codex users.
- Keep bounded local diagnostics, including startup failures caused by incomplete extraction or invalid package metadata. Preserve child exit codes and Playwright error causes in interactive and unattended Windows commands.
- Allow isolated installer checks without replacing the Windows user profile or temporary directory.
- Include a shared scenario runner, a scanner for existing browser launchers and separate result directories for concurrent tests.
- Verify every open page and frame, outstanding mock operations and uncaught page errors before recording success. Bound shutdown waits and preserve the original failure.
- Protect installation changes with exclusive access, checked backups and recovery records. Reject maintenance commands aimed at the wrong profile.
- Provide TypeScript declarations and continuous integration for the packed library, runner and isolated Windows commands.
- Document the [Windows observations](INVESTIGATION.md) and [compatibility limits](docs/playwright.md#compatibility-and-tradeoffs).
