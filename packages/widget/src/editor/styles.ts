export const EDITOR_CSS = /* css */ `
.editor { position: fixed; inset: 0; z-index: 2; display: flex; flex-direction: column; background: var(--bg); pointer-events: auto; }
.bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding: 8px calc(16px + env(safe-area-inset-right)) 8px calc(16px + env(safe-area-inset-left));
}
.bar:last-child { justify-content: end; padding-bottom: calc(12px + env(safe-area-inset-bottom)); }
.group { display: flex; flex-wrap: wrap; gap: 2px; }
.group input:checked + span { background: var(--soft); color: var(--fg); font-weight: 600; }
.swatch i { width: 20px; height: 20px; border-radius: 50%; box-shadow: 0 0 0 1px rgb(127 127 127 / 60%); }
.group input:checked + .swatch i { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--fg); }
.group [aria-disabled="true"] { opacity: 0.45; cursor: default; }
.stage { position: relative; flex: 1; display: grid; place-items: center; min-height: 0; padding: 12px; background: var(--soft); overflow: hidden; }
.stage canvas { max-width: 100%; max-height: 100%; min-width: 0; min-height: 0; cursor: crosshair; touch-action: none; box-shadow: 0 1px 8px rgb(0 0 0 / 30%); }
.stage input { position: absolute; width: 220px; max-width: 60%; }
@media (max-width: 640px) { .group .pick svg { display: none; } }
@media (hover: hover) { .pick:hover > span { color: var(--fg); } }
`;
