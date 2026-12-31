# Cursor confinement during headless game tests on Windows

On one Windows 11 PC, the cursor sometimes jumped to the center of a small rectangle and stayed inside it while another app was in the foreground. The timing and geometry pointed to a game requesting [Pointer Lock](https://www.w3.org/TR/pointerlock-2/) in headless Edge. We could not identify the process that confined the cursor.

## What we observed

The Codex desktop app ran a project's Node.js tests through a shell. The tests launched [Microsoft Edge through Playwright](https://playwright.dev/docs/browsers#google-chrome--microsoft-edge). A hidden Edge instance was present at **all 31 observed starts of confinement**.

A read-only observer sampled the cursor's allowed area with [GetClipCursor](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getclipcursor) and its position with [GetCursorPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getcursorpos) about every 30 ms. The display was 2560 × 1440 at 100% scaling.

| Playwright viewport | Outer rectangle | Inner rectangle | Center on screen |
| --- | --- | --- | --- |
| 1280 × 720 | 1280 × 720 | 1270 × 710 | (662, 450) |
| 1366 × 768 | 1366 × 768 | 1356 × 758 | (705, 474) |

- Each inner rectangle was **inset by 5 pixels** on every side. During overlapping tests, the cursor jumped between the two centers. A hidden Edge rendering window matched the larger outer rectangle exactly.
- In five autoplay runs, we first observed confinement **within 21 ms** of the timestamp recorded after clicking the canvas. It also occurred on all 14 observed reacquisitions after resuming play. The cursor was at the center in 16 of the 19 events.

Chromium's Windows code includes a [five-pixel inset](https://github.com/chromium/chromium/blob/main/ui/views/widget/desktop_aura/desktop_window_tree_host_win.cc#L97-L121), a [full-bounds clip update](https://github.com/chromium/chromium/blob/main/content/browser/renderer_host/render_widget_host_view_aura.cc#L1315-L1321) and [conditional recentering](https://github.com/chromium/chromium/blob/main/content/browser/renderer_host/render_widget_host_view_event_handler.cc#L842-L876). These could explain the pattern. The samples cannot tell us which code ran or measure API latency.

## Earlier experiments

The prototype [initialized the simulation before game scripts](https://playwright.dev/docs/api/class-browsercontext#browser-context-add-init-script) and used a [CSP sandbox](https://www.w3.org/TR/CSP3/#directive-sandbox) without `allow-pointer-lock`. Six runs completed 24 simulated lock and release cycles with no observed changes to the Windows cursor bounds. Several safeguards changed together, so the comparison cannot isolate the effect of any one change.

An earlier **personal build** shared the public release's version number, 0.1.0. A new Codex desktop chat selected its wrapper and completed a maze test. An observer recorded no changes to cursor bounds across 45,413 samples over about 24 minutes. Those figures apply only to the personal build.

## Public package checks

The **v0.1.0 release ZIP** was tested on the same Windows 11 PC with Node.js 22.21.0, Playwright 1.65.1 and headless Edge 159.0.4402.78. Installation, verification, two parallel sessions and removal passed in both an isolated profile and the default Codex profile. Removal restored the original instructions byte for byte.

After installing the downloaded ZIP, we ran two more tests with **simulated Pointer Lock** in the Codex desktop app.

| Test | Game behavior | Windows cursor observations |
| --- | --- | --- |
| Bundled sample | The camera turned while locked, stayed still on input after release and turned again after reacquisition. | All 312 samples over 9.88 seconds showed full desktop bounds. The longest gap was 33 ms. |
| New maze | Looking in four directions, WASD movement, pause and resume passed. | No cursor measurements taken. |

A fresh Codex subagent built and tested the maze. The prompt asked it to follow personal instructions and omitted the guard's name, path and commands. It selected the installed runner. Both tests finished with no errors, pending operations or remaining locks.

These checks leave out a separate user-created chat in another project, the standalone Codex CLI and other coding agents. No desktop cursor tests ran on macOS or Linux. Sampling can miss brief changes, and simulation cannot validate native Pointer Lock.

## Related reports

[Codex #69794](https://github.com/openai/codex/issues/69794), [OpenCode #45171](https://github.com/anomalyco/opencode/issues/45171) and [OpenCode #57732](https://github.com/anomalyco/opencode/issues/57732) describe similar symptoms. A common cause remains unconfirmed.
