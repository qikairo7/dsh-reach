export const SETTINGS_STYLE = `/* Settings page: host settings cards, one status line per card, fields as 13px
 * rows. Colors ride semantic alias tokens only; neutral strokes are 0.5px. */

.dshws-page {
  --dshws-savebar: 73px;
  --dshws-panel-foot: 48px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding-bottom: var(--dshws-savebar);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}

.dshws-card {
  display: flex;
  flex-direction: column;
  padding: 16px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: light-dark(var(--dsw-alias-settings-card-fill), var(--dsw-alias-bg-layer-1));
}

.dshws-card + .dshws-card {
  margin-top: 16px;
}

.dshws-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dshws-card-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.dshws-fold-head {
  margin: -8px;
}

.dshws-fold-toggle {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  min-height: 24px;
  padding: 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: none;
  font: inherit;
  text-align: left;
  color: inherit;
  cursor: pointer;
}

.dshws-fold-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-fold-title {
  flex: none;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dshws-fold-toggle .dshws-card-status {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.dshws-fold-count {
  flex: none;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.dshws-fold-toggle .dshws-chevron {
  flex: none;
  align-self: center;
  color: var(--dsw-alias-label-tertiary);
}

.dshws-fold[data-open='true'] .dshws-chevron {
  transform: rotate(180deg);
}

.dshws-presets {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.dshws-preset {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  cursor: pointer;
}

.dshws-preset-radio {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.dshws-preset-name {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-preset-note {
  font-size: 13px;
  line-height: 1.5;
  word-break: keep-all;
  color: var(--dsw-alias-label-secondary);
}

.dshws-preset:has(.dshws-preset-radio:checked) {
  border-color: var(--dsw-alias-label-primary);
}

.dshws-preset:has(.dshws-preset-radio:checked) .dshws-preset-name::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-label-primary);
  vertical-align: middle;
}

.dshws-preset:has(.dshws-preset-radio:focus-visible) {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-preset-now {
  margin: 12px 0 0;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}

.dshws-card-body {
  display: flex;
  flex-direction: column;
  margin-top: 8px;
}

.dshws-card-body[hidden] {
  display: none;
}

.dshws-card-body > * + * {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.dshws-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 8px;
  margin: 0 -8px;
  border-radius: var(--dsw-radius-sm);
  transition: background-color 120ms ease;
}

.dshws-row-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dshws-title-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.dshws-row-title {
  margin: 0;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-help {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-xs);
  background: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dshws-help::after {
  content: '';
  position: absolute;
  inset: -10px;
}

.dshws-chevron {
  transition: opacity 100ms ease;
}

.dshws-help:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

@media (hover: hover) {
  .dshws-help:hover {
    color: var(--dsw-alias-label-secondary);
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .dshws-fold-toggle:hover,
  .dshws-preset:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .dshws-row:hover,
  .dshws-backend-head:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dshws-row-control {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.dshws-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0;
}

.dshws-value {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.dshws-value-block {
  gap: 0;
  padding: 0;
}

.dshws-value-head {
  margin-bottom: 0;
}

.dshws-value-block label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.dshws-value-control > div {
  padding-top: 0;
}

.dshws-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
}

.dshws-key-slot {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
}

.dshws-key-slot > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}

.dshws-key-slot-saved {
  align-items: center;
}

.dshws-key-saved {
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-key-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.dshws-key-unsaved {
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-backend-row {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.dshws-backend-head {
  align-items: center;
  gap: 12px;
}

.dshws-backend-main {
  flex: 1 1 auto;
  min-width: 0;
}

.dshws-backend-main .dshws-backend-name {
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

/* 16px is 1.2x the 13px name, which is the icon-to-text ratio the host rows use. The mark is
 * identification, not decoration: it takes the primary label colour so a monochrome mark reads
 * black on light and white on dark, which is the only colour GitHub, X and Tavily publish. */
.dshws-backend-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dshws-backend-logo {
  display: inline-flex;
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-logo svg {
  display: block;
  width: 100%;
  height: 100%;
}

/* The host disclosure row is 24px tall on its own; the name row is the only way into one
 * backend's settings, so it takes the 32px clickable height the other rows on this page use. */
.dshws-backend-disclosure [data-disclosure-row] {
  align-items: center;
  min-height: 32px;
}

.dshws-group .dshws-group-name {
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-desc {
  margin: 0;
  padding: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-backend-switch {
  flex: none;
}

.dshws-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
  font-size: 13px;
  white-space: nowrap;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-status-warning {
  color: var(--dsw-alias-label-primary);
}

.dshws-status-success {
  color: var(--dsw-alias-label-primary);
}

.dshws-row-status {
  margin-left: 0;
  align-self: flex-start;
}

/* The host's ::after keeps 60% of the box, so the graphic is one flat state colour: green is
 * 2.28:1 on the white card and the idle neutral 1.48:1, both under the 3:1 floor for a graphic
 * that carries state. A one-pixel ring outside the core derives a darker edge from the same
 * state token (idle takes the tertiary label step), so the core keeps its size and hue and the
 * edge carries the contrast: 4.14:1 and 3.71:1 light, 8.55:1 and 7.36:1 dark. */
.dshws-status [data-state='done']::after {
  outline: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 70%, var(--dsw-alias-label-primary));
}

.dshws-status [data-state='idle']::after {
  outline: 1px solid var(--dsw-alias-label-tertiary);
}

.dshws-backend-body,
.dshws-group-body {
  display: flex;
  flex-direction: column;
  margin: 0 0 12px;
  padding: 4px 16px;
  border: 0.5px solid;
  border-radius: var(--dsw-radius-lg);
  border-color: var(--dsw-alias-border-l2);
  background: light-dark(var(--dsw-alias-bg-module-platform), var(--dsw-alias-settings-card-fill));
}

.dshws-backend-body {
  padding-top: 0;
}

.dshws-backend-body[hidden],
.dshws-group-body[hidden] {
  display: none;
}

.dshws-backend-body > * + *,
.dshws-group-body > * + * {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.dshws-group {
  display: flex;
  flex-direction: column;
  padding: 6px 0;
}

.dshws-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 0;
}

.dshws-note {
  margin: 0;
  padding: 12px 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

/* The host error token is red-600 light, 4.16:1 on the backend body fill and 4.50:1 on the
 * card, short of 4.5 for 13px text, and the host aliases no darker error text. Mixing 12% of
 * the primary label into it reaches 5.09:1 and 5.51:1 light, and lifts dark from 4.24:1 to
 * 4.79:1 on the body, without a literal colour and without a second palette. */
.dshws-note-error {
  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 88%, var(--dsw-alias-label-primary));
}

.dshws-page-note {
  margin: 0;
  padding: 24px 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}

/* The host form frame renders its own save row and offers no slot for it, so the page pins
 * that row to the bottom of the viewport: the save and its refusal stay reachable at any
 * scroll offset instead of sitting three screens down. The --dshws-savebar custom property is
 * every pixel the pinned row takes: its 57px border box plus the 16px margin above it. The
 * page pads by that so the last row always scrolls clear of the pinned row. */
.dshws-page > div > :last-child:has(> button) {
  position: sticky;
  /* The host panel's own scroll body ends 48px above its bottom edge (the pageBody padding in
   * the plugin manager's stylesheet); pinned at 0 the row hangs inside that band and covers the
   * head of whichever card is under it. The negative offset puts it on the edge. */
  bottom: calc(-1 * var(--dshws-panel-foot));
  z-index: 1;
  justify-content: flex-end;
  margin: 16px 0 0;
  padding: 12px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: light-dark(var(--dsw-alias-settings-card-fill), var(--dsw-alias-bg-layer-2));
}

@media (prefers-reduced-motion: reduce) {
  .dshws-page *,
  .dshws-page *::before,
  .dshws-page *::after {
    transition: none;
    animation: none;
  }
}

@media (max-width: 767px) {
  .dshws-preset {
    padding: 8px;
  }

  .dshws-fold-toggle {
    flex-wrap: wrap;
  }

  .dshws-backend-head {
    gap: 8px;
  }

  .dshws-status {
    white-space: normal;
  }

  .dshws-group-body {
    padding-left: 12px;
    padding-right: 12px;
  }
}
`;
