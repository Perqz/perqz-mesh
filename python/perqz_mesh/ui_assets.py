"""Apple macOS Sequoia / Apple Silicon Studio UI for Perqz Mesh Super-Client.

Bundled as a Python string constant so PyInstaller `--onefile` embeds the entire UI
with zero external asset lookup failures on Windows, macOS, and Linux.
"""

APPLE_UI_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Perqz Mesh</title>
<style>
  :root, [data-theme="dark"] {
    --bg-canvas: #07080b;
    --bg-sidebar: rgba(18, 20, 26, 0.76);
    --bg-topbar: rgba(12, 13, 18, 0.52);
    --bg-card: rgba(24, 26, 34, 0.68);
    --bg-card-hover: rgba(32, 35, 46, 0.82);
    --bg-input: rgba(10, 11, 16, 0.72);
    --bg-console: rgba(6, 7, 10, 0.82);
    --bg-subtle: rgba(255, 255, 255, 0.035);
    --bg-hover: rgba(255, 255, 255, 0.055);
    --border-hairline: rgba(255, 255, 255, 0.085);
    --border-highlight: rgba(255, 255, 255, 0.16);
    --text-primary: #f5f5f7;
    --text-secondary: #a1a1aa;
    --text-tertiary: #6e6e77;
    --console-text: #d4d4d8;
    --json-text: #a5f3fc;
    --card-shadow: 0 10px 30px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255,255,255,0.05);
    --aura-a: rgba(10, 132, 255, 0.14);
    --aura-b: rgba(94, 92, 230, 0.12);
    --aura-c: rgba(48, 209, 88, 0.07);
    --apple-blue: #0a84ff;
    --apple-green: #30d158;
    --apple-indigo: #5e5ce6;
    --apple-purple: #bf5af2;
    --apple-amber: #ffd60a;
    --apple-red: #ff453a;
    --apple-cyan: #64d2ff;
    --badge-green-fg: #6ee794;
    --badge-blue-fg: #70b7ff;
    --badge-purple-fg: #dfa2ff;
    --radius-lg: 18px;
    --radius-md: 12px;
    --radius-sm: 9px;
    --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Segoe UI Variable Display", "Inter", system-ui, sans-serif;
    --font-mono: "SF Mono", "Cascadia Code", "JetBrains Mono", Consolas, monospace;
  }

  [data-theme="light"] {
    --bg-canvas: #f5f5f7;
    --bg-sidebar: rgba(248, 248, 252, 0.82);
    --bg-topbar: rgba(255, 255, 255, 0.75);
    --bg-card: rgba(255, 255, 255, 0.90);
    --bg-card-hover: rgba(255, 255, 255, 0.98);
    --bg-input: #ffffff;
    --bg-console: #f7f8fa;
    --bg-subtle: rgba(0, 0, 0, 0.035);
    --bg-hover: rgba(0, 0, 0, 0.045);
    --border-hairline: rgba(0, 0, 0, 0.085);
    --border-highlight: rgba(0, 0, 0, 0.16);
    --text-primary: #1d1d1f;
    --text-secondary: #515154;
    --text-tertiary: #86868b;
    --console-text: #24292f;
    --json-text: #0550ae;
    --card-shadow: 0 4px 20px rgba(0, 0, 0, 0.045), 0 1px 2px rgba(0, 0, 0, 0.03);
    --aura-a: rgba(0, 122, 255, 0.07);
    --aura-b: rgba(88, 86, 214, 0.06);
    --aura-c: rgba(52, 199, 89, 0.05);
    --apple-blue: #007aff;
    --apple-green: #28cd41;
    --apple-indigo: #5856d6;
    --apple-purple: #af52de;
    --apple-amber: #d97706;
    --apple-red: #ff3b30;
    --apple-cyan: #0284c7;
    --badge-green-fg: #15803d;
    --badge-blue-fg: #0369a1;
    --badge-purple-fg: #7e22ce;
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%;
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    overflow: hidden;
    user-select: none;
  }

  /* Subtle Apple Studio ambient aura */
  body::before {
    content: "";
    position: fixed;
    inset: -20%;
    background:
      radial-gradient(ellipse 48% 36% at 18% 6%, var(--aura-a), transparent 65%),
      radial-gradient(ellipse 42% 34% at 86% 12%, var(--aura-b), transparent 65%),
      radial-gradient(ellipse 40% 35% at 52% 96%, var(--aura-c), transparent 65%);
    pointer-events: none;
    z-index: 0;
  }

  .app-shell {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 248px 1fr;
    height: 100vh;
  }

  /* macOS Translucent Sidebar */
  .sidebar {
    background: var(--bg-sidebar);
    backdrop-filter: blur(36px) saturate(180%);
    -webkit-backdrop-filter: blur(36px) saturate(180%);
    border-right: 1px solid var(--border-hairline);
    padding: 20px 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 4px 8px;
  }
  .brand-orb {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: linear-gradient(135deg, #0a84ff 0%, #5e5ce6 55%, #bf5af2 100%);
    box-shadow: 0 6px 20px rgba(10, 132, 255, 0.35), inset 0 1px 1px rgba(255,255,255,0.4);
    display: grid;
    place-items: center;
    font-weight: 700;
    font-size: 15px;
    letter-spacing: -0.5px;
  }
  .brand-title { font-size: 15px; font-weight: 650; letter-spacing: -0.3px; }
  .brand-sub { font-size: 11px; color: var(--text-tertiary); margin-top: 1px; }

  .nav-group-label {
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-tertiary);
    padding: 0 10px;
    margin-bottom: 4px;
  }

  .nav-list { display: flex; flex-direction: column; gap: 3px; }
  .nav-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 9px 11px;
    border-radius: var(--radius-sm);
    font-size: 13px;
    font-weight: 500;
    color: var(--text-secondary);
    cursor: pointer;
    transition: all 0.16s cubic-bezier(0.25, 1, 0.5, 1);
    border: 1px solid transparent;
  }
  .nav-item:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .nav-item.active {
    background: rgba(10, 132, 255, 0.15);
    border-color: rgba(10, 132, 255, 0.32);
    color: var(--apple-blue);
    font-weight: 600;
  }
  [data-theme="dark"] .nav-item.active { color: #ffffff; }
  .nav-left { display: flex; align-items: center; gap: 9px; }
  .nav-icon { width: 17px; text-align: center; font-size: 13.5px; opacity: 0.92; }
  .status-dot {
    width: 7px; height: 7px; border-radius: 50%;
    background: var(--apple-green);
    box-shadow: 0 0 8px rgba(48, 209, 88, 0.75);
  }
  .status-dot.amber { background: var(--apple-amber); box-shadow: 0 0 8px rgba(255, 214, 10, 0.6); }

  .sidebar-footer {
    margin-top: auto;
    padding: 12px;
    border-radius: var(--radius-md);
    background: rgba(255,255,255,0.03);
    border: 1px solid var(--border-hairline);
    font-size: 11.5px;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

  /* Main Content Area */
  .main {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  .topbar {
    height: 62px;
    padding: 0 26px;
    gap: 16px;
    border-bottom: 1px solid var(--border-hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--bg-topbar);
    backdrop-filter: blur(24px);
    flex-shrink: 0;
  }
  .topbar-left {
    min-width: 0; flex: 1;
    display: flex; flex-direction: column; justify-content: center;
  }
  .topbar-title { font-size: 16px; font-weight: 650; letter-spacing: -0.3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topbar-sub { font-size: 11.5px; color: var(--text-secondary); margin-top: 1px; font-weight: 400; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topbar-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; flex-wrap: nowrap; white-space: nowrap; }

  .autopilot-pill {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 13px;
    border-radius: 999px;
    background: rgba(48, 209, 88, 0.12);
    border: 1px solid rgba(48, 209, 88, 0.30);
    font-size: 12px;
    font-weight: 600;
    color: #7ef29d;
    cursor: pointer;
    transition: all 0.18s ease;
  }
  .autopilot-pill.paused {
    background: rgba(255, 214, 10, 0.11);
    border-color: rgba(255, 214, 10, 0.28);
    color: var(--apple-amber);
  }
  .pulse {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--apple-green);
    animation: pulseRing 2s infinite;
  }
  .autopilot-pill.paused .pulse { background: var(--apple-amber); animation: none; }
  @keyframes pulseRing {
    0% { box-shadow: 0 0 0 0 rgba(48, 209, 88, 0.7); }
    70% { box-shadow: 0 0 0 7px rgba(48, 209, 88, 0); }
    100% { box-shadow: 0 0 0 0 rgba(48, 209, 88, 0); }
  }

  .content-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 22px 26px 32px;
  }
  .content-scroll::-webkit-scrollbar { width: 7px; }
  .content-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 6px; }

  .view { display: none; flex-direction: column; gap: 18px; animation: fadeIn 0.18s ease; }
  .view.active { display: flex; }
  @keyframes fadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }

  /* Bento Cards */
  .bento-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 14px;
  }
  .card {
    background: var(--bg-card);
    backdrop-filter: blur(24px);
    border: 1px solid var(--border-hairline);
    border-radius: var(--radius-lg);
    padding: 18px;
    box-shadow: var(--card-shadow);
  }
  .kpi-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; display: flex; justify-content: space-between; align-items: center; }
  .kpi-value {
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.7px;
    margin: 8px 0 4px;
    font-variant-numeric: tabular-nums;
  }
  .kpi-foot { font-size: 11.5px; color: var(--text-tertiary); }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2.5px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
  }
  .badge-green { background: rgba(48,209,88,0.14); color: var(--badge-green-fg); border: 1px solid rgba(48,209,88,0.28); }
  .badge-blue { background: rgba(10,132,255,0.14); color: var(--badge-blue-fg); border: 1px solid rgba(10,132,255,0.28); }
  .badge-purple { background: rgba(191,90,242,0.14); color: var(--badge-purple-fg); border: 1px solid rgba(191,90,242,0.28); }

  .two-col { display: grid; grid-template-columns: 1.15fr 1fr; gap: 16px; }

  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 14px;
  }
  .card-title { font-size: 14.5px; font-weight: 650; letter-spacing: -0.2px; }
  .card-subtitle { font-size: 12px; color: var(--text-secondary); margin-top: 2px; }

  /* Autonomous Subsystem Rows */
  .subsystem-list { display: flex; flex-direction: column; gap: 9px; }
  .sub-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 13px;
    border-radius: var(--radius-md);
    background: var(--bg-subtle);
    border: 1px solid var(--border-hairline);
  }
  .sub-name { font-size: 13px; font-weight: 600; }
  .sub-detail { font-size: 11.5px; color: var(--text-secondary); margin-top: 2px; }

  /* Controls & Inputs */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 15px;
    border-radius: var(--radius-sm);
    font-size: 12.5px;
    font-weight: 600;
    font-family: var(--font-sans);
    color: #fff;
    background: var(--apple-blue);
    border: 1px solid rgba(255,255,255,0.18);
    box-shadow: 0 3px 12px rgba(10, 132, 255, 0.30);
    cursor: pointer;
    transition: all 0.14s ease;
  }
  .btn:hover { filter: brightness(1.1); transform: translateY(-0.5px); }
  .btn:active { transform: translateY(0.5px); }
  .btn-secondary {
    background: var(--bg-subtle);
    box-shadow: none;
    border-color: var(--border-hairline);
    color: var(--text-primary);
  }
  .btn-secondary:hover { background: var(--bg-hover); }

  input, select, textarea {
    background: var(--bg-input);
    color: var(--text-primary);
    border: 1px solid var(--border-hairline);
    border-radius: var(--radius-sm);
    padding: 8px 11px;
    font-size: 12.5px;
    font-family: var(--font-sans);
    outline: none;
    transition: border-color 0.15s ease;
    user-select: text;
  }
  input:focus, select:focus, textarea:focus {
    border-color: var(--apple-blue);
    box-shadow: 0 0 0 3px rgba(10, 132, 255, 0.18);
  }

  .row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }

  /* Apple Glass Table */
  .table-wrap { overflow-x: auto; border-radius: var(--radius-md); border: 1px solid var(--border-hairline); }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th {
    text-align: left;
    padding: 10px 14px;
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-weight: 600;
    font-size: 11.5px;
    border-bottom: 1px solid var(--border-hairline);
  }
  td {
    padding: 10px 14px;
    border-bottom: 1px solid var(--border-hairline);
    font-variant-numeric: tabular-nums;
  }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: var(--bg-hover); }

  /* Live Console Feed */
  .console-box {
    background: var(--bg-console);
    border: 1px solid var(--border-hairline);
    border-radius: var(--radius-md);
    padding: 12px 14px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--console-text);
    max-height: 330px;
    overflow-y: auto;
    user-select: text;
  }
  .log-line { padding: 2px 0; border-bottom: 1px solid rgba(255,255,255,0.025); }
  .log-ts { color: var(--text-tertiary); margin-right: 8px; }
  .log-tag { font-weight: 600; margin-right: 8px; }
  .tag-AUTOPILOT { color: var(--apple-green); }
  .tag-STORAGE { color: var(--apple-cyan); }
  .tag-DB { color: var(--apple-purple); }
  .tag-GPU { color: var(--apple-blue); }
  .tag-CPU { color: var(--apple-amber); }
  .tag-MARKET { color: #ff9f0a; }
  .tag-ERR { color: var(--apple-red); }

  /* Segmented Control */
  .segmented {
    display: inline-flex;
    background: var(--bg-subtle);
    padding: 3px;
    border-radius: 9px;
    border: 1px solid var(--border-hairline);
  }
  .seg-btn {
    padding: 5px 11px;
    border-radius: 7px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-secondary);
    cursor: pointer;
    border: none;
    background: transparent;
  }
  .seg-btn.active {
    background: var(--bg-card);
    color: var(--text-primary);
    box-shadow: 0 1px 4px rgba(0,0,0,0.14);
  }

  pre.json-view {
    background: var(--bg-console);
    border: 1px solid var(--border-hairline);
    border-radius: var(--radius-md);
    padding: 13px;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--json-text);
    overflow-x: auto;
    max-height: 290px;
    user-select: text;
  }
