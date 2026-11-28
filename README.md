# Context Monitor — Antigravity Plugin

Real-time context window usage dashboard for **Antigravity**, rendered inside the Auxiliary Side Pane as an MCP App.

![Context Monitor Screenshot](assets/screenshot.png)

## Features

- **Live Context Occupancy**: Reads Antigravity's `transcript.jsonl` to track exact `input_tokens`, `cache_read_tokens`, and `output_tokens` in real time.
- **Visual Progress & Breakdown**: Segmented progress bar showing cached input, fresh input, and output tokens, plus remaining budget, cache hit rate, and threshold alerts (`Healthy`, `Moderate`, `High Usage`, `Critical`).
- **Context Growth Chart**: Interactive SVG sparkline across planner invocations, highlighting peak usage, tool calls, and `/compact` drops.
- **Session Telemetry**: Summary tiles for Calls / Turns, Average Cache Hit Rate, Total Output, Biggest Jump, and a scrollable list of recent invocations with per-step deltas and tool chips.
- **Auto-Follow & Session Switcher**: Automatically follows the currently active conversation, or lets you pin any recent conversation from the dropdown.
- **One-Click `/compact`**: Sends `/compact` directly to the active conversation when context usage runs high.
- **Configurable Window & Polling**: Auto-detects model context window limits (e.g., 1M for Gemini, 200K for Claude) or lets you override (`128K` / `200K` / `500K` / `1M` / `2M`) and adjust the refresh interval (`2s` / `5s` / `10s` / `Off`).
- **Native Theme Support**: Automatically adapts to Antigravity's Light and Dark themes.

## Installation

### Prerequisites

- Node.js >= 20
- Antigravity

### Build & Install Locally

```bash
git clone https://github.com/EltanceX/antigravity-context-monitor.git
cd antigravity-context-monitor
npm install
npm run build
npm test
npm run install-plugin
```

`npm run install-plugin` copies the plugin manifest, MCP server config, assets, and built bundles into:

```text
~/.gemini/config/plugins/context-monitor
```

Antigravity automatically discovers and loads the plugin. You can then open **Context Monitor** from the Auxiliary Side Pane or ask Antigravity to open the Context Monitor dashboard.

## Project Structure

```text
.
├── assets/
│   ├── logo.svg            # Plugin icon
│   └── screenshot.png      # UI preview (Dark & Light themes)
├── scripts/
│   ├── build.mjs           # Bundles MCP server & self-contained UI HTML via esbuild
│   ├── install.mjs         # Installs plugin artifacts into ~/.gemini/config/plugins/context-monitor
│   └── test.mjs            # End-to-end transcript parsing & snapshot verification
├── src/
│   ├── server.ts           # MCP server & MCP App resource/tool registrations
│   ├── transcript.ts       # Antigravity transcript.jsonl parser & usage aggregator
│   ├── settings.ts         # Persistent monitor settings store
│   ├── types.ts            # Shared TypeScript interfaces
│   └── ui/
│       ├── index.html      # HTML shell template
│       ├── styles.css      # Theme-aware dashboard styles
│       └── app.ts          # MCP App client & reactive UI renderer
├── mcp_config.json         # MCP server launch configuration
├── plugin.json             # Antigravity plugin manifest
└── package.json
```

## Development

```bash
npm run build           # Bundle dist/server.mjs and dist/app.html
npm test                # Verify transcript parsing against local Antigravity sessions
npm run install-plugin  # Deploy updated build to ~/.gemini/config/plugins/context-monitor
```
