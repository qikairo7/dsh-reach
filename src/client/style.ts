import { settingsStyleDetail } from './style-detail.ts';
import { settingsStyleResponsive } from './style-responsive.ts';

export const SETTINGS_STYLE =
  `

.dshws-page {
  --dshws-space-tight: 4px;
  --dshws-space-item: 8px;
  --dshws-space-row: 12px;
  --dshws-space-group: 16px;
  --dshws-space-section: 24px;
  --dshws-space-wide: 32px;
  --dshws-measure: 65ch;
  box-sizing: border-box;
  width: 100%;
  max-width: 880px;
  min-width: 0;
  margin-inline: auto;
  container-type: inline-size;
  color: var(--dsw-alias-label-primary);
  font-family: Inter, "Geist", system-ui, "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif;
  font-size: 14px;
  font-weight: 400;
  line-height: 1.55;
  text-autospace: normal;
  line-break: strict;
}

.dshws-page:lang(zh) {
  --dshws-measure: 40ic;
}

.dshws-page *,
.dshws-page *::before,
.dshws-page *::after {
  box-sizing: border-box;
  font-family: inherit;
}

.dshws-page :where(button, input, textarea, select, [role='tab'], [role='menuitem']) {
  font-size: 14px;
  line-height: 1.45;
}

.dshws-page :where(button, [role='tab'], [role='menuitem']) {
  font-weight: 500;
}

.dshws-page :where(code, input[type='url'], input[type='number'], [data-field$='ApiKeyEnv'] input) {
  font-family: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, monospace;
  font-size: 13px;
  text-autospace: no-autospace;
  font-variant-numeric: tabular-nums;
}

.dshws-primary {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0 var(--dshws-space-group);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
}

.dshws-primary-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--dshws-space-item) var(--dshws-space-section);
  min-width: 0;
  padding: var(--dshws-space-row) 0;
}

.dshws-primary-copy,
.dshws-field-copy {
  min-width: 0;
}

.dshws-field-title {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--dshws-space-item);
  min-width: 0;
}

.dshws-field-title [role='tooltip'] {
  position: absolute !important;
  top: calc(100% + var(--dshws-space-item)) !important;
  left: 0 !important;
  transform: none !important;
}

.dshws-field-label {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.45;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.dshws-primary .dshws-field-label {
  font-size: 15px;
}

.dshws-page :is(.dshws-primary-note, .dshws-field-note, .dshws-service-hint, .dshws-service-description, .dshws-page-note) {
  max-inline-size: var(--dshws-measure);
  font-size: 14px;
  line-height: 1.6;
  font-weight: 400;
  overflow-wrap: anywhere;
}

.dshws-primary-note,
.dshws-field-note,
.dshws-service-hint,
.dshws-service-description,
.dshws-credential-state,
.dshws-key-saved,
.dshws-key-unsaved,
.dshws-action-status,
.dshws-message,
.dshws-detail-keyless,
.dshws-status,
.dshws-service-row-status,
.dshws-empty-state,
.dshws-page-note {
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
  font-variant-numeric: tabular-nums;
}

.dshws-primary-note,
.dshws-field-note {
  margin: var(--dshws-space-tight) 0 0;
}

.dshws-primary-mode {
  display: flex;
  justify-content: flex-end;
  min-width: 0;
}

.dshws-fetch-control {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 0;
}

.dshws-help {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  transition:
    background-color 120ms var(--ds-ease-in-out, ease),
    color 120ms var(--ds-ease-in-out, ease);
}

.dshws-help svg {
  display: block;
  width: 14px;
  height: 14px;
}

.dshws-help:focus-visible,
.dshws-service-select:focus-visible,
.dshws-back-button:focus-visible,
.dshws-subtle-toggle:focus-visible,
.dshws-global-advanced-toggle:focus-visible,
.dshws-page .dshws-value-field button[aria-expanded]:focus-visible,
.dshws-page .dshws-value-field[data-field$='ApiKeyEnv'] input[aria-invalid='true']:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-section-title,
.dshws-detail-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}

.dshws-services {
  display: flex;
  flex-direction: column;
  gap: var(--dshws-space-row);
  min-width: 0;
  margin-top: var(--dshws-space-wide);
}

.dshws-services-head {
  display: flex;
  align-items: baseline;
  gap: var(--dshws-space-item);
}

.dshws-services-count,
.dshws-service-row-status,
.dshws-detail-keyless,
.dshws-action-status,
.dshws-credential-state {
  font-size: 13px;
  line-height: 1.5;
  font-weight: 400;
}

.dshws-services-count {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}

.dshws-empty-state {
  margin: 0;
}

.dshws-workspace {
  display: grid;
  grid-template-columns: 218px minmax(0, 1fr);
  min-width: 0;
  padding: var(--dshws-space-row) var(--dshws-space-group);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  container-type: inline-size;
}

.dshws-service-list {
  display: flex;
  flex-direction: column;
  gap: var(--dshws-space-tight);
  min-width: 0;
  padding: 0 var(--dshws-space-item) 0 0;
  border-block: none;
}

.dshws-service-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--dshws-space-item);
  min-width: 0;
  padding: 0 var(--dshws-space-item) 0 var(--dshws-space-row);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  transition: background-color 120ms var(--ds-ease-in-out, ease);
}

.dshws-service-row-selected .dshws-service-select {
  background: var(--dsw-alias-interactive-bg-active);
}

.dshws-service-select {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--dshws-space-item);
  flex: 1;
  min-width: 0;
  padding: var(--dshws-space-row) 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 120ms var(--ds-ease-in-out, ease),
    color 120ms var(--ds-ease-in-out, ease);
}

.dshws-service-select::before {
  content: '';
  position: absolute;
  top: var(--dshws-space-item);
  bottom: var(--dshws-space-item);
  left: calc(var(--dshws-space-tight) * -1);
  width: 2px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-state-business-primary);
  opacity: 0;
  transform: scaleY(0);
  transition:
    background-color 120ms var(--ds-ease-in-out, ease),
    opacity 120ms var(--ds-ease-in-out, ease),
    transform 120ms var(--ds-ease-in-out, ease);
  pointer-events: none;
}

.dshws-service-row-selected .dshws-service-select::before {
  opacity: 1;
  transform: scaleY(1);
}

.dshws-service-name {
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
  transition: color 120ms var(--ds-ease-in-out, ease);
}

.dshws-service-row-selected .dshws-service-name {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}

.dshws-service-nameblock {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--dshws-space-tight);
  min-width: 0;
}

.dshws-service-row-status {
  min-width: 0;
  overflow-wrap: anywhere;
}

.dshws-service-row-status-warning {
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-logo {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-logo svg {
  display: block;
  width: 100%;
  height: 100%;
}

.dshws-status {
  display: flex;
  align-items: center;
  gap: var(--dshws-space-item);
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  white-space: normal;
}

.dshws-status-success,
.dshws-status-warning {
  color: var(--dsw-alias-label-primary);
}

.dshws-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  clip-path: inset(50%);
  border: 0;
  white-space: nowrap;
}

.dshws-row-arrow {
  display: none;
  align-items: center;
  flex: none;
  padding-right: var(--dshws-space-item);
  color: var(--dsw-alias-label-tertiary);
}

.dshws-chevron {
  flex: none;
  transition: transform 150ms var(--ds-ease-in-out, ease);
}

.dshws-chevron-right {
  transform: rotate(-90deg);
}

.dshws-subtle-toggle[aria-expanded='true'] .dshws-chevron,
.dshws-global-advanced-toggle[aria-expanded='true'] .dshws-chevron {
  transform: rotate(180deg);
}

.dshws-subgroup,
.dshws-global-advanced-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 0fr;
  opacity: 0;
  visibility: hidden;
  transition:
    grid-template-rows 150ms var(--ds-ease-in-out, ease),
    opacity 150ms var(--ds-ease-in-out, ease),
    visibility 150ms step-end;
}

.dshws-subgroup[data-open='true'],
.dshws-global-advanced-body[data-open='true'] {
  grid-template-rows: 1fr;
  opacity: 1;
  visibility: visible;
  transition:
    grid-template-rows 150ms var(--ds-ease-in-out, ease),
    opacity 150ms var(--ds-ease-in-out, ease),
    visibility 0ms;
}

.dshws-subgroup-inner,
.dshws-global-advanced-inner {
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.dshws-subgroup[data-open='true'] .dshws-subgroup-inner,
.dshws-global-advanced-body[data-open='true'] .dshws-global-advanced-inner {
  overflow: visible;
}

.dshws-subgroup-inner {
  padding-left: var(--dshws-space-group);
}

.dshws-global-advanced-inner {
  padding: 0;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
}
` +
  settingsStyleDetail() +
  settingsStyleResponsive();