</style>
</head>
<body>
<div class="app-shell">
  <!-- macOS Sidebar -->
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-orb">P</div>
      <div>
        <div class="brand-title">Perqz Mesh</div>
        <div class="brand-sub">Decentralized Compute OS</div>
      </div>
    </div>

    <div>
      <div class="nav-group-label">Command Center</div>
      <div class="nav-list">
        <div class="nav-item active" data-view="overview" onclick="switchView('overview', this)">
          <div class="nav-left"><span class="nav-icon">◉</span><span>Autopilot Overview</span></div>
          <span class="status-dot" id="dot-overview"></span>
        </div>
        <div class="nav-item" data-view="market" onclick="switchView('market', this)">
          <div class="nav-left"><span class="nav-icon">⚡</span><span>GPU Spillover Market</span></div>
          <span class="badge badge-blue mono" id="nav-gpu-count">0</span>
        </div>
        <div class="nav-item" data-view="jobs" onclick="switchView('jobs', this)">
          <div class="nav-left"><span class="nav-icon">✦</span><span>Voice & Wan 2.2 Studio</span></div>
        </div>
      </div>
    </div>

    <div>
      <div class="nav-group-label">Decentralized Fabric</div>
      <div class="nav-list">
        <div class="nav-item" data-view="storage" onclick="switchView('storage', this)">
          <div class="nav-left"><span class="nav-icon">◈</span><span>Encrypted Storage</span></div>
          <span class="badge badge-green mono" id="nav-blk-count">0</span>
        </div>
        <div class="nav-item" data-view="db" onclick="switchView('db', this)">
          <div class="nav-left"><span class="nav-icon">❖</span><span>Replica Database</span></div>
          <span class="badge badge-purple mono" id="nav-db-seq">#0</span>
        </div>
        <div class="nav-item" data-view="cpu" onclick="switchView('cpu', this)">
          <div class="nav-left"><span class="nav-icon">⌘</span><span>CPU Quorum & Logs</span></div>
        </div>
      </div>
    </div>

    <div class="sidebar-footer">
      <div style="display:flex;justify-content:space-between;">
        <span>Node Identity</span>
        <span class="badge badge-green">0% Host Cut</span>
      </div>
      <div class="mono" id="sb-node-id" style="color:var(--text-primary);font-size:11px;word-break:break-all;">starting...</div>
      <div class="mono" id="sb-node-url" style="color:var(--apple-cyan);font-size:11px;">http://127.0.0.1:...</div>
      <div class="mono" id="sb-tts-url" style="color:var(--text-tertiary);font-size:10.5px;">TTS :8090/tts</div>
    </div>
  </aside>

  <!-- Main Workspace -->
  <section class="main">
    <header class="topbar">
      <div class="topbar-left">
        <div class="topbar-title" id="topbar-heading">Autopilot Overview</div>
        <div class="topbar-sub" id="topbar-sub">Zero-click mesh daemon — GPU, Storage, DB, CPU & Voice running automatically</div>
      </div>
      <div class="topbar-actions">
        <div class="segmented" id="theme-seg" title="Appearance">
          <button class="seg-btn" data-t="light" onclick="setTheme('light')">☀ Light</button>
          <button class="seg-btn" data-t="dark" onclick="setTheme('dark')">☾ Dark</button>
          <button class="seg-btn" data-t="auto" onclick="setTheme('auto')">◐ Auto</button>
        </div>
        <div class="autopilot-pill" id="autopilot-btn" onclick="toggleAutopilot()">
          <span class="pulse"></span>
          <span id="autopilot-label">Autopilot Active</span>
        </div>
      </div>
    </header>

    <div class="content-scroll">
      <!-- VIEW 1: OVERVIEW -->
      <div class="view active" id="view-overview">
        <div class="bento-grid">
          <div class="card">
            <div class="kpi-label"><span>Mesh SuperNode</span><span class="badge badge-green" id="kpi-node-badge">ONLINE</span></div>
            <div class="kpi-value mono" id="kpi-jobs-total">0</div>
            <div class="kpi-foot" id="kpi-jobs-sub">Verified GPU + CPU receipts</div>
          </div>
          <div class="card">
            <div class="kpi-label"><span>Metered Compute</span><span class="badge badge-blue">SIMULATED LEDGER</span></div>
            <div class="kpi-value mono" id="kpi-earned">$0.000000</div>
            <div class="kpi-foot">0% host fee • $0.12/hr local meter</div>
          </div>
          <div class="card">
            <div class="kpi-label"><span>Encrypted Storage</span><span class="badge badge-green" id="kpi-proof-badge">PROVEN</span></div>
            <div class="kpi-value mono" id="kpi-blocks">0</div>
            <div class="kpi-foot" id="kpi-proof-sub">AES-256-GCM pm1 blocks hosted</div>
          </div>
          <div class="card">
            <div class="kpi-label"><span>Replica DB (pm-log)</span><span class="badge badge-purple">CHAINED</span></div>
            <div class="kpi-value mono" id="kpi-db-entries">0</div>
            <div class="kpi-foot" id="kpi-db-sub">Signed hash-chained ledger entries</div>
          </div>
        </div>

        <div class="two-col">
          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">Autonomous Decentralized Subsystems</div>
                <div class="card-subtitle">All 6 mesh services boot & self-verify continuously without manual clicks</div>
              </div>
              <button class="btn btn-secondary" onclick="triggerCycleNow()">Run Verification Pulse</button>
            </div>
            <div class="subsystem-list" id="subsystem-list"></div>
          </div>

          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">Live Telemetry Stream</div>
                <div class="card-subtitle">Real-time cryptographic receipts & spillover market activity</div>
              </div>
            </div>
            <div class="console-box" id="overview-console"></div>
          </div>
        </div>
      </div>

      <!-- VIEW 2: GPU SPILLOVER MARKET -->
      <div class="view" id="view-market">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Unified GPU Orderbook (Perqz Peers + Vast.ai + RunPod Spillover)</div>
              <div class="card-subtitle">Auto-refreshed live inventory • Hosts keep 100% (0% fee) • Renters pay +5%</div>
            </div>
            <div class="row">
              <div class="segmented" id="vram-seg">
                <button class="seg-btn" onclick="setVram(8, this)">8 GB+</button>
                <button class="seg-btn" onclick="setVram(16, this)">16 GB+</button>
                <button class="seg-btn active" onclick="setVram(24, this)">24 GB+ (Wan 2.2)</button>
                <button class="seg-btn" onclick="setVram(48, this)">48 GB+</button>
              </div>
              <button class="btn" onclick="refreshMarket()">Refresh Now</button>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Network</th>
                  <th>GPU Accelerator</th>
                  <th>VRAM</th>
                  <th>Host Payout (0% Cut)</th>
                  <th>Perqz Renter (+5%)</th>
                  <th>Region</th>
                  <th>Reliability</th>
                </tr>
              </thead>
              <tbody id="market-tbody">
                <tr><td colspan="7" style="color:var(--text-secondary);">Loading live GPU offers...</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- VIEW 3: VOICE & WAN 2.2 STUDIO JOBS -->
      <div class="view" id="view-jobs">
        <div class="two-col">
          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">Job #1 — Custom Tamil Voice TTS (`pm-gpu-1`)</div>
                <div class="card-subtitle">AES-256-GCM RAM-only synthesis • Plugs into Perqzi Robot (:8090/tts)</div>
              </div>
              <span class="badge badge-green">GATEWAY LIVE</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:11px;">
              <input id="tts-text" value="வணக்கம் நண்பா! இது நம்ம சொந்த பெர்க்ஸி குரல், ஆப்பிள் தர வடிவமைப்புடன்." />
              <div class="row">
                <button class="btn" onclick="runTtsJob()">Synthesize & Play Encrypted Voice</button>
                <span class="mono" style="font-size:11.5px;color:var(--text-secondary);" id="tts-meta">Ready on :8090/tts</span>
              </div>
              <audio id="tts-player" controls style="width:100%;height:36px;margin-top:4px;"></audio>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <div>
                <div class="card-title">Job #2 — Wan 2.2 Animate Character Replacement</div>
                <div class="card-subtitle">Seals shot MP4 + actor reference into `pm1` ciphertext & quotes >=24 GB GPU cost</div>
              </div>
              <span class="badge badge-blue">PERQZ STUDIO</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:9px;">
              <input id="wan-shot" placeholder="Shot MP4 path (optional — leave blank to quote 5s 480p benchmark)" />
              <input id="wan-ref" placeholder="Reference JPG/PNG path (optional)" />
              <div class="row">
                <select id="wan-res">
                  <option value="480p">480p (Wan 2.2 Animate-14B)</option>
                  <option value="720p">720p HD (Wan 2.2 Animate-14B)</option>
                </select>
                <button class="btn" onclick="quoteWanJob()">Seal & Quote Spillover GPU</button>
              </div>
              <pre class="json-view" id="wan-output">Auto-quote ready. Click "Seal & Quote Spillover GPU" to compute exact clip savings vs WaveSpeed.</pre>
            </div>
          </div>
        </div>
      </div>

      <!-- VIEW 4: ENCRYPTED STORAGE -->
      <div class="view" id="view-storage">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Client-Side Encrypted Content-Addressed Storage (`pm1...`)</div>
              <div class="card-subtitle">256 KB SHA-256 chunks sealed with AES-256-GCM • Nodes hold ciphertext only</div>
            </div>
          </div>
          <div class="row" style="margin-bottom:14px;">
            <input id="storage-text" style="flex:1;" value="Zero-trust Perqz Mesh storage block — verified without downloading." />
            <button class="btn" onclick="sealCustomNote()">Encrypt & Replicate</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Root Manifest CID (`pm1...`)</th>
                  <th>Plain Size</th>
                  <th>Blocks</th>
                  <th>Custody Proof</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="storage-tbody"></tbody>
            </table>
          </div>
          <pre class="json-view" id="storage-preview" style="margin-top:12px;">Autopilot genesis block sealed & verified automatically.</pre>
        </div>
      </div>

      <!-- VIEW 5: REPLICA DATABASE -->
      <div class="view" id="view-db">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Encrypted Hash-Chained Replica Database (`pm-log` v1)</div>
              <div class="card-subtitle">Autopilot logs every verified mesh receipt into this Ed25519-signed encrypted DB</div>
            </div>
            <button class="btn btn-secondary" onclick="recoverDb()">Verify & Recover from Replica</button>
          </div>
          <div class="row" style="margin-bottom:12px;">
            <input id="db-table" value="wallets" style="width:130px;" placeholder="Table" />
            <input id="db-key" value="studio_pool" style="width:160px;" placeholder="Key" />
            <input id="db-val" value='{"credits_usd": 100.0, "plan": "autopilot"}' style="flex:1;" placeholder="JSON Value" />
            <button class="btn" onclick="appendDbRow()">Append Signed Entry</button>
          </div>
          <pre class="json-view" id="db-state-view">{}</pre>
        </div>
      </div>

      <!-- VIEW 6: CPU QUORUM & FULL CONSOLE -->
      <div class="view" id="view-cpu">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Deterministic CPU Quorum & Full Diagnostic Console</div>
              <div class="card-subtitle">Live telemetry endpoint exposed at <span class="mono">http://127.0.0.1:8095/api/logs</span></div>
            </div>
            <div class="row">
              <button class="btn" onclick="runCpuNow()">Run 25,000x SHA-256 Quorum Benchmark</button>
            </div>
          </div>
          <div class="console-box" id="full-console" style="max-height:500px;"></div>
        </div>
      </div>
    </div>
  </section>
