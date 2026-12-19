export const SETTINGS_STYLE = `

.dshws-page {
  --dshws-space-tight: 4px;
  --dshws-space-item: 8px;
  --dshws-space-row: 12px;
  --dshws-space-group: 16px;
  --dshws-space-section: 24px;
  --dshws-space-wide: 32px;
  box-sizing: border-box;
  width: 100%;
  max-width: 880px;
  min-width: 0;
  margin-inline: auto;
  container-type: inline-size;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}

.dshws-page *,
.dshws-page *::before,
.dshws-page *::after {
  box-sizing: border-box;
  font-family: inherit;
}

.dshws-page :is(
    button:not(.dshws-global-advanced-toggle),
    input,
    textarea,
    select,
    label,
    p,
    span,
    small,
    strong,
    [role='tab'],
    [role='menuitem'],
    [role='region'],
    [role='tooltip'],
    [data-tone]
  ) {
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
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

.dshws-primary-field + .dshws-primary-field {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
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
  text-wrap: pretty;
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

.dshws-section-title {
  margin: 0;
  font: inherit;
  font-size: 16px;
  line-height: 24px;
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
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
  transition: color 120ms var(--ds-ease-in-out, ease);
}

.dshws-service-row-selected .dshws-service-name {
  color: var(--dsw-alias-label-primary);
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

.dshws-detail-title {
  margin: 0;
  font: inherit;
  font-size: 16px;
  line-height: 24px;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}

.dshws-detail-keyless {
  font-variant-numeric: tabular-nums;
}

.dshws-service-description {
  max-width: 68ch;
  margin: var(--dshws-space-item) 0;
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

.dshws-field-row + .dshws-field-row,
.dshws-value-field + .dshws-value-field,
.dshws-field-stack + .dshws-field-stack,
.dshws-advanced-panel > [data-field] + [data-field],
.dshws-advanced-group > [data-field] + [data-field],
.dshws-subgroup-inner > [data-field] + [data-field] {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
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

.dshws-value-field > div:last-child {
  min-width: 0;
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
  border-top: 0.5px solid var(--dsw-alias-border-l2);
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
  border-top: 0.5px solid var(--dsw-alias-border-l2);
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

.dshws-key-slot-tavily {
  flex-wrap: wrap;
}

.dshws-paygo-slot {
  flex: 1 0 100%;
  padding-top: var(--dshws-space-tight);
}

.dshws-key-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--dshws-space-item);
}

.dshws-service-advanced {
  margin-top: var(--dshws-space-row);
  border-top: 0.5px solid var(--dsw-alias-border-l2);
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
  line-height: 24px;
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
  margin-top: var(--dshws-space-row);
}

.dshws-advanced-group-title {
  margin: 0 0 var(--dshws-space-item);
  font: inherit;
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

@media (hover: hover) {
  .dshws-help:hover,
  .dshws-subtle-toggle:hover,
  .dshws-global-advanced-toggle:hover,
  .dshws-back-button:hover {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .dshws-service-select:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .dshws-service-select:hover .dshws-service-name {
    color: var(--dsw-alias-label-primary);
  }

  .dshws-page .dshws-value-field button[aria-expanded]:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }

  .dshws-page > div > :last-child:has(> button) > button:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
}

@container (max-width: 680px) {
  .dshws-primary-field {
    grid-template-columns: 1fr;
    grid-template-areas:
      'title'
      'mode'
      'note';
    gap: var(--dshws-space-item);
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

  .dshws-mode-field .dshws-primary-mode > * {
    width: 100%;
  }

  .dshws-primary-field.dshws-paygo-slot {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'title switch'
      'note note';
    gap: var(--dshws-space-item);
  }

  .dshws-paygo-slot .dshws-field-label {
    grid-area: title;
    align-self: center;
  }

  .dshws-paygo-slot .dshws-primary-mode {
    grid-area: switch;
    width: auto;
    justify-content: flex-end;
    justify-self: end;
    align-self: center;
  }

  .dshws-paygo-slot .dshws-primary-note {
    grid-area: note;
    margin-top: 0;
  }

  .dshws-cloud-field {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'title switch'
      'note note';
    column-gap: var(--dshws-space-group);
  }

  .dshws-cloud-control {
    grid-area: switch;
    align-self: center;
  }

  .dshws-field-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .dshws-field-control {
    justify-content: flex-end;
  }

  .dshws-field-control [role='menu'] {
    right: 0;
    left: auto;
  }

  .dshws-action {
    width: 100%;
    align-items: flex-start;
    flex-direction: column;
  }

  .dshws-key-slot > .dshws-key-actions > button,
  .dshws-key-slot > .dshws-action > button {
    white-space: nowrap;
  }

  .dshws-key-slot > .dshws-action {
    width: auto;
    min-width: min-content;
  }

  .dshws-key-slot-tavily {
    align-items: center;
    gap: var(--dshws-space-item);
  }

  .dshws-key-slot-tavily > .dshws-action {
    flex-direction: row;
    align-items: center;
    flex-wrap: wrap;
  }

  .dshws-action-status {
    max-width: none;
  }

  .dshws-subgroup-inner {
    padding-left: 0;
  }
}

@container (max-width: 659px) {
  .dshws-workspace {
    grid-template-columns: 1fr;
  }

  .dshws-service-list {
    padding: 0;
  }

  .dshws-workspace[data-drill='true'] .dshws-service-list {
    display: none;
  }

  .dshws-workspace[data-drill='false'] .dshws-detail {
    display: none;
  }

  .dshws-detail {
    border-left: 0;
    padding: 0;
  }

  .dshws-back-button {
    display: inline-flex;
  }

  .dshws-row-arrow {
    display: inline-flex;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dshws-page *,
  .dshws-page *::before,
  .dshws-page *::after {
    scroll-behavior: auto;
    transition-duration: 0ms !important;
    animation-duration: 0ms !important;
  }
}

@media (forced-colors: active) {
  .dshws-primary,
  .dshws-workspace,
  .dshws-global-advanced-inner {
    border: 0.5px solid CanvasText;
  }

  .dshws-detail,
  .dshws-service-advanced,
  .dshws-actions,
  .dshws-credential-block {
    border-color: CanvasText;
  }

  .dshws-page-alert {
    border-color: CanvasText;
  }

  .dshws-page > div:has(> [data-save-failure]) > [data-save-failure],
  .dshws-page > div > :last-child:has(> button) {
    border-color: CanvasText;
  }

  .dshws-service-row-selected .dshws-service-select {
    background: transparent;
  }

  .dshws-service-row-selected .dshws-service-select::before {
    background: Highlight;
  }

  .dshws-page [role='tab'][aria-selected='true']::after {
    background: Highlight;
  }

  .dshws-service-row-selected .dshws-service-name {
    color: CanvasText;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .dshws-page [role='tab'][aria-selected='true'] {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .dshws-page [role='switch'] {
    border: 1px solid CanvasText;
  }

  .dshws-page [role='switch'][aria-checked='true'] {
    background: Highlight;
  }

  .dshws-page [role='switch'] > span {
    background: CanvasText;
  }

  .dshws-page [role='switch'][aria-checked='true'] > span {
    background: HighlightText;
  }

  .dshws-help:focus-visible,
  .dshws-service-select:focus-visible,
  .dshws-back-button:focus-visible,
  .dshws-subtle-toggle:focus-visible,
  .dshws-global-advanced-toggle:focus-visible,
  .dshws-page [role='tab']:focus-visible,
  .dshws-page .dshws-value-field button[aria-expanded]:focus-visible,
  .dshws-page > div > :last-child:has(> button) > button:focus-visible {
    outline-color: Highlight;
  }

  .dshws-page .dshws-value-field[data-field$='ApiKeyEnv'] input[aria-invalid='true']:focus-visible {
    border-color: CanvasText;
    outline-color: Highlight;
  }
}
`;
