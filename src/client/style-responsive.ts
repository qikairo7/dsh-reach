export function settingsStyleResponsive() {
  return `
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

  .dshws-fetch-field {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'title menu'
      'note note';
    column-gap: var(--dshws-space-group);
  }

  .dshws-fetch-control {
    grid-area: menu;
    align-self: center;
  }

  .dshws-field-row {
    grid-template-columns: minmax(0, 1fr) auto;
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

  .dshws-detail {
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
}
