export const SETTINGS_STYLE = `

.dshws-page {
  --dshws-savebar: calc(57px + 16px);
  --dshws-panel-foot: 48px;
  --dshws-row-icon-size: 16px;
  --dshws-row-click-height: 32px;
  --dshws-note-error-mix: 88%;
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

.dshws-backend-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dshws-backend-logo {
  display: inline-flex;
  flex: none;
  width: var(--dshws-row-icon-size);
  height: var(--dshws-row-icon-size);
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-logo svg {
  display: block;
  width: 100%;
  height: 100%;
}

.dshws-backend-disclosure [data-disclosure-row] {
  align-items: center;
  min-height: var(--dshws-row-click-height);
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

.dshws-note-error {
  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) var(--dshws-note-error-mix), var(--dsw-alias-label-primary));
}

.dshws-page-note {
  margin: 0;
  padding: 24px 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}

.dshws-page > div > :last-child:has(> button) {
  position: sticky;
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
