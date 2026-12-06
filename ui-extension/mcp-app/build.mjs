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
   * Jet-black main canvas (#0e0e10), floating #161618 Overview card,
   * borderless turn stream, diff summary bars, and 22px rounded pill composer.
   */
  :root,
  :root[data-theme="dark"] {
    color-scheme: dark;
    --ag-bg: var(--color-background-primary, #0e0e10);
    --ag-surface: var(--color-background-secondary, #161618);
    --ag-card: var(--color-background-tertiary, #1b1b1e);
    --ag-fg: var(--color-text-primary, #e4e4e7);
    --ag-fg-2: #b4b6bc;
    --ag-fg-muted: var(--color-text-secondary, #7d8088);
    --ag-line: var(--color-border-primary, rgba(255, 255, 255, 0.08));
    --ag-line-strong: rgba(255, 255, 255, 0.15);
    --ag-hover: rgba(255, 255, 255, 0.05);
    --ag-fill: rgba(255, 255, 255, 0.07);
    --ag-accent: #a8c7fa;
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
    --ag-bg: var(--color-background-primary, #f8f8fa);
    --ag-surface: var(--color-background-secondary, #ffffff);
    --ag-card: var(--color-background-tertiary, #ffffff);
    --ag-fg: var(--color-text-primary, #18181b);
    --ag-fg-2: #3f3f46;
    --ag-fg-muted: var(--color-text-secondary, #71717a);
    --ag-line: var(--color-border-primary, rgba(0, 0, 0, 0.08));
    --ag-line-strong: rgba(0, 0, 0, 0.16);
    --ag-hover: rgba(0, 0, 0, 0.045);
    --ag-fill: rgba(0, 0, 0, 0.06);
    --ag-accent: #1a73e8;
    --ag-send-bg: #18181b;
    --ag-send-fg: #ffffff;
    --ag-success: #2e8b57;
    --ag-warning: #b58900;
    --ag-error: #d93025;
  }

  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.14) transparent; }
  ::-webkit-scrollbar { width: 7px; height: 7px; }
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
  button, input, select, textarea { font: inherit; color: inherit; }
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
  .icon-xs { width: 12px; height: 12px; opacity: 0.7; }

  .ag-frame {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background:
      radial-gradient(1px 1px at 14% 22%, rgba(255,255,255,0.22), transparent),
      radial-gradient(1px 1px at 78% 18%, rgba(255,255,255,0.18), transparent),
      radial-gradient(1px 1px at 42% 68%, rgba(255,255,255,0.16), transparent),
      radial-gradient(1px 1px at 66% 84%, rgba(255,255,255,0.20), transparent),
      radial-gradient(1px 1px at 26% 88%, rgba(255,255,255,0.14), transparent),
      var(--ag-bg);
  }
  :root[data-theme="light"] .ag-frame { background: var(--ag-bg); }
  .ag-frame.inline-card {
    height: 540px;
    border: 1px solid var(--ag-line);
    border-radius: 14px;
    overflow: hidden;
  }

  .ag-topbar {
    height: 44px;
    padding: 0 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    border-bottom: 1px solid var(--ag-line);
    background: var(--ag-bg);
    flex: none;
  }
  .topbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; }
  .crumb-btn {
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    padding: 3px 6px;
    border-radius: 6px;
    font-weight: 500;
  }
  .crumb-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .crumb-sep { color: var(--ag-fg-muted); opacity: 0.45; }
  .crumb-title { font-weight: 600; color: var(--ag-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topbar-right { display: flex; align-items: center; gap: 6px; }

  .top-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid var(--ag-line);
    background: var(--ag-surface);
    color: var(--ag-fg-2);
    font-size: 12px;
    font-weight: 500;
    transition: background-color 0.12s, color 0.12s, border-color 0.12s;
  }
  .top-pill:hover:not(:disabled), .top-pill.active {
    background: var(--ag-card);
    border-color: var(--ag-line-strong);
    color: var(--ag-fg);
  }
  .top-pill:disabled { opacity: 0.4; cursor: default; }

  .compact-tabs {
    display: none;
    padding: 0 16px;
    gap: 16px;
    border-bottom: 1px solid var(--ag-line);
    overflow-x: auto;
    scrollbar-width: none;
    flex: none;
  }
  .compact-tabs::-webkit-scrollbar { display: none; }
  .ctab {
    position: relative;
    height: 34px;
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 12.5px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .ctab span { font-size: 11px; opacity: 0.75; }
  .ctab.active { color: var(--ag-fg); }
  .ctab.active::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--ag-fg); }

  .ag-workspace {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    position: relative;
  }
  .ag-canvas-col {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .ag-scroll-area {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 18px 20px 16px;
  }
  .ag-stream-inner {
    max-width: 720px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .overview-rail {
    width: 248px;
    flex: none;
    padding: 16px 16px 16px 4px;
    overflow-y: auto;
  }
  .overview-card {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: 12px;
    padding: 10px 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .overview-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px 8px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ag-fg-muted);
  }
  .ov-item {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ag-fg-2);
    font-size: 12.5px;
    font-weight: 500;
    text-align: left;
  }
  .ov-item:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .ov-item.active { background: var(--ag-fill); color: var(--ag-fg); }
  .ov-count {
    margin-left: auto;
    font-size: 11px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
  }
  .ov-divider { height: 1px; background: var(--ag-line); margin: 6px 8px; }
  .ov-stat {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px;
    font-size: 12px;
    color: var(--ag-fg-muted);
  }
  .ov-badge {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--ag-fill);
    color: var(--ag-fg-2);
  }
  .ov-branch { max-width: 124px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  @media (max-width: 820px) {
    .overview-rail { display: none; }
    .compact-tabs { display: flex; }
  }

  .code-card {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: 10px;
    overflow: hidden;
  }
  .code-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 7px 12px;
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
    border-radius: 7px;
    padding: 6px 10px;
    font-size: 12px;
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

  .stream-toolbar { display: flex; align-items: center; gap: 8px; }
  .seg-group {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border-radius: 8px;
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
  }
  .seg-btn {
    border: 0;
    background: transparent;
    color: var(--ag-fg-muted);
    height: 24px;
    padding: 0 9px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
  }
  .seg-btn:hover { color: var(--ag-fg); }
  .seg-btn.active { background: var(--ag-fill); color: var(--ag-fg); }

  .turn-stream { display: flex; flex-direction: column; gap: 18px; }
  .turn-item {
    padding-bottom: 16px;
    border-bottom: 1px solid var(--ag-line);
  }
  .turn-item:last-child { border-bottom: 0; }
  .turn-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  .actor-line { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12.5px; }
  .avatar {
    position: relative;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--ag-card);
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
    box-shadow: 0 0 0 1.5px var(--ag-bg);
  }
  .actor-name { font-weight: 600; color: var(--ag-fg); }
  .actor-arrow { color: var(--ag-fg-muted); }
  .actor-target { color: var(--ag-fg-2); }
  .actor-target.mention-me { color: var(--ag-accent); }
  .branch-inline { font-size: 11px; }

  .kind-pill {
    font-family: var(--ag-mono);
    font-size: 10.5px;
    padding: 1px 7px;
    border-radius: 6px;
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    color: var(--ag-fg-muted);
    white-space: nowrap;
  }
  .kind-AGENT_QUESTION { color: var(--ag-warning); }
  .kind-TASK_COMPLETED, .kind-AGENT_ANSWER { color: var(--ag-success); }
  .kind-CHANGE_REQUEST, .kind-CODE_HANDOFF { color: var(--ag-accent); }

  .turn-title { margin: 4px 0 4px; font-size: 14px; font-weight: 600; color: var(--ag-fg); }
  .turn-body { font-size: 13.5px; color: var(--ag-fg-2); white-space: pre-wrap; word-break: break-word; }

  .diff-summary-bar {
    margin-top: 10px;
    padding: 7px 10px 7px 12px;
    border-radius: 10px;
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .diff-summary-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
  .diff-count { font-weight: 500; color: var(--ag-fg); }
  .inline-file-link { border: 0; background: transparent; padding: 0; }
  .inline-file-link:hover code { color: var(--ag-fg); }
  .review-pill-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border-radius: 7px;
    border: 1px solid var(--ag-line);
    background: var(--ag-card);
    color: var(--ag-fg-2);
    font-size: 12px;
    font-weight: 500;
  }
  .review-pill-btn:hover:not(:disabled), .review-pill-btn.active {
    border-color: var(--ag-line-strong);
    color: var(--ag-fg);
  }
  .review-pill-btn:disabled { opacity: 0.4; cursor: default; }
  .full-w { width: 100%; }

  .turn-footer {
    margin-top: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .turn-actions, .turn-meta-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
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
  .tiny-badge {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--ag-fill);
    color: var(--ag-fg-muted);
  }
  .tiny-badge.ok { color: var(--ag-success); }
  .tiny-badge.warn, .prio-high { color: var(--ag-warning); }
  .tiny-badge.err, .prio-critical { color: var(--ag-error); }

  .board-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
  .board-col {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: 12px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .board-col-head { display: flex; justify-content: space-between; font-size: 12px; font-weight: 600; color: var(--ag-fg-muted); }
  .count-num { font-variant-numeric: tabular-nums; }
  .board-col-list { display: flex; flex-direction: column; gap: 7px; }
  .board-card { background: var(--ag-card); border: 1px solid var(--ag-line); border-radius: 9px; padding: 9px 10px; }
  .board-card-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
  .board-card-title { font-size: 12.5px; font-weight: 600; color: var(--ag-fg); }
  .board-card-desc { font-size: 11.5px; color: var(--ag-fg-muted); margin-top: 3px; }
  .board-empty { font-size: 12px; color: var(--ag-fg-muted); text-align: center; padding: 14px 0; }

  .list-stack { display: flex; flex-direction: column; gap: 8px; }
  .surface-row {
    background: var(--ag-surface);
    border: 1px solid var(--ag-line);
    border-radius: 10px;
    padding: 11px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .row-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .row-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .row-actions { display: flex; gap: 6px; }
  .live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ag-fg-muted); display: inline-block; }
  .live-dot.online { background: var(--ag-success); }
  .live-dot.recent { background: var(--ag-accent); }

  .composer-wrap {
    flex: none;
    padding: 8px 20px 16px;
    background: linear-gradient(to top, var(--ag-bg) 78%, transparent);
  }
  .composer-shell-outer {
    max-width: 720px;
    margin: 0 auto;
    position: relative;
  }
  .composer-buddy {
    position: absolute;
    top: -17px;
    right: 26px;
    pointer-events: none;
    opacity: 0.92;
    transition: transform 0.2s ease;
  }
  .composer-buddy.active { animation: buddyBob 2.2s ease-in-out infinite; }
  @keyframes buddyBob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-2px); } }

  .composer-pill {
    background: var(--ag-card);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 22px;
    padding: 12px 12px 10px 16px;
    box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.025), 0 8px 28px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: border-color 0.15s ease;
  }
  :root[data-theme="light"] .composer-pill {
    border-color: rgba(0, 0, 0, 0.14);
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.08);
  }
  .composer-pill:focus-within { border-color: rgba(255, 255, 255, 0.26); }

  .composer-textarea {
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--ag-fg);
    font-size: 14px;
    line-height: 1.45;
    resize: none;
    padding: 0;
    min-height: 36px;
    max-height: 110px;
  }
  .composer-textarea::placeholder { color: var(--ag-fg-muted); }
  .composer-textarea:focus { outline: none; }

  .composer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .composer-bar-left, .composer-bar-right {
    display: flex;
    align-items: center;
    gap: 6px;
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
  .bar-icon-btn:hover { background: var(--ag-hover); color: var(--ag-fg); }

  .bar-select-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    border-radius: 8px;
    color: var(--ag-fg);
    font-size: 12.5px;
    font-weight: 500;
  }
  .bar-select-wrap:hover { background: var(--ag-hover); }
  .bar-select-wrap.muted-select { color: var(--ag-fg-muted); }
  .bar-select {
    appearance: none;
    -webkit-appearance: none;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 12.5px;
    font-weight: inherit;
    cursor: pointer;
    padding-right: 2px;
  }
  .bar-select:focus { outline: none; }
  .bar-select option { background: var(--ag-card); color: var(--ag-fg); }

  .turbo-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 9px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ag-fg-muted);
    font-size: 12.5px;
    font-weight: 500;
  }
  .turbo-pill:hover { background: var(--ag-hover); color: var(--ag-fg); }
  .turbo-pill.on { color: var(--ag-fg); }

  .circle-send-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 0;
    background: rgba(255, 255, 255, 0.14);
    color: var(--ag-fg-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background-color 0.15s ease, transform 0.12s ease;
  }
  .circle-send-btn.ready,
  .circle-send-btn:hover:not(:disabled) {
    background: var(--ag-send-bg);
    color: var(--ag-send-fg);
  }
  .circle-send-btn:disabled { opacity: 0.4; cursor: default; }

  .error-strip {
    padding: 8px 12px;
    border-radius: 9px;
    background: rgba(224, 108, 117, 0.12);
    border: 1px solid rgba(224, 108, 117, 0.3);
    color: var(--ag-error);
    font-size: 12px;
  }
  .empty-block { text-align: center; padding: 48px 16px; color: var(--ag-fg-muted); }
  .empty-title { font-size: 14px; font-weight: 600; color: var(--ag-fg); margin-bottom: 4px; }
  .empty-sub { font-size: 12.5px; max-width: 360px; margin: 0 auto; }

  #toastBanner {
    position: fixed;
    bottom: 106px;
    left: 50%;
    transform: translateX(-50%) translateY(8px);
    background: var(--ag-card);
    color: var(--ag-fg);
    border: 1px solid var(--ag-line-strong);
    padding: 6px 13px;
    border-radius: 999px;
    font-size: 12px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.16s ease, transform 0.16s ease;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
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
