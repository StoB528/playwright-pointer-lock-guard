# Cursor confinement during headless game tests on Windows

This independent case study covers one Windows 11 system with a 2560 × 1440 display at 100% scaling. The evidence suggests a game’s Pointer Lock requests contributed to cursor confinement. The process that set the clip remains unknown.

These measurements predate the public installer. The personal build and the public project share a version number. The desktop observations below describe the personal build and its predecessors only.

## What happened during normal development

While another application was in the foreground, the cursor sometimes jumped to a point on the desktop and could move only within a smaller rectangle. A read-only observer sampled [GetClipCursor](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getclipcursor) and [GetCursorPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getcursorpos) about every 30 ms.

The process tree led from the Codex desktop app through its shell to a project's Node.js tests. The tests launched [headless Microsoft Edge through Playwright](https://playwright.dev/docs/browsers#google-chrome--microsoft-edge). A hidden Edge instance was present at all 31 observed starts of confinement. There was no evidence of direct launch by the built-in browser or Computer Use.

### The clip followed the viewport

Coordinates are screen pixels in left, top, right, bottom order. Each inner rectangle was inset by **5 px on all four sides**.

| Playwright viewport | Outer clip | Inner clip | Inner size | Shared center |
| --- | --- | --- | --- | --- |
| 1280 × 720 | (22, 90, 1302, 810) | (27, 95, 1297, 805) | 1270 × 710 | (662, 450) |
| 1366 × 768 | (22, 90, 1388, 858) | (27, 95, 1383, 853) | 1356 × 758 | (705, 474) |

During overlapping tests the clip changed from the smaller inner rectangle to the larger one. The cursor jumped from (662, 450) to (705, 474). About 768 ms later the clip expanded to 1366 × 768. A hidden Edge rendering child window (`Chrome_RenderWidgetHostHWND`) matched that outer rectangle on every edge. Two other observed render windows remained 1280 × 720.

### The timing matched game actions

