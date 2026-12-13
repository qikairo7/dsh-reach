export const SETTINGS_STYLE = `

.dshws-page {
  --dshws-savebar: calc(57px + 16px);
  --dshws-panel-foot: 48px;
  box-sizing: border-box;
  width: 100%;
  max-width: 820px;
  min-width: 0;
  margin-inline: auto;
  padding-bottom: var(--dshws-savebar);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}

.dshws-page *,
.dshws-page *::before,
.dshws-page *::after {
  box-sizing: border-box;
}

.dshws-primary {
  display: flex;
  flex-direction: column;
  border-block: 1px solid var(--dsw-alias-border-l2);
}

.dshws-primary-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 24px;
  min-width: 0;
  padding: 16px 0;
}

.dshws-primary-field + .dshws-primary-field {
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-primary-copy,
.dshws-field-copy {
  min-width: 0;
}

.dshws-field-title {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.dshws-field-label {
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dshws-primary-note,
.dshws-field-note,
.dshws-service-hint {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-primary-mode {
  display: flex;
  justify-content: flex-end;
  min-width: 0;
}

.dshws-cloud-field {
  grid-template-columns: minmax(0, 1fr) auto;
}

.dshws-cloud-control {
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
  width: 40px;
  height: 40px;
  margin: -10px -10px -10px 0;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dshws-help:focus-visible,
.dshws-service-identity:focus-visible,
.dshws-disclosure-button:focus-visible,
.dshws-subtle-toggle:focus-visible,
.dshws-nested-toggle:focus-visible,
.dshws-fold-toggle:focus-visible,
.dshws-global-advanced-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-section-title {
  margin: 32px 0 8px;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}

.dshws-services {
  min-width: 0;
}

.dshws-service-list {
  border-block: 1px solid var(--dsw-alias-border-l2);
}

.dshws-service {
  min-width: 0;
}

.dshws-service + .dshws-service {
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-service-row {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 12px;
  min-height: 58px;
  padding: 4px 0;
}

.dshws-service-row .dshws-service-identity {
  grid-column: 1;
}

.dshws-service-row .dshws-status:not(.dshws-sr-only) {
  grid-column: 2;
}

.dshws-service-row .dshws-service-controls {
  grid-column: 3;
}

.dshws-service-identity {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 40px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.dshws-service-name {
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dshws-service-nameblock {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
}

.dshws-service-capability {
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

.dshws-backend-logo {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  color: var(--dsw-alias-label-primary);
}

.dshws-backend-logo svg {
  display: block;
  width: 100%;
  height: 100%;
}

.dshws-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin: 0;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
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
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  clip-path: inset(50%);
  border: 0;
  white-space: nowrap;
}

.dshws-service-controls {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dshws-disclosure-button,
.dshws-subtle-toggle,
.dshws-nested-toggle,
.dshws-fold-toggle,
.dshws-global-advanced-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}

.dshws-disclosure-button {
  width: 40px;
  height: 40px;
  padding: 0;
}

.dshws-chevron {
  flex: none;
  transition: transform 150ms var(--ds-ease-in-out, ease);
}

.dshws-service[data-open='true'] .dshws-disclosure-button .dshws-chevron,
.dshws-subtle-toggle[aria-expanded='true'] .dshws-chevron,
.dshws-nested-toggle[aria-expanded='true'] .dshws-chevron,
.dshws-fold-toggle[aria-expanded='true'] .dshws-chevron,
.dshws-global-advanced-toggle[aria-expanded='true'] .dshws-chevron {
  transform: rotate(180deg);
}

.dshws-service-body,
.dshws-subgroup,
.dshws-nested-body,
.dshws-advanced-card-body,
.dshws-global-advanced-body {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  visibility: hidden;
  transition:
    grid-template-rows 150ms var(--ds-ease-in-out, ease),
    opacity 150ms var(--ds-ease-in-out, ease),
    visibility 150ms step-end;
}

.dshws-service-body[data-open='true'],
.dshws-subgroup[data-open='true'],
.dshws-nested-body[data-open='true'],
.dshws-advanced-card-body[data-open='true'],
.dshws-global-advanced-body[data-open='true'] {
  grid-template-rows: 1fr;
  opacity: 1;
  visibility: visible;
  transition:
    grid-template-rows 150ms var(--ds-ease-in-out, ease),
    opacity 150ms var(--ds-ease-in-out, ease),
    visibility 0ms;
}

.dshws-service-body-inner,
.dshws-subgroup-inner,
.dshws-nested-inner,
.dshws-advanced-card-inner,
.dshws-global-advanced-inner {
  min-height: 0;
  overflow: hidden;
}

.dshws-service-body-inner {
  padding: 0 0 16px 28px;
}

.dshws-service-body[data-open='false'] .dshws-service-body-inner,
.dshws-subgroup[data-open='false'] .dshws-subgroup-inner,
.dshws-nested-body[data-open='false'] .dshws-nested-inner,
.dshws-advanced-card-body[data-open='false'] .dshws-advanced-card-inner,
.dshws-global-advanced-body[data-open='false'] .dshws-global-advanced-inner {
  padding: 0;
}

.dshws-service-description {
  max-width: 68ch;
  margin: 0 0 8px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-service-hint {
  margin-bottom: 8px;
}

.dshws-field-row {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) auto;
  align-items: center;
  gap: 12px 24px;
  min-width: 0;
  padding: 10px 0;
}

.dshws-field-row + .dshws-field-row,
.dshws-value-field + .dshws-value-field,
.dshws-field-stack + .dshws-field-stack {
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-field-control {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 0;
}

.dshws-field-warning {
  color: var(--dsw-alias-label-primary);
}

.dshws-value-field,
.dshws-field-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 0;
}

.dshws-value-field > div:last-child {
  min-width: 0;
}

.dshws-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
}

.dshws-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 12px 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-action {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dshws-action-status {
  max-width: 36ch;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
  font-variant-numeric: tabular-nums;
}

.dshws-action-error,
.dshws-message-error {
  color: var(--dsw-alias-state-error-primary);
}

.dshws-credential-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-credential-state {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-key-slot {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.dshws-key-slot > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}

.dshws-key-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.dshws-key-saved,
.dshws-key-unsaved {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.dshws-service-advanced {
  border-top: 0;
}

.dshws-subtle-toggle,
.dshws-nested-toggle,
.dshws-fold-toggle,
.dshws-global-advanced-toggle {
  gap: 8px;
  min-height: 40px;
  padding: 8px 0;
  text-align: left;
}

.dshws-subtle-toggle,
.dshws-nested-toggle {
  width: 100%;
  justify-content: space-between;
  font-size: 12px;
}

.dshws-subgroup-inner,
.dshws-nested-inner {
  padding-left: 16px;
}

.dshws-advanced {
  margin-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-global-advanced-toggle {
  width: 100%;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
}

.dshws-global-advanced-inner {
  padding-bottom: 8px;
}

.dshws-advanced-card {
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-fold-toggle {
  width: 100%;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
}

.dshws-advanced-card-title {
  color: var(--dsw-alias-label-primary);
}

.dshws-advanced-card-inner {
  padding: 0 0 12px 16px;
}

.dshws-nested-group {
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-message {
  margin: 0;
  padding: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-empty-state,
.dshws-page-note {
  margin: 12px 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-page-alert {
  margin: 12px 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--dsw-radius-md);
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}

.dshws-note-error {
  color: var(--dsw-alias-state-error-primary);
}

.dshws-page > div > :last-child:has(> button) {
  position: sticky;
  bottom: calc(-1 * var(--dshws-panel-foot));
  z-index: 1;
  justify-content: flex-end;
  margin: 16px 0 0;
  padding: 12px 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

@media (hover: hover) {
  .dshws-help:hover,
  .dshws-disclosure-button:hover,
  .dshws-subtle-toggle:hover,
  .dshws-nested-toggle:hover,
  .dshws-fold-toggle:hover,
  .dshws-global-advanced-toggle:hover,
  .dshws-service-identity:hover {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

@media (max-width: 680px) {
  .dshws-primary-field {
    grid-template-columns: 1fr;
    grid-template-areas:
      'title'
      'mode'
      'note';
    gap: 8px;
  }

  .dshws-primary-field .dshws-primary-copy {
    display: contents;
  }

  .dshws-primary-field .dshws-field-title {
    grid-area: title;
  }

  .dshws-primary-field .dshws-primary-note {
    grid-area: note;
    margin-top: 0;
  }

  .dshws-primary-field .dshws-primary-mode {
    grid-area: mode;
    width: 100%;
    justify-content: stretch;
  }

  .dshws-primary-field .dshws-primary-mode > * {
    width: 100%;
  }

  .dshws-cloud-field {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'title switch'
      'note note';
    column-gap: 16px;
  }

  .dshws-cloud-control {
    grid-area: switch;
    align-self: center;
  }

  .dshws-service-row {
    grid-template-columns: minmax(0, 1fr) auto auto;
    min-height: 60px;
    gap: 2px 12px;
    padding-block: 4px;
  }

  .dshws-service-row .dshws-service-identity {
    grid-column: 1;
    grid-row: 1;
    min-height: 36px;
  }

  .dshws-service-row .dshws-status:not(.dshws-sr-only) {
    grid-column: 2;
    grid-row: 1;
    align-self: center;
    min-width: 0;
    max-width: 132px;
    white-space: normal;
  }

  .dshws-service-row .dshws-service-controls {
    grid-column: 3;
    grid-row: 1;
  }

  .dshws-service-row .dshws-sr-only {
    grid-column: auto;
    grid-row: auto;
  }

  .dshws-service-body-inner {
    padding-left: 0;
  }

  .dshws-field-row {
    grid-template-columns: 1fr;
  }

  .dshws-field-control {
    justify-content: flex-start;
  }

  .dshws-action {
    width: 100%;
    align-items: flex-start;
    flex-direction: column;
  }

  .dshws-action-status {
    max-width: none;
  }

  .dshws-advanced-card-inner,
  .dshws-subgroup-inner,
  .dshws-nested-inner {
    padding-left: 0;
  }
}

@media (max-width: 360px) {
  .dshws-service-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .dshws-service-row .dshws-status:not(.dshws-sr-only) {
    grid-column: 1;
    grid-row: 2;
    justify-self: start;
    max-width: none;
    padding-left: 28px;
  }

  .dshws-service-row .dshws-service-controls {
    grid-column: 2;
    grid-row: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dshws-page *,
  .dshws-page *::before,
  .dshws-page *::after {
    scroll-behavior: auto;
    transition-duration: 0ms;
    animation-duration: 0ms;
  }
}

@media (forced-colors: active) {
  .dshws-primary,
  .dshws-service-list,
  .dshws-service + .dshws-service,
  .dshws-advanced,
  .dshws-advanced-card,
  .dshws-nested-group,
  .dshws-actions,
  .dshws-credential-block {
    border-color: CanvasText;
  }

  .dshws-page-alert {
    border-color: CanvasText;
  }
}
`;
