export const SETTINGS_STYLE = `

.dshws-page {
  --dshws-space-tight: 4px;
  --dshws-space-item: 8px;
  --dshws-space-group: 16px;
  --dshws-space-section: 24px;
  box-sizing: border-box;
  width: 100%;
  max-width: 880px;
  min-width: 0;
  margin-inline: auto;
  container-type: inline-size;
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
  gap: var(--dshws-space-item) var(--dshws-space-section);
  min-width: 0;
  padding: var(--dshws-space-group) 0;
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
  gap: var(--dshws-space-item);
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
  margin: var(--dshws-space-tight) 0 0;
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
.dshws-service-select:focus-visible,
.dshws-back-button:focus-visible,
.dshws-subtle-toggle:focus-visible,
.dshws-global-advanced-toggle:focus-visible,
.dshws-page .dshws-value-field[data-field$='ApiKeyEnv'] input[aria-invalid='true']:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

.dshws-section-title {
  margin: var(--dshws-space-section) 0 var(--dshws-space-item);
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
  gap: var(--dshws-space-item);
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


.dshws-subtle-toggle,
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


.dshws-chevron {
  flex: none;
  transition: transform 150ms var(--ds-ease-in-out, ease);
}

.dshws-subtle-toggle[aria-expanded='true'] .dshws-chevron,
.dshws-global-advanced-toggle[aria-expanded='true'] .dshws-chevron {
  transform: rotate(180deg);
}

.dshws-subgroup,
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
  overflow: hidden;
}

.dshws-subgroup[data-open='true'] .dshws-subgroup-inner,
.dshws-global-advanced-body[data-open='true'] .dshws-global-advanced-inner {
  overflow: visible;
}


.dshws-subgroup[data-open='false'] .dshws-subgroup-inner,
.dshws-global-advanced-body[data-open='false'] .dshws-global-advanced-inner {
  padding: 0;
}

.dshws-service-description {
  max-width: 68ch;
  margin: var(--dshws-space-item) 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-service-hint {
  margin-bottom: var(--dshws-space-item);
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
  padding: var(--dshws-space-item) 0;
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
  gap: var(--dshws-space-item);
  padding: var(--dshws-space-item) 0;
}

.dshws-value-field > div:last-child {
  min-width: 0;
}

.dshws-checks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dshws-space-item) var(--dshws-space-section);
}

.dshws-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dshws-space-item) var(--dshws-space-group);
  padding: var(--dshws-space-item) 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.dshws-action {
  display: inline-flex;
  align-items: center;
  gap: var(--dshws-space-item);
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
  gap: var(--dshws-space-item);
  padding: var(--dshws-space-item) 0;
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
  gap: var(--dshws-space-item);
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
.dshws-global-advanced-toggle {
  gap: var(--dshws-space-item);
  min-height: 40px;
  padding: var(--dshws-space-item) 0;
  text-align: left;
}

.dshws-subtle-toggle {
  width: 100%;
  justify-content: space-between;
  font-size: 12px;
}

.dshws-subgroup-inner {
  padding-left: var(--dshws-space-group);
}

.dshws-advanced {
  margin-top: var(--dshws-space-section);
  border-top: 0;
}

.dshws-global-advanced-toggle {
  width: 100%;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
}

.dshws-global-advanced-inner {
  padding-bottom: var(--dshws-space-item);
}






.dshws-message {
  margin: 0;
  padding: var(--dshws-space-item) 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-empty-state,
.dshws-page-note {
  margin: var(--dshws-space-group) 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}

.dshws-page-alert {
  margin: var(--dshws-space-group) 0;
  padding: var(--dshws-space-item) var(--dshws-space-group);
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
  justify-content: flex-end;
  margin: var(--dshws-space-group) 0 0;
  padding: var(--dshws-space-item) 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}

@media (hover: hover) {
  .dshws-help:hover,
  .dshws-subtle-toggle:hover,
  .dshws-global-advanced-toggle:hover {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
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

@container (max-width: 360px) {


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
  .dshws-service-list,
  .dshws-advanced,
  .dshws-actions,
  .dshws-credential-block {
    border-color: CanvasText;
  }

  .dshws-page-alert {
    border-color: CanvasText;
  }

  .dshws-page .dshws-value-field[data-field$='ApiKeyEnv'] input[aria-invalid='true']:focus-visible {
    border-color: CanvasText;
    outline-color: Highlight;
  }
}
.dshws-services-head {
  display: flex;
  align-items: baseline;
  gap: var(--dshws-space-item);
}
.dshws-services-count {
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dshws-workspace {
  display: grid;
  grid-template-columns: 218px minmax(0, 1fr);
  border-block: 1px solid var(--dsw-alias-border-l2);
  container-type: inline-size;
}
.dshws-service-list {
  display: flex;
  flex-direction: column;
  border-block: none;
  gap: var(--dshws-space-item);
  padding: var(--dshws-space-item) var(--dshws-space-item) var(--dshws-space-item) 0;
}
.dshws-service-row {
  display: flex;
  align-items: center;
  gap: var(--dshws-space-item);
  padding: 0;
  border-radius: var(--dsw-radius-sm);
  transition: background-color 150ms var(--ds-ease-in-out, ease);
}
.dshws-service-row-selected {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
}
.dshws-service-select {
  display: inline-flex;
  align-items: center;
  gap: var(--dshws-space-item);
  flex: 1;
  min-width: 0;
  min-height: 40px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 150ms var(--ds-ease-in-out, ease);
}
.dshws-service-select:hover {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 5%, transparent);
}
.dshws-service-select .dshws-backend-logo {
  width: 20px;
  height: 20px;
}
.dshws-service-row-status {
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.dshws-service-row-status-warning {
  color: var(--dsw-alias-label-primary);
}
.dshws-row-arrow {
  display: none;
  align-items: center;
  flex: none;
  padding-right: var(--dshws-space-item);
  color: var(--dsw-alias-label-tertiary);
}
.dshws-chevron-right {
  transform: rotate(-90deg);
}
.dshws-detail {
  min-width: 0;
  padding: var(--dshws-space-group) 0 var(--dshws-space-group) var(--dshws-space-section);
  border-left: 1px solid var(--dsw-alias-border-l2);
  animation: dshws-detail-in 150ms var(--ds-ease-in-out, ease);
}
@keyframes dshws-detail-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.dshws-back-button {
  display: none;
  align-items: center;
  margin: 0 0 var(--dshws-space-group);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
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
.dshws-detail-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 24px;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}
.dshws-advanced-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--dshws-space-tight);
  margin-top: var(--dshws-space-tight);
}
.dshws-advanced-error-link {
  margin-top: var(--dshws-space-item);
}
.dshws-advanced-group {
  margin-top: var(--dshws-space-group);
  min-width: 0;
}
.dshws-advanced-group-title {
  margin: 0 0 var(--dshws-space-item);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}
@container (max-width: 659px) {
  .dshws-workspace {
    grid-template-columns: 1fr;
  }
  .dshws-service-list {
    padding: var(--dshws-space-item) 0;
  }
  .dshws-workspace[data-drill='true'] .dshws-service-list {
    display: none;
  }
  .dshws-workspace[data-drill='false'] .dshws-detail {
    display: none;
  }
  .dshws-detail {
    border-left: 0;
    padding: var(--dshws-space-item) 0 var(--dshws-space-group);
  }
  .dshws-back-button {
    display: inline-flex;
  }
  .dshws-row-arrow {
    display: inline-flex;
  }
}
.dshws-detail-title-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--dshws-space-item);
}
.dshws-detail-keyless {
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
`;
