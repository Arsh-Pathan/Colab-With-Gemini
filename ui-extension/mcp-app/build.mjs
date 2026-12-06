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
<title>ColabWithGemini</title>
<style>
  /*
   * Native Antigravity Dark Theme Design System
   * Quiet monochrome graphite surfaces (#131314 / #1a1b1e), hairline 1px borders,
   * Google Sans typography, 4px spacing scale, and muted sage/amber status pips.
   */
  :root,
  :root[data-theme="dark"] {
    color-scheme: dark;
    --ag-bg: var(--color-background-primary, #131314);
    --ag-card: var(--color-background-secondary, #1a1b1e);
    --ag-elevated: var(--color-background-tertiary, #222327);
    --ag-fg: var(--color-text-primary, #e3e3e3);
    --ag-fg-2: #c4c7c5;
    --ag-fg-muted: var(--color-text-secondary, #8e918f);
    --ag-fg-faint: #636769;
    --ag-line: var(--color-border-primary, rgba(255, 255, 255, 0.08));
    --ag-card-border: rgba(255, 255, 255, 0.09);
    --ag-hover: rgba(255, 255, 255, 0.05);
    --ag-press: rgba(255, 255, 255, 0.09);
    --ag-fill: rgba(255, 255, 255, 0.06);
    --ag-field: rgba(255, 255, 255, 0.045);
    --ag-accent: #a8c7fa;
    --ag-btn-bg: #e3e3e3;
    --ag-btn-fg: #131314;
    --ag-success: #7aae66;
    --ag-warning: #cab43e;
    --ag-error: #d96570;
    --ag-font: var(--font-sans, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    --ag-mono: "Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --r-sm: 4px;
    --r-md: 6px;
    --r-lg: 8px;
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --ag-bg: var(--color-background-primary, #f7f7f8);
    --ag-card: var(--color-background-secondary, #ffffff);
    --ag-elevated: var(--color-background-tertiary, #eff0f1);
    --ag-fg: var(--color-text-primary, #1d1f21);
    --ag-fg-2: #3d4348;
    --ag-fg-muted: var(--color-text-secondary, #5d676f);
    --ag-fg-faint: #9da5ab;
    --ag-line: var(--color-border-primary, rgba(0, 0, 0, 0.08));
    --ag-card-border: rgba(0, 0, 0, 0.10);
    --ag-hover: rgba(0, 0, 0, 0.045);
    --ag-press: rgba(0, 0, 0, 0.08);
    --ag-fill: rgba(0, 0, 0, 0.055);
    --ag-field: rgba(0, 0, 0, 0.04);
    --ag-accent: #0b57d0;
    --ag-btn-bg: #1d1f21;
    --ag-btn-fg: #ffffff;
    --ag-success: #63984f;
    --ag-warning: #bca136;
    --ag-error: #cb3d3d;
  }

  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.18) transparent; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: rgba(142,145,143,0.28); border-radius: 8px; }

  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--ag-bg);
    color: var(--ag-fg);
    font-family: var(--ag-font);
    font-size: 13px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    overflow: hidden;
  }

  #app { height: 100%; }
  button, input, select, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  code, pre { font-family: var(--ag-mono); }
  code {
    font-size: 11.5px;
    padding: 1px 5px;
    border-radius: var(--r-sm);
    background: var(--ag-fill);
    color: var(--ag-fg-2);
  }
  .spacer { flex: 1 1 auto; }
  .muted-xs { font-size: 12px; color: var(--ag-fg-muted); }
  .dot-sep { color: var(--ag-fg-faint); }

  .icon {
    width: 14px;
    height: 14px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .ag-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: var(--ag-bg);
  }
  .ag-shell.inline-card {
    height: 520px;
    border: 1px solid var(--ag-line);
    border-radius: var(--r-lg);
    overflow: hidden;
  }

  .ag-container {
    width: 100%;
    max-width: 880px;
    margin: 0 auto;
    padding: 0 16px;
  }

  /* Header */
  .ag-header {
    background: var(--ag-bg);
    border-bottom: 1px solid var(--ag-line);
    padding: 12px 16px 0;
    flex: none;
  }
  .ag-header-top {
    max-width: 880px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .ag-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .ag-title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ag-fg);
  }
  .ag-subtitle {
    font-size: 12px;
    color: var(--ag-fg-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ag-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  /* Autopilot Control */
  .ag-autopilot {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    padding: 0 9px;
    border-radius: var(--r-md);
    background: var(--ag-field);
    border: 1px solid var(--ag-line);
    font-size: 12px;
    color: var(--ag-fg-2);
    cursor: pointer;
    user-select: none;
  }
  .status-pip {
    position: relative;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ag-fg-faint);
  }
  .status-pip.live-ok { background: var(--ag-success); }
  .status-pip.live-ok::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: inherit;
    opacity: 0.5;
    animation: ping 2.4s cubic-bezier(0.22, 1, 0.36, 1) infinite;
  }
  .status-pip.warn { background: var(--ag-warning); }
  .status-pip.err { background: var(--ag-error); }
  @keyframes ping { 0% { transform: scale(1); opacity: 0.5; } 70%, 100% { transform: scale(2.6); opacity: 0; } }

  .switch { position: relative; display: inline-flex; align-items: center; }
  .switch input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; z-index: 1; }
  .switch-track {
    width: 24px;
    height: 14px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.18);
    position: relative;
    transition: background-color 0.15s ease;
  }
  :root[data-theme="light"] .switch-track { background: rgba(0, 0, 0, 0.18); }
  .switch-track::after {
    content: "";
    position: absolute;
    left: 2px;
    top: 2px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--ag-bg);
    transition: transform 0.15s ease;
  }
  .switch input:checked + .switch-track { background: var(--ag-fg); }
  .switch input:checked + .switch-track::after { transform: translateX(10px); }

  /* Buttons */
  .ghost-btn, .btn-subtle, .btn-primary-sm, .icon-only-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: var(--r-md);
    font-size: 12px;
    font-weight: 500;
    transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    white-space: nowrap;
  }
  .ghost-btn {
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
  }
  .ghost-btn:hover:not(:disabled) { background: var(--ag-hover); color: var(--ag-fg); }
  .btn-subtle {
    border: 1px solid var(--ag-line);
    background: var(--ag-field);
    color: var(--ag-fg);
  }
  .btn-subtle:hover:not(:disabled), .btn-subtle.active {
    background: var(--ag-fill);
    border-color: rgba(255, 255, 255, 0.16);
  }
  .btn-primary-sm {
    border: 1px solid transparent;
    background: var(--ag-btn-bg);
    color: var(--ag-btn-fg);
    font-weight: 600;
  }
  .btn-primary-sm:hover:not(:disabled) { opacity: 0.9; }
  .btn-primary-sm:disabled, .ghost-btn:disabled, .btn-subtle:disabled { opacity: 0.4; cursor: default; }
  .icon-only-btn { width: 26px; height: 26px; padding: 0; border: 0; background: transparent; color: var(--ag-fg-muted); }
  .icon-only-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .full-w { width: 100%; }

  /* Tabs (Exact Antigravity underline style, hidden scrollbar) */
  .ag-tabs {
    max-width: 880px;
    margin: 8px auto 0;
    display: flex;
    gap: 20px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .ag-tabs::-webkit-scrollbar { display: none; }

  .ws-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-sm);
    border: 1px solid var(--ag-line);
    background: var(--ag-field);
    color: var(--ag-fg-2);
    font-size: 11.5px;
    font-weight: 500;
  }
  .ws-chip .icon { width: 12px; height: 12px; color: var(--ag-fg-muted); }
  .ws-chip:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .ag-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 13px;
    font-weight: 500;
    transition: color 0.12s ease;
  }
  .ag-tab::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: transparent;
    transition: background-color 0.12s ease;
  }
  .ag-tab:hover { color: var(--ag-fg); }
  .ag-tab.active { color: var(--ag-fg); }
  .ag-tab.active::after { background: var(--ag-fg); }
  .tab-count {
    font-size: 11.5px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--ag-fg-muted);
  }

  /* Invite Panel */
  .invite-panel {
    max-width: 848px;
    margin: 12px auto 0;
    padding: 12px 14px;
    border-radius: var(--r-lg);
    background: var(--ag-card);
    border: 1px solid var(--ag-card-border);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .invite-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .invite-title { font-size: 13px; font-weight: 600; color: var(--ag-fg); margin-bottom: 2px; }
  .invite-code {
    margin: 0;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--ag-bg);
    border: 1px solid var(--ag-line);
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--ag-fg-2);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 128px;
    overflow-y: auto;
  }
  .invite-foot { display: flex; justify-content: flex-end; }

  .error-bar {
    max-width: 848px;
    margin: 10px auto 0;
    padding: 8px 12px;
    border-radius: var(--r-md);
    background: rgba(217, 101, 112, 0.12);
    border: 1px solid rgba(217, 101, 112, 0.3);
    color: var(--ag-error);
    font-size: 12px;
  }

  /* Main Content */
  .ag-main {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 14px 0 24px;
  }

  .toolbar-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
  }
  .seg-group {
    display: inline-flex;
    padding: 2px;
    border-radius: var(--r-md);
    background: var(--ag-field);
    border: 1px solid var(--ag-line);
    gap: 2px;
  }
  .seg-btn {
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    height: 24px;
    padding: 0 9px;
    border-radius: var(--r-sm);
    font-size: 12px;
    font-weight: 500;
  }
  .seg-btn:hover { color: var(--ag-fg); }
  .seg-btn.active { background: var(--ag-fill); color: var(--ag-fg); }

  /* Feed Cards */
  .stack { display: flex; flex-direction: column; gap: 8px; }
  .feed-card {
    background: var(--ag-card);
    border: 1px solid var(--ag-card-border);
    border-radius: var(--r-lg);
    padding: 12px 14px;
    transition: border-color 0.12s ease;
  }
  .feed-card:hover { border-color: rgba(255, 255, 255, 0.15); }
  .feed-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .actor-line {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
    font-size: 12.5px;
  }
  .avatar {
    position: relative;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--ag-fill);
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
    width: 6px;
    height: 6px;
    border-radius: 50%;
    box-shadow: 0 0 0 1.5px var(--ag-card);
  }
  .actor-name { font-weight: 600; color: var(--ag-fg); }
  .actor-arrow { color: var(--ag-fg-faint); }
  .actor-target { color: var(--ag-fg-2); }
  .actor-target.mention-me { color: var(--ag-accent); font-weight: 500; }

  .kind-tag {
    font-family: var(--ag-mono);
    font-size: 10.5px;
    font-weight: 500;
    letter-spacing: 0.02em;
    padding: 1px 6px;
    border-radius: var(--r-sm);
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
    white-space: nowrap;
  }
  .kind-AGENT_QUESTION { color: var(--ag-warning); background: rgba(202, 180, 62, 0.12); }
  .kind-TASK_COMPLETED, .kind-AGENT_ANSWER { color: var(--ag-success); background: rgba(122, 174, 102, 0.12); }
  .kind-CHANGE_REQUEST, .kind-CODE_HANDOFF { color: var(--ag-accent); background: rgba(168, 199, 250, 0.10); }

  .feed-card-title {
    margin-top: 7px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ag-fg);
  }
  .feed-card-body {
    margin-top: 5px;
    font-size: 13px;
    color: var(--ag-fg-2);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .file-list { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
  .code-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 7px;
    border-radius: var(--r-sm);
    background: var(--ag-field);
    border: 1px solid var(--ag-line);
    font-family: var(--ag-mono);
    font-size: 11px;
    color: var(--ag-fg-2);
  }
  .code-chip .icon { width: 12px; height: 12px; color: var(--ag-fg-muted); }
  .code-chip:hover { background: var(--ag-hover); color: var(--ag-fg); }

  .feed-card-foot {
    margin-top: 9px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .chip-row, .action-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .code-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--ag-mono);
    font-size: 11px;
    color: var(--ag-fg-muted);
  }
  .code-tag .icon { width: 12px; height: 12px; }
  .meta-chip {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: var(--r-sm);
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
  }
  .meta-chip.ok { color: var(--ag-success); background: rgba(122, 174, 102, 0.12); }
  .meta-chip.warn { color: var(--ag-warning); background: rgba(202, 180, 62, 0.12); }
  .meta-chip.err, .prio-critical { color: var(--ag-error); background: rgba(217, 101, 112, 0.12); }
  .prio-high { color: var(--ag-warning); }

  /* Kanban Board */
  .board-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 10px;
  }
  .board-col {
    background: var(--ag-card);
    border: 1px solid var(--ag-card-border);
    border-radius: var(--r-lg);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .board-col-head { display: flex; align-items: center; justify-content: space-between; padding: 0 2px; }
  .board-col-title { font-size: 12px; font-weight: 600; color: var(--ag-fg-2); }
  .board-col-list { display: flex; flex-direction: column; gap: 7px; }
  .board-card {
    background: var(--ag-bg);
    border: 1px solid var(--ag-line);
    border-radius: var(--r-md);
    padding: 9px 10px;
  }
  .board-card-meta { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
  .board-card-title { font-size: 12.5px; font-weight: 600; color: var(--ag-fg); }
  .board-card-desc { font-size: 11.5px; color: var(--ag-fg-muted); margin-top: 3px; }
  .board-empty { font-size: 12px; color: var(--ag-fg-faint); text-align: center; padding: 16px 0; }

  /* Roster & Branches */
  .roster-list { display: flex; flex-direction: column; gap: 8px; }
  .member-row {
    background: var(--ag-card);
    border: 1px solid var(--ag-card-border);
    border-radius: var(--r-lg);
    padding: 11px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .member-main { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .member-info { min-width: 0; }
  .member-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 2px; }
  .self-tag {
    font-size: 10.5px;
    padding: 0 5px;
    border-radius: var(--r-sm);
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
  }
  .live-pip { width: 6px; height: 6px; border-radius: 50%; background: var(--ag-fg-faint); }
  .live-pip.online { background: var(--ag-success); }
  .live-pip.recent { background: var(--ag-accent); }

  /* Composer Footer */
  .ag-composer {
    flex: none;
    border-top: 1px solid var(--ag-line);
    background: var(--ag-bg);
    padding: 10px 0;
  }
  .composer-collapsed { display: flex; align-items: center; gap: 8px; }
  .composer-trigger {
    flex: 1;
    height: 32px;
    padding: 0 11px;
    border-radius: var(--r-md);
    background: var(--ag-field);
    border: 1px solid var(--ag-line);
    color: var(--ag-fg-muted);
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    text-align: left;
  }
  .composer-trigger:hover { background: var(--ag-hover); color: var(--ag-fg); }

  .composer-expanded {
    background: var(--ag-field);
    border: 1px solid var(--ag-card-border);
    border-radius: 12px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    transition: border-color 0.15s ease;
  }
  .composer-expanded:focus-within {
    border-color: rgba(255, 255, 255, 0.22);
    background: var(--ag-card);
  }
  .composer-top, .composer-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .composer-expanded .ag-input,
  .composer-expanded .ag-textarea {
    background: transparent;
    border: 0;
    padding: 4px 2px;
    border-radius: 0;
  }
  .composer-expanded .ag-input:focus,
  .composer-expanded .ag-textarea:focus {
    background: transparent;
    border-color: transparent;
  }
  .ag-input, .ag-textarea, .ag-select {
    background: var(--ag-field);
    border: 1px solid var(--ag-line);
    border-radius: var(--r-md);
    color: var(--ag-fg);
    font-size: 12.5px;
    padding: 6px 9px;
  }
  .ag-input, .ag-textarea { width: 100%; }
  .ag-input:focus, .ag-textarea:focus, .ag-select:focus {
    outline: none;
    border-color: rgba(255, 255, 255, 0.22);
    background: var(--ag-bg);
  }
  .ag-select { height: 26px; padding: 0 8px; font-size: 11.5px; color: var(--ag-fg-2); border-radius: var(--r-md); }
  .ag-select option { background: var(--ag-card); color: var(--ag-fg); }

  .send-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 11px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.10);
    color: var(--ag-fg);
    font-size: 12px;
    font-weight: 500;
  }
  .send-pill-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.18);
  }
  .send-pill-btn .icon { width: 13px; height: 13px; }

  .empty-state { text-align: center; padding: 44px 16px; color: var(--ag-fg-muted); }
  .empty-title { font-size: 13.5px; font-weight: 600; color: var(--ag-fg); margin-bottom: 4px; }
  .empty-desc { font-size: 12.5px; max-width: 340px; margin: 0 auto; }

  #toastBanner {
    position: fixed;
    bottom: 62px;
    left: 50%;
    transform: translateX(-50%) translateY(8px);
    background: var(--ag-elevated);
    color: var(--ag-fg);
    border: 1px solid var(--ag-card-border);
    padding: 6px 12px;
    border-radius: var(--r-md);
    font-size: 12px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.16s ease, transform 0.16s ease;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
    z-index: 100;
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
