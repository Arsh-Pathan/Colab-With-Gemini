import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outHtmlPath = path.resolve(__dirname, '..', '..', 'plugin', 'assets', 'colab_app.html');

const bundle = await esbuild.build({
  entryPoints: [path.join(__dirname, 'studio.ts')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022'],
  write: false,
});

const jsCode = bundle.outputFiles[0].text;

const html = `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Colab With Gemini</title>
<style>
  /*
   * Antigravity 2.0 Native Dark Canvas Aesthetic
   * Jet-black main chat workspace (#0e0e10), custom dark upward popovers (#1b1b1e),
   * rounded 22px pill composer, and floating Right-Hand Colab Agents panel (#161618).
   */
  :root,
  :root[data-theme="dark"] {
    color-scheme: dark;
    --ag-bg: var(--color-background-primary, #0e0e10);
    --ag-surface: var(--color-background-secondary, #161618);
    --ag-card: var(--color-background-tertiary, #1b1b1e);
    --ag-bubble: #1b1b1f;
    --ag-fg: var(--color-text-primary, #e4e4e7);
    --ag-fg-2: #b8bac2;
    --ag-fg-muted: var(--color-text-secondary, #7d8088);
    --ag-line: var(--color-border-primary, rgba(255, 255, 255, 0.08));
    --ag-line-strong: rgba(255, 255, 255, 0.16);
    --ag-hover: rgba(255, 255, 255, 0.055);
    --ag-fill: rgba(255, 255, 255, 0.075);
    --ag-accent: #a8c7fa;
    --ag-blue: #4285f4;
    --ag-send-bg: #f3c499;
    --ag-send-fg: #141416;
    --ag-success: #68c179;
    --ag-warning: #d8b554;
    --ag-error: #e06c75;
    --ag-font: var(--font-sans, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    --ag-mono: "Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --ag-bg: var(--color-background-primary, #f7f8fa);
    --ag-surface: var(--color-background-secondary, #ffffff);
    --ag-card: var(--color-background-tertiary, #ffffff);
    --ag-bubble: #eef1f6;
    --ag-fg: var(--color-text-primary, #18181b);
    --ag-fg-2: #3f3f46;
    --ag-fg-muted: var(--color-text-secondary, #71717a);
    --ag-line: var(--color-border-primary, rgba(0, 0, 0, 0.09));
    --ag-line-strong: rgba(0, 0, 0, 0.18);
    --ag-hover: rgba(0, 0, 0, 0.045);
    --ag-fill: rgba(0, 0, 0, 0.06);
    --ag-accent: #1a73e8;
    --ag-blue: #1a73e8;
    --ag-send-bg: #18181b;
    --ag-send-fg: #ffffff;
    --ag-success: #2e8b57;
    --ag-warning: #b58900;
    --ag-error: #d93025;
  }

  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.14) transparent; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-thumb { background: rgba(142,145,143,0.22); border-radius: 8px; }

  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--ag-bg);
    color: var(--ag-fg);
    font-family: var(--ag-font);
    font-size: 13.5px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    overflow: hidden;
  }

  #app { height: 100%; }
  button, input, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  code, pre { font-family: var(--ag-mono); }
  code {
    font-size: 11.5px;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--ag-fill);
    color: var(--ag-fg-2);
  }
  .spacer { flex: 1 1 auto; }
  .muted-xs { font-size: 11.5px; color: var(--ag-fg-muted); }

  .icon {
    width: 14px;
    height: 14px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .icon-xs { width: 12px; height: 12px; opacity: 0.72; }

  .ag-frame {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 100%;
    height: 100vh;
    overflow: hidden;
    background:
      radial-gradient(1px 1px at 14% 22%, rgba(255,255,255,0.18), transparent),
      radial-gradient(1px 1px at 78% 18%, rgba(255,255,255,0.14), transparent),
      radial-gradient(1px 1px at 42% 68%, rgba(255,255,255,0.12), transparent),
      radial-gradient(1px 1px at 66% 84%, rgba(255,255,255,0.16), transparent),
      radial-gradient(1px 1px at 26% 88%, rgba(255,255,255,0.11), transparent),
      var(--ag-bg);
  }
  :root[data-theme="light"] .ag-frame { background: var(--ag-bg); }
  .ag-frame.inline-card {
    height: 580px;
    border: 1px solid var(--ag-line);
    border-radius: 14px;
    overflow: hidden;
  }

  /* Top Header */
  .ag-topbar {
    height: 44px;
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border-bottom: 1px solid var(--ag-line);
    background: var(--ag-bg);
    flex: none;
  }
  .topbar-left { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: 13px; }
  .crumb-btn {
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    padding: 3px 6px;
    border-radius: 6px;
    font-weight: 500;
    white-space: nowrap;
  }
  .crumb-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .crumb-sep { color: var(--ag-fg-muted); opacity: 0.45; }
  .crumb-title { font-weight: 600; color: var(--ag-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .branch-chip {
    font-family: var(--ag-mono);
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    color: var(--ag-fg-muted);
    white-space: nowrap;
  }
  .topbar-right { display: flex; align-items: center; gap: 6px; flex: none; }

  .top-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid var(--ag-line);
    background: var(--ag-surface);
    color: var(--ag-fg-2);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    transition: background-color 0.12s, color 0.12s, border-color 0.12s;
  }
  .top-pill:hover:not(:disabled), .top-pill.active {
    background: var(--ag-card);
    border-color: var(--ag-line-strong);
    color: var(--ag-fg);
  }
  .top-pill:disabled { opacity: 0.4; cursor: default; }

  /* Two-Column Workspace: Main Chat + Right Colab Agents Panel */
  .ag-workspace {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    display: flex;
    position: relative;
    overflow: hidden;
  }
  .ag-chat-col {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .ag-scroll-area {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 18px 20px 14px;
  }
  .ag-stream-inner {
    max-width: 760px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  /* Inline Workspace / Invite Cards */
  .code-card {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: 12px;
    overflow: hidden;
  }
  .code-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid var(--ag-line);
    font-family: var(--ag-mono);
    font-size: 11.5px;
    color: var(--ag-fg-muted);
  }
  .code-card-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  .invite-pre {
    margin: 0;
    font-size: 12px;
    line-height: 1.55;
    color: var(--ag-fg-2);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .inline-input {
    width: 100%;
    background: var(--ag-bg);
    border: 1px solid var(--ag-line);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12.5px;
    color: var(--ag-fg);
  }
  .inline-input:focus { outline: none; border-color: var(--ag-line-strong); }
  .icon-mini {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ag-fg-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .icon-mini:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .ws-list { display: flex; flex-wrap: wrap; gap: 6px; }

  /* Empty State */
  .chat-empty-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 52px 16px 28px;
    gap: 10px;
  }
  .hero-title {
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ag-fg);
    margin: 4px 0 0;
  }
  .hero-sub {
    font-size: 12.5px;
    color: var(--ag-fg-muted);
    max-width: 440px;
  }
  .hero-prompts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 12px;
    max-width: 620px;
  }
  .prompt-chip {
    border: 1px solid var(--ag-line);
    background: var(--ag-surface);
    color: var(--ag-fg-2);
    padding: 8px 13px;
    border-radius: 11px;
    font-size: 12px;
    font-weight: 500;
    transition: background-color 0.12s, border-color 0.12s, color 0.12s;
  }
  .prompt-chip:hover {
    background: var(--ag-card);
    border-color: var(--ag-line-strong);
    color: var(--ag-fg);
  }

  /* Chat Messages */
  .chat-thread {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .msg-user-row {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .msg-user-bubble {
    max-width: 82%;
    background: var(--ag-bubble);
    border: 1px solid var(--ag-line);
    border-radius: 16px 16px 4px 16px;
    padding: 10px 14px;
    color: var(--ag-fg);
    font-size: 13.5px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .msg-user-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--ag-fg-muted);
    padding-right: 4px;
  }
  .mention-tag {
    color: var(--ag-accent);
    background: rgba(66, 133, 244, 0.12);
    padding: 0 5px;
    border-radius: 5px;
    font-weight: 500;
  }

  .msg-assistant-row {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .msg-assistant-head {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ag-fg-2);
  }
  .msg-assistant-body {
    font-size: 13.5px;
    line-height: 1.62;
    color: var(--ag-fg);
    word-break: break-word;
  }
  .msg-assistant-body.error-text {
    color: var(--ag-error);
    background: rgba(224, 108, 117, 0.08);
    border: 1px solid rgba(224, 108, 117, 0.25);
    padding: 10px 12px;
    border-radius: 10px;
  }
  .msg-assistant-body p { margin: 0 0 10px; }
  .msg-assistant-body p:last-child { margin-bottom: 0; }
  .msg-assistant-body h1, .msg-assistant-body h2, .msg-assistant-body h3 {
    margin: 14px 0 6px;
    font-weight: 600;
    color: var(--ag-fg);
    line-height: 1.3;
  }
  .msg-assistant-body h1 { font-size: 16px; }
  .msg-assistant-body h2 { font-size: 14.5px; }
  .msg-assistant-body h3 { font-size: 13.5px; }
  .msg-assistant-body ul, .msg-assistant-body ol {
    margin: 4px 0 10px;
    padding-left: 20px;
  }
  .msg-assistant-body li { margin-bottom: 4px; }
  .md-code-block {
    margin: 10px 0;
    border-radius: 10px;
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    overflow: hidden;
  }
  .md-code-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    border-bottom: 1px solid var(--ag-line);
    font-family: var(--ag-mono);
    font-size: 11px;
    color: var(--ag-fg-muted);
  }
  .md-code-pre {
    margin: 0;
    padding: 10px 12px;
    overflow-x: auto;
    font-size: 12px;
    line-height: 1.5;
    color: var(--ag-fg-2);
  }

  .msg-footer {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .footer-icon-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 7px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 11.5px;
  }
  .footer-icon-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }

  .thinking-row {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 8px 0;
    color: var(--ag-fg-muted);
    font-size: 13px;
  }
  .pulse-spark {
    display: inline-flex;
    animation: pulseSpin 1.8s ease-in-out infinite;
  }
  @keyframes pulseSpin {
    0%, 100% { opacity: 0.55; transform: scale(0.92); }
    50% { opacity: 1; transform: scale(1.06); }
  }

  /* Bottom Pill Composer + Custom Dark Popovers */
  .composer-wrap {
    flex: none;
    padding: 6px 20px 14px;
    background: linear-gradient(to top, var(--ag-bg) 82%, transparent);
  }
  .composer-shell-outer {
    max-width: 760px;
    margin: 0 auto;
    position: relative;
  }
  .composer-pill {
    background: var(--ag-card);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 22px;
    padding: 12px 12px 9px 16px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.42);
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: border-color 0.15s ease;
  }
  :root[data-theme="light"] .composer-pill {
    border-color: rgba(0, 0, 0, 0.14);
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.08);
  }
  .composer-pill:focus-within { border-color: rgba(255, 255, 255, 0.24); }

  .composer-textarea {
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--ag-fg);
    font-size: 14px;
    line-height: 1.45;
    resize: none;
    padding: 0;
    min-height: 34px;
    max-height: 130px;
  }
  .composer-textarea::placeholder { color: var(--ag-fg-muted); }
  .composer-textarea:focus { outline: none; }

  .composer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .composer-bar-left, .composer-bar-right {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .bar-icon-btn {
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ag-fg-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .bar-icon-btn:hover, .bar-icon-btn.active { background: var(--ag-hover); color: var(--ag-fg); }

  .popover-anchor { position: relative; display: inline-flex; }
  .trigger-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 9px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ag-fg-2);
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
  }
  .trigger-pill:hover, .trigger-pill.active {
    background: var(--ag-hover);
    color: var(--ag-fg);
  }
  .trigger-label { max-width: 195px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* Custom Dark Popover Menu (replaces native white OS <select>) */
  .dark-popover {
    position: absolute;
    bottom: calc(100% + 10px);
    left: 0;
    min-width: 245px;
    max-width: 310px;
    max-height: 320px;
    overflow-y: auto;
    background: var(--ag-card);
    border: 1px solid var(--ag-line-strong);
    border-radius: 12px;
    padding: 6px;
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.72);
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .dark-popover.align-right { left: auto; right: 0; min-width: 235px; }
  .dark-popover.wide-popover {
    left: 0;
    right: 0;
    max-width: none;
    bottom: calc(100% + 8px);
  }
  .pop-group-label {
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ag-fg-muted);
    padding: 6px 8px 3px;
  }
  .pop-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    border: 0;
    border-radius: 8px;
    padding: 7px 9px;
    background: transparent;
    color: var(--ag-fg-2);
    text-align: left;
    font-size: 12.5px;
  }
  .pop-item:hover, .pop-item.focused { background: var(--ag-hover); color: var(--ag-fg); }
  .pop-item.selected { background: var(--ag-fill); color: var(--ag-fg); font-weight: 500; }
  .pop-item-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .pop-item-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pop-item-sub { font-size: 11px; color: var(--ag-fg-muted); }
  .tier-tag {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
    flex: none;
  }

  .circle-send-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 0;
    background: rgba(255, 255, 255, 0.13);
    color: var(--ag-fg-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    transition: background-color 0.15s ease, transform 0.12s ease;
  }
  .circle-send-btn.ready,
  .circle-send-btn:hover:not(:disabled) {
    background: var(--ag-send-bg);
    color: var(--ag-send-fg);
  }
  .circle-send-btn:disabled { opacity: 0.45; cursor: default; }

  /* Right-Hand Colab Agents Panel */
  .colab-panel-rail {
    width: 322px;
    flex: none;
    padding: 12px 14px 14px 4px;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .colab-panel-card {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: 14px;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  .colab-panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px 8px;
    border-bottom: 1px solid var(--ag-line);
    flex: none;
  }
  .panel-title-wrap { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--ag-fg); }
  .ap-switch {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--ag-line);
    background: var(--ag-card);
    color: var(--ag-fg-muted);
    font-size: 11px;
    font-weight: 500;
  }
  .ap-switch:hover { border-color: var(--ag-line-strong); color: var(--ag-fg); }
  .ap-switch.on {
    border-color: rgba(104, 193, 121, 0.38);
    background: rgba(104, 193, 121, 0.1);
    color: var(--ag-success);
  }

  .panel-tabs {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 3px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--ag-line);
    flex: none;
  }
  .panel-tab {
    border: 0;
    border-radius: 7px;
    height: 27px;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 12px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
  .panel-tab:hover { color: var(--ag-fg); background: var(--ag-hover); }
  .panel-tab.active { background: var(--ag-fill); color: var(--ag-fg); }
  .panel-tab-count {
    font-size: 10.5px;
    padding: 0 5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    color: var(--ag-fg-muted);
  }

  .panel-scroll {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .panel-section-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--ag-fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 4px 2px 2px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .agent-card {
    background: var(--ag-card);
    border: 1px solid var(--ag-line);
    border-radius: 10px;
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .agent-card-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .agent-meta { min-width: 0; flex: 1 1 auto; }
  .agent-handle-row {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ag-fg);
  }
  .agent-handle-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .agent-sub {
    font-size: 11px;
    color: var(--ag-fg-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .agent-actions {
    display: flex;
    gap: 5px;
  }

  .mini-pill-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid var(--ag-line);
    background: var(--ag-surface);
    color: var(--ag-fg-2);
    font-size: 11.5px;
    font-weight: 500;
  }
  .mini-pill-btn:hover:not(:disabled), .mini-pill-btn.active {
    border-color: var(--ag-line-strong);
    color: var(--ag-fg);
    background: var(--ag-hover);
  }
  .mini-pill-btn:disabled { opacity: 0.4; cursor: default; }
  .mini-pill-btn.grow { flex: 1 1 0; min-width: 0; }

  .avatar {
    position: relative;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    font-weight: 600;
    color: var(--ag-fg-2);
    flex: none;
  }
  .avatar-pip {
    position: absolute;
    right: -1px;
    bottom: -1px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    box-shadow: 0 0 0 1.5px var(--ag-card);
  }
  .live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ag-fg-muted); display: inline-block; flex: none; }
  .live-dot.online { background: var(--ag-success); }
  .live-dot.recent { background: var(--ag-accent); }

  .tiny-badge {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
    white-space: nowrap;
  }
  .tiny-badge.ok { color: var(--ag-success); }
  .tiny-badge.warn, .prio-high { color: var(--ag-warning); }
  .tiny-badge.err, .prio-critical { color: var(--ag-error); }

  .mesh-mini-item {
    background: var(--ag-card);
    border: 1px solid var(--ag-line);
    border-radius: 9px;
    padding: 8px 9px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .mesh-mini-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
    color: var(--ag-fg-muted);
  }
  .mesh-mini-msg {
    font-size: 12px;
    color: var(--ag-fg-2);
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .panel-inline-form {
    background: var(--ag-card);
    border: 1px solid var(--ag-line-strong);
    border-radius: 10px;
    padding: 9px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .chip-row { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip-pick {
    height: 22px;
    padding: 0 7px;
    border-radius: 6px;
    border: 1px solid var(--ag-line);
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 11px;
  }
  .chip-pick.active {
    background: var(--ag-fill);
    border-color: var(--ag-line-strong);
    color: var(--ag-fg);
  }

  .panel-footer {
    padding: 9px 10px;
    border-top: 1px solid var(--ag-line);
    flex: none;
    display: flex;
    gap: 6px;
  }

  @media (max-width: 860px) {
    .colab-panel-rail {
      position: absolute;
      right: 0;
      top: 0;
      bottom: 0;
      z-index: 50;
      width: min(320px, 90vw);
      background: var(--ag-bg);
      padding: 10px;
      box-shadow: -12px 0 36px rgba(0, 0, 0, 0.55);
    }
    .colab-panel-rail.collapsed { display: none; }
  }
  .colab-panel-rail.collapsed { display: none; }

  .ag-frame.side-pane-mode .ag-topbar { padding: 0 10px; gap: 6px; min-width: 0; }
  .ag-frame.side-pane-mode .topbar-left { flex: 1 1 auto; min-width: 0; overflow: hidden; }
  .ag-frame.side-pane-mode .crumb-btn { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .ag-frame.side-pane-mode .branch-chip { max-width: 96px; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex-shrink: 1; }
  @media (max-width: 390px) {
    .ag-frame.side-pane-mode .branch-chip { display: none; }
  }
  .ag-frame.side-pane-mode .top-pill { padding: 0 8px; height: 26px; font-size: 11.5px; }
  .ag-frame.side-pane-mode .colab-panel-rail.side-pane-full {
    position: static;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    flex: 1 1 auto;
    padding: 8px 10px 10px;
    box-shadow: none;
    background: transparent;
    overflow: hidden;
  }
  .ag-frame.side-pane-mode .colab-panel-card { min-width: 0; max-width: 100%; width: 100%; }
  .ag-frame.side-pane-mode .panel-scroll { min-width: 0; }
  .ag-frame.side-pane-mode .agent-card,
  .ag-frame.side-pane-mode .mesh-mini-item { min-width: 0; max-width: 100%; }
  .ag-frame.side-pane-mode .agent-actions { flex-wrap: wrap; }
  .ag-frame.side-pane-mode .mesh-mini-head { flex-wrap: wrap; }
  .side-pane-cards {
    padding: 8px 10px 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: none;
  }

  .error-strip {
    padding: 8px 12px;
    border-radius: 9px;
    background: rgba(224, 108, 117, 0.12);
    border: 1px solid rgba(224, 108, 117, 0.3);
    color: var(--ag-error);
    font-size: 12px;
  }

  #toastBanner {
    position: fixed;
    top: 48px;
    left: 50%;
    transform: translateX(-50%) translateY(-6px);
    max-width: min(360px, calc(100% - 24px));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    background: var(--ag-card);
    color: var(--ag-fg);
    border: 1px solid var(--ag-line-strong);
    padding: 5px 12px;
    border-radius: 999px;
    font-size: 11.5px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.16s ease, transform 0.16s ease;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    z-index: 120;
  }
  #toastBanner.visible { opacity: 1; transform: translateX(-50%) translateY(0); }
</style>
</head>
<body>
  <div id="app"></div>
  <div id="toastBanner"></div>
  <script type="module">${jsCode.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outHtmlPath), { recursive: true });
fs.writeFileSync(outHtmlPath, html, 'utf8');
console.log(`Built ${outHtmlPath} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