</div>

<script>
  let currentVram = 24;

  function applyThemeMode(mode) {
    const resolved = mode === 'auto'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : mode;
    document.documentElement.setAttribute('data-theme', resolved);
    document.querySelectorAll('#theme-seg .seg-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-t') === mode);
    });
  }
  function setTheme(mode) {
    localStorage.setItem('perqz_theme', mode);
    applyThemeMode(mode);
  }
  applyThemeMode(localStorage.getItem('perqz_theme') || 'light');
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if ((localStorage.getItem('perqz_theme') || 'light') === 'auto') applyThemeMode('auto');
  });
  const viewTitles = {
    overview: ["Autopilot Overview", "Zero-click mesh daemon — GPU, Storage, DB, CPU & Voice running automatically"],
    market: ["GPU Spillover Market", "Live peer nodes + Vast.ai + RunPod aggregated with 0% host fee"],
    jobs: ["Voice & Wan 2.2 Studio", "End-to-end AES-256-GCM RAM-only GPU execution"],
    storage: ["Encrypted Storage", "SHA-256 content-addressed ciphertext blocks & zero-download proofs"],
    db: ["Replica Database", "Single-writer Ed25519 hash-chained encrypted pm-log ledger"],
    cpu: ["CPU Quorum & Live Console", "Deterministic compute verification & full structured event log"]
  };

  function switchView(id, el) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    document.getElementById('view-' + id).classList.add('active');
    if (el) el.classList.add('active');
    document.getElementById('topbar-heading').textContent = viewTitles[id][0];
    document.getElementById('topbar-sub').textContent = viewTitles[id][1];
  }

  async function api(path, method = 'GET', body = null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== null) opts.body = JSON.stringify(body);
    const r = await fetch(path, opts);
    return await r.json();
  }

  function renderLogs(logs, boxId, limit) {
    const box = document.getElementById(boxId);
    const slice = logs.slice(-limit).reverse();
    box.innerHTML = slice.map(l =>
      `<div class="log-line"><span class="log-ts">${l.ts}</span><span class="log-tag tag-${l.tag}">[${l.tag}]</span><span>${escapeHtml(l.msg)}</span></div>`
    ).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  async function pollState() {
    try {
      const st = await api('/api/state');
      document.getElementById('sb-node-id').textContent = st.node_id;
      document.getElementById('sb-node-url').textContent = st.server_url;
      document.getElementById('sb-tts-url').textContent = 'Voice: ' + st.tts_url;

      document.getElementById('nav-gpu-count').textContent = st.market_offers.length;
      document.getElementById('nav-blk-count').textContent = st.blocks_stored;
      document.getElementById('nav-db-seq').textContent = '#' + st.db_seq;

      document.getElementById('kpi-jobs-total').textContent = st.gpu_jobs + st.cpu_jobs;
      document.getElementById('kpi-jobs-sub').textContent = `${st.gpu_jobs} GPU • ${st.cpu_jobs} CPU signed receipts`;
      document.getElementById('kpi-earned').textContent = '$' + Number(st.earned_usd).toFixed(6);
      document.getElementById('kpi-blocks').textContent = st.blocks_stored;
      document.getElementById('kpi-proof-sub').textContent = `${st.proofs_verified} zero-download proofs passed`;
      document.getElementById('kpi-db-entries').textContent = st.db_seq;
      document.getElementById('kpi-db-sub').textContent = `Log ${st.db_log_id ? st.db_log_id.slice(0, 14) + '...' : 'ready'}`;

      const pill = document.getElementById('autopilot-btn');
      const lbl = document.getElementById('autopilot-label');
      if (st.autopilot) {
        pill.classList.remove('paused');
        lbl.textContent = 'Autopilot Active';
      } else {
        pill.classList.add('paused');
        lbl.textContent = 'Autopilot Paused';
      }

      // Subsystems list
      const subs = st.subsystems || [];
      document.getElementById('subsystem-list').innerHTML = subs.map(s => `
        <div class="sub-row">
          <div>
            <div class="sub-name">${escapeHtml(s.name)}</div>
            <div class="sub-detail mono">${escapeHtml(s.detail)}</div>
          </div>
          <span class="badge ${s.ok ? 'badge-green' : 'badge-blue'}">${s.ok ? 'VERIFIED' : 'SYNCING'}</span>
        </div>
      `).join('');

      // Market table
      if (st.market_offers && st.market_offers.length) {
        document.getElementById('market-tbody').innerHTML = st.market_offers.map(o => `
          <tr>
            <td><span class="badge ${o.provider === 'perqz-peer' ? 'badge-green' : 'badge-blue'}">${escapeHtml(o.provider)}</span></td>
            <td style="font-weight:600;">${escapeHtml(o.gpu_name)}</td>
            <td class="mono">${o.vram_gb} GB</td>
            <td class="mono" style="color:#6ee794;">$${Number(o.host_payout_usd_per_hr).toFixed(3)}/hr</td>
            <td class="mono" style="font-weight:600;">$${Number(o.renter_usd_per_hr).toFixed(3)}/hr</td>
            <td>${escapeHtml(o.region)}</td>
            <td class="mono">${(Number(o.reliability) * 100).toFixed(1)}%</td>
          </tr>
        `).join('');
      }

      // Storage table
      document.getElementById('storage-tbody').innerHTML = (st.files || []).map(f => `
        <tr>
          <td style="font-weight:600;">${escapeHtml(f.name)}</td>
          <td class="mono" style="font-size:11.5px;">${f.root.slice(0, 28)}...</td>
          <td class="mono">${f.size} B</td>
          <td class="mono">${f.blocks_count}</td>
          <td><span class="badge badge-green">${f.proof_ok ? 'PROVEN' : 'READY'}</span></td>
          <td class="row">
            <button class="btn btn-secondary" style="padding:4px 9px;font-size:11.5px;" onclick="spotCheck('${f.root}')">Proof</button>
            <button class="btn btn-secondary" style="padding:4px 9px;font-size:11.5px;" onclick="decryptFile('${f.root}')">Decrypt</button>
          </td>
        </tr>
      `).join('');

      // DB state
      document.getElementById('db-state-view').textContent = JSON.stringify(st.db_tables || {}, null, 2);

      // Logs
      renderLogs(st.logs || [], 'overview-console', 18);
      renderLogs(st.logs || [], 'full-console', 120);
    } catch (e) {}
  }

  async function toggleAutopilot() { await api('/api/autopilot/toggle', 'POST', {}); pollState(); }
  async function triggerCycleNow() { await api('/api/autopilot/pulse', 'POST', {}); setTimeout(pollState, 400); }

  function setVram(gb, btn) {
    currentVram = gb;
    document.querySelectorAll('#vram-seg .seg-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    refreshMarket();
  }
  async function refreshMarket() { await api('/api/market/refresh', 'POST', { min_vram_gb: currentVram }); pollState(); }

  async function runTtsJob() {
    const text = document.getElementById('tts-text').value;
    document.getElementById('tts-meta').textContent = 'Sealing & synthesizing in RAM...';
    const res = await api('/api/jobs/tts', 'POST', { text, lang: 'tamil' });
    if (res.ok) {
      document.getElementById('tts-meta').textContent = `Verified ${res.bytes} B • ${res.compute_ms}ms • ${res.cid.slice(0, 18)}...`;
      const player = document.getElementById('tts-player');
      player.src = '/api/jobs/tts/latest.wav?t=' + Date.now();
      player.play().catch(() => {});
    }
    pollState();
  }

  async function quoteWanJob() {
    const shot = document.getElementById('wan-shot').value.trim();
    const ref = document.getElementById('wan-ref').value.trim();
    const resolution = document.getElementById('wan-res').value;
    document.getElementById('wan-output').textContent = 'Sealing manifest & querying live >=24 GB Spillover GPUs...';
    const res = await api('/api/jobs/wan_quote', 'POST', { shot, ref, resolution });
    document.getElementById('wan-output').textContent = JSON.stringify(res, null, 2);
    pollState();
  }

  async function sealCustomNote() {
    const text = document.getElementById('storage-text').value;
    const res = await api('/api/storage/seal', 'POST', { name: 'note_' + Date.now() + '.txt', text });
    document.getElementById('storage-preview').textContent = JSON.stringify(res, null, 2);
    pollState();
  }

  async function spotCheck(root) {
    const res = await api('/api/storage/proof', 'POST', { root });
    document.getElementById('storage-preview').textContent = JSON.stringify(res, null, 2);
    pollState();
  }

  async function decryptFile(root) {
    const res = await api('/api/storage/decrypt', 'POST', { root });
    document.getElementById('storage-preview').textContent = JSON.stringify(res, null, 2);
  }

  async function appendDbRow() {
    const table = document.getElementById('db-table').value;
    const key = document.getElementById('db-key').value;
    const val = document.getElementById('db-val').value;
    await api('/api/db/append', 'POST', { table, key, val });
    pollState();
  }

  async function recoverDb() {
    const res = await api('/api/db/recover', 'POST', {});
    document.getElementById('db-state-view').textContent = JSON.stringify(res, null, 2);
  }

  async function runCpuNow() { await api('/api/jobs/cpu', 'POST', { rounds: 25000 }); pollState(); }

  pollState();
  setInterval(pollState, 1500);
</script>
</body>
</html>
"""
