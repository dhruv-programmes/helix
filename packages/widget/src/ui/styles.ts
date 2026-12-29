// The accent appears only on the launcher and the send button. Everything else is neutral, so the widget
// sits quietly on any site, and focus rings use the text colour because an accent may be invisible on it.
// build.mjs minifies this template. Every visitor of a customer's site downloads it, so keep it short.
export const CSS = /* css */ `
:host {
  all: initial !important;
  position: fixed !important;
  z-index: 2147483647 !important;
  inset: 0 !important;
  pointer-events: none !important;
}
:host([data-capturing]) { display: none !important; }
@media print { :host { display: none !important; } }

* { box-sizing: border-box; margin: 0; }
[hidden] { display: none !important; }

.frame {
  --bg: #fff;
  --soft: #eff0f2;
  --fg: #1b1e22;
  --muted: #59606a;
  --line: #c9cdd3;
  --bad: #b3261e;
  --ease: cubic-bezier(0.23, 1, 0.32, 1);
  --side: 20px;
  color-scheme: light;
  color: var(--fg);
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  text-align: start;
}
.frame[data-theme="dark"] {
  --bg: #212429;
  --soft: #30343b;
  --fg: #eceef1;
  --muted: #a9b0ba;
  --line: #4a5059;
  --bad: #ffb0a6;
  color-scheme: dark;
}

button, input, select, textarea { font: inherit; color: inherit; }
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 44px;
  min-height: 44px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: none;
  color: var(--muted);
  cursor: pointer;
  touch-action: manipulation;
  transition: transform 140ms var(--ease);
}
svg { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.primary, .plain { padding: 0 18px; background: var(--accent); color: var(--on-accent); font-weight: 600; }
.plain { background: var(--soft); color: var(--fg); }
.primary[aria-disabled="true"] { cursor: progress; opacity: 0.75; }

.launcher, .panel {
  position: fixed;
  right: calc(var(--side) + env(safe-area-inset-right));
  bottom: calc(var(--side) + env(safe-area-inset-bottom));
  max-width: calc(100vw - 40px);
  pointer-events: auto;
  box-shadow: 0 0 0 1px rgb(127 127 127 / 25%), 0 10px 30px rgb(0 0 0 / 25%);
}
.left { right: auto; left: calc(var(--side) + env(safe-area-inset-left)); }
.launcher { padding: 0 14px; border-radius: 22px; }
.launcher[data-recording]::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: #e5342b; box-shadow: 0 0 0 2px #fff; }
.launcher[data-recording] svg { display: none; }

.panel {
  width: 384px;
  bottom: calc(76px + env(safe-area-inset-bottom));
  max-height: min(680px, 100vh - 96px);
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: var(--bg);
  overflow: hidden;
  transform-origin: bottom right;
  opacity: 0;
  visibility: hidden;
  transform: translateY(8px) scale(0.98);
  transition: opacity 120ms, transform 120ms var(--ease), visibility 0s 120ms;
}
.panel.left { transform-origin: bottom left; }
.panel.alone { bottom: var(--side); }
.panel[data-open] { opacity: 1; visibility: visible; transform: none; transition: opacity 180ms, transform 180ms var(--ease); }
.panel[data-instant] { transition: none; }

header { display: flex; align-items: center; padding-top: 10px; padding-inline: 20px 10px; }
h2 { flex: 1; min-width: 0; font-size: 16px; overflow-wrap: anywhere; }
form { display: flex; flex-direction: column; min-height: 0; }
.body, .done, footer { display: grid; align-content: start; gap: 14px; padding: 8px 20px 16px; }
.body { overflow-y: auto; overscroll-behavior: contain; }
footer { gap: 10px; padding: 12px 20px calc(16px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); }

fieldset { min-width: 0; padding: 0; border: 0; }
.kinds { display: flex; padding: 3px; border-radius: 10px; background: var(--soft); }
.kinds label { flex: 1; min-width: 0; }
.pick { position: relative; cursor: pointer; }
.pick input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: inherit; }
.pick > span { display: flex; align-items: center; justify-content: center; gap: 6px; min-width: 44px; min-height: 44px; padding: 0 8px; border-radius: 8px; color: var(--muted); text-align: center; }
.kinds input:checked + span { background: var(--bg); color: var(--fg); font-weight: 600; box-shadow: 0 1px 2px rgb(0 0 0 / 20%); }

.field { display: grid; gap: 6px; }
.field > label, legend, summary { font-weight: 600; }
.note { color: var(--muted); font-size: 0.93em; font-weight: 400; }
.problem, [data-tone="error"] { color: var(--bad); }

input[type="text"], input[type="email"], select, textarea {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--bg);
}
::placeholder { color: var(--muted); opacity: 1; }
.composer { border: 1px solid var(--line); border-radius: 10px; }
.composer:focus-within { border-color: var(--fg); box-shadow: 0 0 0 1px var(--fg); }
[aria-invalid], .composer:has([aria-invalid]) { border-color: var(--bad) !important; }
.composer[data-drop] { border: 1px dashed var(--fg); }
textarea { display: block; min-height: 104px; max-height: 40vh; border: 0; outline: 0 !important; box-shadow: none !important; resize: vertical; }
.row { display: flex; flex-wrap: wrap; gap: 4px; }
.composer .row { padding: 4px; font-size: 0.93em; }

.files { display: grid; gap: 6px; padding: 0; list-style: none; }
.file { display: flex; align-items: center; gap: 6px; padding-inline-start: 10px; border-radius: 10px; background: var(--soft); }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file canvas { width: 56px; height: 36px; border-radius: 5px; }

.check { display: grid; grid-template-columns: auto 1fr; gap: 0 10px; padding: 11px 0; cursor: pointer; }
.check input { width: 18px; height: 18px; accent-color: var(--accent); }
.check .note { grid-column: 2; }

summary { display: flex; align-items: center; gap: 8px; min-height: 44px; cursor: pointer; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary::before { content: "+"; width: 12px; font-size: 18px; }
[open] > summary::before { content: "–"; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 14px; }
dt { color: var(--muted); }
dd { overflow-wrap: anywhere; }
legend { padding: 12px 0 0; }
pre {
  max-height: 220px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--soft);
  overflow: auto;
  direction: ltr;
  text-align: left;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12px/1.5 ui-monospace, Consolas, monospace;
}

.done { justify-items: start; padding-bottom: 20px; }
.done p { font-size: 16px; font-weight: 600; }
/* Two rings, one of which stands out on any background. */
:focus-visible, input:focus-visible + span { outline: 2px solid var(--fg); outline-offset: 2px; box-shadow: 0 0 0 2px var(--bg); }
.sr { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }

@media (hover: hover) {
  button:not(.primary):hover { background: var(--soft); color: var(--fg); }
  .primary:hover { filter: brightness(1.08); }
}
button:active { transform: scale(0.97); }

@media (max-width: 520px) {
  /* 16px stops iOS from zooming into a field. */
  .frame { font-size: 16px; }
  .panel {
    z-index: 1;
    inset: auto 0 var(--keyboard, 0) !important;
    width: auto;
    max-width: none;
    max-height: calc(100dvh - 32px - var(--keyboard, 0px));
    border-radius: 16px 16px 0 0;
    transform: translateY(24px);
  }
  .scrim { position: fixed; inset: 0; background: rgb(0 0 0 / 40%); opacity: 0; transition: opacity 180ms; }
  .panel[data-open] ~ .scrim { opacity: 1; pointer-events: auto; }
}
@media (prefers-reduced-motion: reduce) {
  * { transform: none !important; }
  button { transition: none; }
}
`;