The game requests [Pointer Lock](https://www.w3.org/TR/pointerlock-2/) on a short canvas click and again on resume. In five completed autoplay runs, the first recorded game state showed a lock. The first restricted sample in each run showed a 1270 × 710 clip and the cursor at its exact center. Subtracting the timestamp logged immediately after the click from the observed clip onset gave −7, −1, −2, +14 and +21 ms.

All 14 observed reacquisitions after returning from an in-game menu had a distinct clip onset 156–286 ms before the estimated first locked sample. In total, the cursor matched the rectangle's center in 16 of the 19 start and resume events. These intervals compare sampled states. They cannot measure API latency. Concurrent tests and unidentified processes prevent attribution of every incident.

## Protected comparison with an earlier prototype

**The earlier prototype recorded 24 simulated acquisitions, 24 releases and zero observed Windows clip changes.** These results do not validate the current package.

A separate launcher ran a copy of the game on the same machine. Window enumeration and thread checks placed all six headless Edge instances on the actual Windows input desktop. The figures exclude isolated-desktop runs. The prototype [installed the simulation before game scripts](https://playwright.dev/docs/api/class-browsercontext#browser-context-add-init-script), verified initialization and applied a test-only [CSP sandbox](https://www.w3.org/TR/CSP3/#directive-sandbox) without `allow-pointer-lock`.

Six runs passed across 1280 × 720, 1366 × 768 and 1152 × 648, including a concurrent pair and five minutes of autoplay. Checks covered rendered camera angles, movement, pickup, shop return, resume and reload.

One observer took 12,238 samples over roughly 386 seconds. Another took 11,888 samples over an overlapping interval. Both recorded zero clip changes, zero detected large jumps and zero failed cursor reads. Their longest gaps were 552 ms and 259 ms respectively. The gaps ended before the concurrent pair's first lock-triggering clicks. Shorter events between samples could have gone undetected.

The launcher, some test and game code, and multiple safeguards changed together. No deliberate native-lock trial was run on the interactive desktop. The comparison cannot isolate the simulation's effect, establish native input fidelity or guarantee protection across launch paths.

## Personal build 0.1.0 and desktop acceptance

In a separate input-desktop series, the personal 0.1.0 candidate completed six runs with 24 simulated lock and release pairs, including two concurrent runs with 7.8 seconds of overlapping activity. A 300.42-second autoplay run performed 188 actions. Across 11,953 samples over 376.8 seconds the observer detected zero clip changes or large jumps.

After local installation, a new Codex desktop chat started in an empty directory. The user reported giving no guard-specific prompt. Personal instructions directed the agent to a local wrapper. Tool records show a directory scan and three invocations through that wrapper. The first failed during browser startup. The second reached the simulation and failed an assertion while release was pending. The scenario then waited for the document to report release before checking the simulated state.

The final run recorded MOCK_READY followed by CLOSED, two requests, two simulated acquisitions and releases, 14 relative moves, zero recorded errors and no remaining lock. The game reported changes in yaw, pitch and position, stopped at a wall, paused, resumed and reached the goal in 17.61 seconds of game time. The game retained its native Pointer Lock calls.

The input-desktop observer enumerated hidden Edge windows for the second and third attempts. The first browser's desktop was undetermined. A separate process observer saw three new browser roots consistent with the three attempts. Existing connections and short-lived processes could escape detection. Across 45,413 cursor samples over about 24 minutes, no clip change or jump of at least 360 pixels was detected. Both sampling gaps above 180 ms (958 and 189 ms) occurred after testing.

This is one case of automatic selection using local instructions and a separate wrapper. It does not establish universal enforcement, native Pointer Lock behavior or a product fix.

## Public package checks

The public candidate builds on the earlier simulation and scanner. The wrapper preserves underlying errors and reports setup stages. Library tests include a native-method stand-in that detects accidental forwarding and injected failures during launch, context creation and initialization.

An isolated Windows file-lifecycle test used verified local dependency copies and a stand-in for the browser check. It covered installation, duplicate installs, restoration, user edits, conflicts and simulated failure. The installed and extracted removal commands both worked on test profiles. In a separate attempt using the actual install command, the restricted environment returned BROWSER_START before a protected page opened. Setup stopped before committing instructions. No unguarded retry was made.

During a separate Windows installation attempt, npm retrieved both pinned packages. The check stopped after the runner created its output folder. The original error was lost. In a controlled comparison through the installed personal runner, the public sample passed with normal Windows settings, including two simulated acquisitions, movements and releases. With the profile and temporary directory variables redirected together, Edge started a process but Playwright reported BROWSER_START. This comparison cannot identify a single variable or prove the original failure had the same cause.

An earlier candidate then passed a normal Windows trial followed by a default-profile install, verification, parallel checks and removal. This time the trial changed only installation and configuration targets and the npm cache. Across eight sessions the sample completed 16 simulated acquisitions, relative movements and releases with the expected camera changes. Both instruction files were restored. The first failure's cause remains uncertain.

Review after that trial found two gaps. A concurrent edit immediately after replacing the instructions could leave a reference to a removed runner. A final check of just the primary document could miss a lock in a child frame. The current source adds interrupted-operation recovery, checks across pages and frames, and separate shutdown deadlines. Local tests cover concurrent edits, interruptions, stuck cleanup and error propagation. Guarded Edge tests on the same Windows system detected an outstanding simulated lock inside another page's iframe and an uncaught error on a page closed before verification.

After those fixes, a second Windows trial used the default Codex profile. Installation and verification each ran one headless Edge session, followed by two sessions in parallel. The four sessions completed eight simulated acquisitions, eight relative movements with camera checks and eight releases. No mock errors, pending operations or locks remained. Removal restored the original instructions byte for byte.

That trial used a build from before the startup diagnostics and HTML buffer changes. We test revised builds separately. See the release notes for the checks performed on a particular ZIP. These tests do not establish automatic selection in a new Codex session, native Pointer Lock behavior or absence of cursor effects on other machines.

## Possible mechanism and related reports

Chromium's Windows code includes a [five-pixel inset](https://github.com/chromium/chromium/blob/main/ui/views/widget/desktop_aura/desktop_window_tree_host_win.cc#L97-L121), a [full-bounds clip update](https://github.com/chromium/chromium/blob/main/content/browser/renderer_host/render_widget_host_view_aura.cc#L1315-L1321) and [conditional recentering](https://github.com/chromium/chromium/blob/main/content/browser/renderer_host/render_widget_host_view_event_handler.cc#L842-L876). These paths could explain the pattern. Public source cannot establish which code ran in the installed Edge build, and `GetClipCursor` returns no caller identity.

[Codex #69794](https://github.com/openai/codex/issues/69794) reports a similar inset and center movement at a different origin. [OpenCode #45171](https://github.com/anomalyco/opencode/issues/45171) reports the same 1280 × 720 pair, while [OpenCode #57732](https://github.com/anomalyco/opencode/issues/57732) describes a clip starting at (0, 0). The reports alone cannot establish a common cause.
