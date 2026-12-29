export function settingsStyleDetail() {
  return `
.dshws-detail {
  min-width: 0;
  padding: 0 0 0 var(--dshws-space-group);
  border-left: 0.5px solid var(--dsw-alias-border-l2);
  animation: dshws-detail-in 120ms var(--ds-ease-in-out, ease);
}

@keyframes dshws-detail-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.dshws-back-button {
  display: none;
  align-items: center;
  margin: 0 0 var(--dshws-space-item);
  padding: var(--dshws-space-item) 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ds-ease-in-out, ease),
    color 120ms var(--ds-ease-in-out, ease);
}

.dshws-detail-head {
  display: flex;
  align-items: flex-start;
  gap: var(--dshws-space-item);
}

.dshws-detail-logo {
  width: 20px;
  height: 24px;
}

.dshws-detail-logo svg {
  height: 20px;
}

.dshws-detail-titles {
  display: flex;
  flex-direction: column;
  gap: var(--dshws-space-tight);
  min-width: 0;
}

.dshws-detail-title-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--dshws-space-item);
}

.dshws-detail-keyless {
  font-variant-numeric: tabular-nums;
}

.dshws-service-description {
  margin: var(--dshws-space-tight) 0 var(--dshws-space-row);
}

.dshws-service-hint {
  margin: var(--dshws-space-item) 0;
}

.dshws-page [data-field][hidden] {
  display: none;
}

.dshws-field-row {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) auto;
  align-items: center;
  gap: var(--dshws-space-item) var(--dshws-space-section);
  min-width: 0;
  padding: var(--dshws-space-row) 0;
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

.dshws-value-field {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  padding: 0;
}

.dshws-field-stack {
  display: flex;
  flex-direction: column;
  gap: var(--dshws-space-item);
  min-width: 0;
  padding: var(--dshws-space-row) 0;
}

.dshws-value-field > * {
  width: 100%;
  min-width: 0;
  max-width: 100%;
}

.dshws-value-field input {
  width: 100%;
  min-width: 0;
  max-width: 100%;
}

.dshws-value-field p {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.dshws-checks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dshws-space-item) var(--dshws-space-section);
}

.dshws-checks label span:has(> svg) {
  width: 14px;
  height: 14px;
}

.dshws-checks label svg {
  display: block;
  width: 14px;
  height: 14px;
}

.dshws-page [role='tab'] {
  position: relative;
}

.dshws-page [role='tab']::after {
  content: '';
  position: absolute;
  right: var(--dshws-space-item);
  bottom: 0;
  left: var(--dshws-space-item);
  height: 2px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-state-business-primary);
  opacity: 0;
  transform: scaleX(0);
  transition:
    opacity 120ms var(--ds-ease-in-out, ease),
    transform 120ms var(--ds-ease-in-out, ease);
  pointer-events: none;
}

.dshws-page [role='tab'][aria-selected='true']::after {
  opacity: 1;
  transform: scaleX(1);
}

.dshws-page .dshws-value-field [role='region'] {
  color: var(--dsw-alias-label-secondary);
}

.dshws-page .dshws-key-slot p,
.dshws-page .dshws-value-field input:not([aria-invalid='true']) ~ p {
  color: var(--dsw-alias-label-secondary);
}

.dshws-page .dshws-value-field button[aria-expanded] svg {
  display: block;
  width: 14px;
  height: 14px;
}

.dshws-page .dshws-value-field button[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-secondary);
}

.dshws-page > p,
.dshws-page > div > p:first-child {
  color: var(--dsw-alias-label-secondary);
}

.dshws-page-note {
  margin: var(--dshws-space-group) 0;
}

.dshws-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dshws-space-item) var(--dshws-space-group);
  padding: var(--dshws-space-row) 0;
}

.dshws-action {
  display: inline-flex;
  align-items: center;
  gap: var(--dshws-space-item);
  min-width: 0;
}

.dshws-action-status {
  max-width: 36ch;
}

.dshws-action-error,
.dshws-message-error {
  color: var(--dsw-alias-state-error-primary);
}

.dshws-credential-block {
  display: flex;
  flex-direction: column;
  gap: var(--dshws-space-tight);
  padding: var(--dshws-space-row) 0;
}

.dshws-key-slot {
  display: flex;
  align-items: flex-start;
  gap: var(--dshws-space-item);
  min-width: 0;
}

.dshws-key-slot > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}

.dshws-key-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--dshws-space-item);
}

.dshws-service-advanced {
  margin-top: var(--dshws-space-row);
}

.dshws-subtle-toggle,
.dshws-global-advanced-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--dshws-space-item);
  width: 100%;
  min-height: 40px;
  padding: var(--dshws-space-item) 0;
  padding-inline-end: var(--dshws-space-tight);
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 120ms var(--ds-ease-in-out, ease),
    color 120ms var(--ds-ease-in-out, ease);
}

.dshws-global-advanced-toggle {
  color: var(--dsw-alias-label-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  text-wrap: balance;
}

.dshws-advanced {
  min-width: 0;
  margin-top: var(--dshws-space-wide);
}

.dshws-advanced-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dshws-space-tight);
  margin-top: 0;
  padding: var(--dshws-space-row) var(--dshws-space-group) 0;
}

.dshws-advanced-error-link {
  margin: var(--dshws-space-item) var(--dshws-space-group) 0;
}

.dshws-advanced-panel {
  min-width: 0;
  padding: 0 var(--dshws-space-group) var(--dshws-space-row);
}

.dshws-advanced-group {
  min-width: 0;
  margin-top: var(--dshws-space-section);
}

.dshws-advanced-group-title {
  margin: 0 0 var(--dshws-space-tight);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}

.dshws-message {
  margin: 0;
  padding: var(--dshws-space-item) 0 0;
}

.dshws-page-alert {
  margin: var(--dshws-space-group) 0;
  padding: var(--dshws-space-item) var(--dshws-space-group);
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-primary);
  text-wrap: pretty;
}

.dshws-note-error {
  color: var(--dsw-alias-state-error-primary);
}

.dshws-page > div:has(> [data-save-failure]) {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: stretch;
  min-width: 0;
}

.dshws-page > div:has(> [data-save-failure]) > * {
  grid-column: 1 / -1;
}

.dshws-page > div:has(> [data-save-failure]) > [data-save-failure] {
  grid-column: 1;
  display: flex;
  align-items: flex-start;
  min-width: 0;
  margin: var(--dshws-space-group) 0 0;
  padding: var(--dshws-space-item) var(--dshws-space-group) var(--dshws-space-item) 0;
  border: 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 0;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}

.dshws-page > div:has(> [data-save-failure]) > :last-child:has(> button) {
  grid-column: 2;
}

.dshws-page > div > :last-child:has(> button) {
  align-items: flex-start;
  justify-content: flex-end;
  flex-wrap: wrap;
  margin: var(--dshws-space-group) 0 0;
  padding: var(--dshws-space-item) 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

.dshws-page > div > :last-child:has(> button) > button {
  transition:
    background-color 120ms var(--ds-ease-in-out, ease),
    opacity 120ms var(--ds-ease-in-out, ease);
}
`;
}
