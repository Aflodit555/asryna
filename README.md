# Asryna

Asryna is a Live2D AI companion for Windows. It holds streaming conversations, can speak its replies aloud, remembers conversations and shared desktop/media experiences, and can inspect your active window, playing media, or an explicitly authorized read-only workspace folder when enabled. You choose the model services it uses.

Asryna, formerly known as Project Aisling, takes its new name with the v0.4.2 release. Existing profiles, conversations, permissions and vault links keep their original storage identifiers.

**v0.4.4** · Windows x64 desktop app and browser development preview. See the [changelog](CHANGELOG.md).

See the [v0.4.0 Memory baseline verification](docs/release-v0.4.0.md) for the earlier Note v2 and Obsidian results, and `docs/research/` for v0.4.1 perception, latency, memory recall, and workspace verification records. Long-term model quality and installer distribution require separate validation.

## What you can do

- **Chat** with a Live2D character with gaze, expression, speech-driven mouth animation, and streaming responses. Switch between saved conversations, attach images to image-capable chat models, and configure the chat service in **Settings → Consciousness**. Verified DashScope / Alibaba MaaS routes use non-thinking streaming defaults and report streamed token usage.
- **Use Memory & Experiential Recall** in **Settings → Memory**. Memory starts off; turning on **Enable memory** unifies Note v2 formation, organization, and recall backed by LadybugDB and original evidence. Configure DashScope Embedding credentials (reused or dedicated) directly on the page. Optionally authorize **Observation memory** (with an explicit consent dialog) so factual desktop and media observations can be deduplicated, embedded (on same-host verified routes), and recalled naturally across sessions and languages. Revoking **Observation memory** stops new observation memory writes and initiates erasure of stored observation notes and embeddings. **Obsidian mirror** exports managed Markdown notes and links to a selected vault. See [Memory](docs/memory.md) and [Obsidian Mirror](docs/obsidian-memory-mirror.md).
- **Listen to replies** with **Browser / System Voice** or **Alibaba (DashScope TTS)** in **Settings → Speech**. Configure Alibaba credentials in that page if you choose that service.

## Install and update on Windows

1. Download `Asryna-Setup-0.4.4-x64.exe` from [GitHub Releases](https://github.com/Aflodit555/asryna/releases/latest).
2. Run the installer on Windows 10 or 11 (64-bit). Use the default folder or select a dedicated, empty folder your account can write to. The app includes its desktop runtime.
3. Open Asryna from the Start menu. The current installer is unsigned, so Windows may show a SmartScreen warning.

Already installed? Open **Settings → General → Check for updates**. If an update is available, choose **Download now**, then **Restart and update** when the download finishes. Your settings, conversations and memory are kept. For a manual upgrade, quit Asryna and run the new installer.

## Desktop Awareness & Controlled Read-Only Workspace

Asryna uses a unified Tool Calling pipeline (`inspect_desktop`, `get_playing_media`) for interactive environment questions while preserving **TypeSafe / Jev** 1Hz background perception and shared `SituationWorkingState` context:

- **On-demand Desktop & Webpage Perception**: `inspect_desktop` uses text-first UI Automation (reusing fresh 1Hz snapshots when available) and captures a fresh window JPEG only when visual appearance is needed or UIA text is unavailable (on image-capable chat routes). Historical live replies are structurally marked stale so state-change follow-ups fetch fresh evidence instead of guessing from earlier turns.
- **Live Media Perception**: `get_playing_media` reads fresh Windows playback-session metadata on each request. If no session is playing or multiple sessions are ambiguous, Asryna reports that playback could not be confirmed rather than guessing.
- **Controlled Read-Only Workspace Files (Optional)**: Under **Settings → Desktop Awareness → Advanced**, you can explicitly choose a local **Workspace folder (read-only)** (off / fail-closed by default) or revoke it at any time. When enabled, `list_workspace_files` and `read_workspace_file` run inside Electron’s main process with canonical path & junction containment, sensitive filename and inline secret redaction, binary guards, and strict size/line bounds.
- **Explicit Scope Boundaries**: File writing, deletion, command execution, GUI automation, and general Computer Use are **not** implemented.

### Enable it and choose what to share

1. Open **Settings → Desktop Awareness** and select **Enable desktop awareness**. Desktop Awareness starts off. On the first enable attempt, read the agreement, check the confirmation box, and select **Agree and enable**. You can select **Not now** to leave it off.
2. Electron’s main process verifies saved consent before enabling collection. Consent is bound to the configured chat route (`redirect: 'error'` is enforced on desktop evidence requests). Changing provider, endpoint, or model requires re-reviewing consent.
3. The page provides a **TypeSafe / Jev API Key** field for background attention, **Autonomous delivery cooldown** (default 30s, range 10–180s), and an **Advanced** section containing the optional **Workspace folder (read-only)** selector and revoke control.

Asryna collects and filters observations locally. Turning off **Enable desktop awareness** stops new collection and sharing immediately. See [Desktop Awareness and data flow](docs/autonomous-speaking.md) and the [Desktop host guide](docs/desktop-host.md).

## Run from source and stage for Windows

Asryna initializes a fresh local desktop profile automatically on first launch while preserving continuity for existing `-note-v2` profiles. You can also run from source or build an unsigned Windows x64 installer. Review the [Live2D resource requirements](apps/stage-web/public/live2d/README.md) before building or sharing a copy.

Use Node.js 22.12 or later and the pnpm version pinned in [package.json](package.json). Desktop native collection also requires Windows, CMake 3.25+, MSVC with C++23 support, and the Windows SDK.

```powershell
git submodule update --init
pnpm install --frozen-lockfile
cmake -S external/kernel_c -B external/kernel_c/build
cmake --build external/kernel_c/build --config Release
```

Development commands default to an isolated profile (or explicit `AISLING_DEV_PROFILE`) so testing does not touch your personal desktop profile. Read the [Desktop host guide](docs/desktop-host.md#启动与构建) for profile rules, Worker preparation, and startup diagnostics.

| Command | What it runs |
| --- | --- |
| `pnpm dev:desktop` | Windows Desktop with a local Vite development server in an isolated dev profile. `pnpm start` uses this same route. |
| `pnpm start:desktop` | Builds the renderer and opens the same Desktop app via `aisling://stage` without Vite. |
| `pnpm start:user` / `pnpm start:desktop:user` | Launches dev or built Desktop against the standard user profile. |
| `pnpm stage:windows <target> <cache> <vc-redist>` | Stages an unsigned standalone Windows x64 directory (`Asryna.exe`, built renderer, native capture/kernel, and integrity-checked UTF-8 LadybugDB Worker). |
| `pnpm installer:windows <cache> <vc-redist>` | Uses the same verified inputs to build an unsigned per-user x64 NSIS installer in `artifacts/installer/`. Exit Asryna before reinstalling. Choose a dedicated empty folder on first install. Uninstall keeps the profile. |
| `pnpm dev` | Browser preview at `http://localhost:5174`. Native desktop observation and the Desktop Note database require Electron. |

## Develop and verify

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm test:desktop
```

`pnpm test` runs Core and Stage tests. `pnpm test:desktop` requires the prepared Worker and creates an isolated Worker copy for the Desktop and history tests. See the [documentation index](docs/README.md) for setup, verification and architecture notes.

Asryna is built with Vue, Vite, Electron and a framework-independent TypeScript runtime. Live2D, Windows native collection and a local LadybugDB Worker support the desktop experience. [AIRI](https://github.com/moeru-ai/airi) is an engineering reference for the independent Asryna project.
