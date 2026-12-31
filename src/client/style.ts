export const SETTINGS_STYLE = `
.dshws-page { --dshws-space-1: 4px; --dshws-space-2: 8px; --dshws-space-3: 12px; --dshws-space-4: 16px; --dshws-space-6: 24px; --dshws-space-8: 32px; --dshws-space-12: 48px; --dshws-text-sm: 12px; --dshws-leading-sm: 18px; --dshws-text-base: 14px; --dshws-leading-base: 20px; --dshws-text-md: 16px; --dshws-leading-md: 24px; --dshws-radius-xs: 4px; --dshws-radius-sm: 4px; --dshws-radius-md: 8px; --dshws-radius-pill: 999px; --dshws-duration: 120ms; --dshws-measure: 64ch; box-sizing: border-box; width: 100%; max-width: 880px; min-width: 0; margin: 0; padding: 0; container-type: inline-size; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family, Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei UI", sans-serif); font-size: var(--dshws-text-base); font-weight: 400; line-height: var(--dshws-leading-base); text-autospace: normal; line-break: strict; }
.dshws-page:lang(zh) { --dshws-measure: 40ic; }
.dshws-page *, .dshws-page *::before, .dshws-page *::after { box-sizing: border-box; font-family: inherit; }
.dshws-page :where(button, input, [role=tab], [role=radio]) { font-size: var(--dshws-text-base); line-height: var(--dshws-leading-base); }
.dshws-page :where(button, [role=tab], [role=radio]) { font-weight: 500; }
.dshws-page :where(input[type=number], [data-field$=ApiKeyEnv] input, [data-field$=Order] input, [data-field$=Providers] input) { font-family: var(--ds-font-family-code, ui-monospace, "Cascadia Mono", Consolas, monospace); font-variant-numeric: tabular-nums; }
.dshws-section-title, .dshws-detail-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: var(--dshws-text-md); font-weight: 600; line-height: var(--dshws-leading-md); text-wrap: balance; }
.dshws-field-label { display: block; min-width: 0; color: var(--dsw-alias-label-primary); font-size: var(--dshws-text-base); font-weight: 500; line-height: var(--dshws-leading-base); overflow-wrap: anywhere; }
.dshws-primary .dshws-field-label { font-size: var(--dshws-text-base); font-weight: 500; }
.dshws-primary-note, .dshws-field-note, .dshws-service-hint, .dshws-service-description, .dshws-credential-state, .dshws-key-saved, .dshws-key-unsaved, .dshws-action-status, .dshws-message, .dshws-detail-keyless, .dshws-status, .dshws-service-row-status, .dshws-page-note { color: var(--dsw-alias-label-tertiary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); font-weight: 400; text-wrap: pretty; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.dshws-primary-note, .dshws-field-note { margin: var(--dshws-space-1) 0 0; max-inline-size: var(--dshws-measure); }
.dshws-primary { display: flex; flex-direction: column; min-width: 0; }
.dshws-primary-field { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--dshws-space-3) var(--dshws-space-6); min-width: 0; padding: var(--dshws-space-3) 0; }
.dshws-primary-field:first-child { padding-top: 0; }
.dshws-primary-copy, .dshws-field-copy { min-width: 0; }
.dshws-primary-mode, .dshws-fetch-control { display: flex; justify-content: flex-end; min-width: 0; }
.dshws-services { display: flex; flex-direction: column; gap: var(--dshws-space-3); min-width: 0; margin-top: var(--dshws-space-8); }
.dshws-services-head { display: flex; align-items: center; justify-content: space-between; gap: var(--dshws-space-3); }
.dshws-services-count { color: var(--dsw-alias-label-tertiary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); font-variant-numeric: tabular-nums; }
.dshws-workspace { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--dshws-space-6); min-width: 0; container-type: inline-size; }
.dshws-service-list { display: flex; flex-direction: column; gap: var(--dshws-space-1); min-width: 0; align-self: start; }
.dshws-service-row { position: relative; display: flex; align-items: center; min-width: 0; padding-inline-end: var(--dshws-space-2); border-radius: var(--dshws-radius-md); transition: background-color var(--dshws-duration) ease; }
.dshws-service-row-selected { background: var(--dsw-alias-interactive-bg-hover); }
.dshws-service-select { display: flex; align-items: center; gap: var(--dshws-space-2); flex: 1; min-width: 0; padding: var(--dshws-space-2); border: 0; border-radius: var(--dshws-radius-md); background: transparent; color: inherit; text-align: left; cursor: pointer; }
.dshws-service-name { min-width: 0; color: var(--dsw-alias-label-secondary); font-weight: 500; overflow-wrap: anywhere; }
.dshws-service-row-selected .dshws-service-name { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dshws-service-nameblock { display: flex; flex: 1; flex-direction: column; gap: var(--dshws-space-1); min-width: 0; }
.dshws-service-row-status { min-width: 0; overflow-wrap: anywhere; }
.dshws-service-row-status-warning, .dshws-service-row-status-error { color: var(--dsw-alias-state-error-primary); }
.dshws-status { display: inline-flex; align-items: center; flex-wrap: wrap; gap: var(--dshws-space-1); min-width: 0; overflow-wrap: anywhere; }
.dshws-state-dot { position: relative; display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-label-tertiary); }
.dshws-state-dot-done { background: var(--dsw-alias-state-success-primary); }
.dshws-state-dot-warning { background: var(--dsw-alias-state-warn-primary); }
.dshws-state-dot-error { background: var(--dsw-alias-state-error-primary); }
.dshws-state-dot-idle { background: var(--dsw-alias-label-tertiary); }
.dshws-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: 0; overflow: hidden; clip: rect(0, 0, 0, 0); clip-path: inset(50%); border: 0; white-space: nowrap; }
.dshws-row-arrow { display: none; align-items: center; flex: none; color: var(--dsw-alias-label-tertiary); }
.dshws-chevron { flex: none; transition: transform var(--dshws-duration) ease; }
.dshws-chevron-right { transform: rotate(-90deg); }
.dshws-subtle-toggle[aria-expanded=true] .dshws-chevron, .dshws-global-advanced-toggle[aria-expanded=true] .dshws-chevron { transform: rotate(180deg); }
.dshws-subgroup, .dshws-global-advanced-body { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: 0fr; visibility: hidden; transition: grid-template-rows var(--dshws-duration) ease, visibility var(--dshws-duration) step-end; }
.dshws-subgroup[data-open=true], .dshws-global-advanced-body[data-open=true] { grid-template-rows: 1fr; visibility: visible; transition: grid-template-rows var(--dshws-duration) ease, visibility 0ms; }
.dshws-subgroup-inner, .dshws-global-advanced-inner { min-height: 0; min-width: 0; overflow: hidden; }
.dshws-subgroup[data-open=true] .dshws-subgroup-inner, .dshws-global-advanced-body[data-open=true] .dshws-global-advanced-inner { overflow: visible; }
.dshws-subgroup-inner { padding-top: var(--dshws-space-2); }
.dshws-button { display: inline-flex; align-items: center; justify-content: center; gap: var(--dshws-space-1); min-height: 32px; padding: var(--dshws-space-1) var(--dshws-space-3); border: 1px solid transparent; border-radius: var(--dshws-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font-weight: 500; cursor: pointer; transition: background-color var(--dshws-duration) ease, border-color var(--dshws-duration) ease; }
.dshws-button-sm { min-height: 32px; padding: var(--dshws-space-1) var(--dshws-space-3); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); border-radius: var(--dshws-radius-md); }
.dshws-button-outline { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-button-elevated-fill, var(--dsw-alias-bg-layer-1)); }
.dshws-button-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-on-color)); }
.dshws-button-ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
.dshws-button:disabled { cursor: not-allowed; opacity: 0.4; }
.dshws-button[aria-busy=true] { cursor: progress; }
.dshws-input { min-height: 32px; width: 100%; padding: var(--dshws-space-1) var(--dshws-space-2); border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dshws-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.dshws-input:focus { border-color: var(--dsw-alias-state-business-primary); outline: none; }
.dshws-input[aria-invalid=true] { border-color: var(--dsw-alias-state-error-primary); }
.dshws-input:disabled { opacity: 0.56; cursor: not-allowed; }
.dshws-segmented { display: inline-flex; flex-wrap: wrap; gap: var(--dshws-space-1); padding: var(--dshws-space-1); border-radius: var(--dshws-radius-md); background: var(--dsw-alias-interactive-bg-hover); max-width: 100%; }
.dshws-segment { min-height: 32px; padding: var(--dshws-space-1) var(--dshws-space-3); border: 0; border-radius: var(--dshws-radius-xs); background: transparent; color: var(--dsw-alias-label-secondary); font-weight: 500; cursor: pointer; transition: background-color var(--dshws-duration) ease, color var(--dshws-duration) ease; }
.dshws-segment[aria-selected=true], .dshws-segment[aria-checked=true] { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
.dshws-segment:disabled { cursor: not-allowed; opacity: 0.4; }
.dshws-switch { position: relative; flex: none; width: 40px; height: 24px; padding: 0; border: 0; border-radius: var(--dshws-radius-pill); corner-shape: round; background: var(--dsw-alias-border-l3); cursor: pointer; transition: background-color var(--dshws-duration) ease; }
.dshws-switch[aria-checked=true] { background: var(--dsw-alias-state-business-primary); }
.dshws-switch::after { content: ""; position: absolute; top: 4px; left: 4px; width: 16px; height: 16px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-switch-thumb, #fff); transition: transform var(--dshws-duration) ease; }
.dshws-switch[aria-checked=true]::after { transform: translateX(16px); }
.dshws-switch:disabled { cursor: not-allowed; opacity: 0.5; }
.dshws-checkbox { position: relative; flex: none; width: 16px; height: 16px; padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dshws-radius-xs); background: var(--dsw-alias-bg-layer-1); cursor: pointer; }
.dshws-checkbox[aria-checked=true] { border-color: var(--dsw-alias-button-primary-fill); background: var(--dsw-alias-button-primary-fill); }
.dshws-checkbox[aria-checked=true]::after { content: ""; position: absolute; left: 4px; top: 0; width: 4px; height: 8px; border: solid var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-on-color)); border-width: 0 2px 2px 0; transform: rotate(45deg); }
.dshws-undo { padding: var(--dshws-space-1) var(--dshws-space-2); border: 0; border-radius: var(--dshws-radius-xs); background: transparent; color: var(--dsw-alias-state-business-primary); cursor: pointer; }
.dshws-call-annotation { color: var(--dsw-alias-label-secondary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); margin-inline-start: var(--dshws-space-2); }
.dshws-page :focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
.dshws-page :focus:not(:focus-visible) { outline: none; }
.dshws-detail { min-width: 0; padding: 0; }
.dshws-back-button { display: none; align-items: center; gap: var(--dshws-space-2); margin: 0 0 var(--dshws-space-3); padding: var(--dshws-space-1) 0; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dshws-detail-head { display: flex; align-items: flex-start; gap: var(--dshws-space-3); }
.dshws-detail-titles { display: flex; flex: 1; flex-direction: column; gap: var(--dshws-space-1); min-width: 0; }
.dshws-detail-title-row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--dshws-space-2) var(--dshws-space-3); }
.dshws-detail-keyless { color: var(--dsw-alias-label-tertiary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); font-variant-numeric: tabular-nums; }
.dshws-service-description { margin: var(--dshws-space-2) 0 0; max-inline-size: var(--dshws-measure); }
.dshws-service-hint { margin: var(--dshws-space-1) 0 var(--dshws-space-3); max-inline-size: var(--dshws-measure); }
.dshws-page [data-field][hidden] { display: none; }
.dshws-field-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--dshws-space-2) var(--dshws-space-6); min-width: 0; padding: var(--dshws-space-3) 0; }
.dshws-field-control { display: flex; align-items: center; justify-content: flex-end; min-width: 0; max-width: 100%; }
.dshws-value-field { display: flex; flex-direction: column; gap: var(--dshws-space-1); min-width: 0; padding: var(--dshws-space-3) 0; }
.dshws-value-field > *, .dshws-value-field input { width: 100%; min-width: 0; max-width: 100%; }
.dshws-value-field p { margin: 0; max-width: var(--dshws-measure); overflow-wrap: anywhere; }
.dshws-value-box { display: flex; flex-direction: column; gap: var(--dshws-space-1); width: 100%; min-width: 0; }
.dshws-value-row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--dshws-space-2); }
.dshws-field-stack { display: flex; flex-direction: column; gap: var(--dshws-space-2); min-width: 0; padding: var(--dshws-space-3) 0; }
.dshws-checks { display: flex; flex-wrap: wrap; gap: var(--dshws-space-2) var(--dshws-space-4); }
.dshws-check-row, .dshws-switch-row { display: inline-flex; align-items: center; gap: var(--dshws-space-2); min-width: 0; flex: none; }
.dshws-check-label { color: var(--dsw-alias-label-primary); cursor: pointer; overflow-wrap: anywhere; }
.dshws-page-alert { margin: var(--dshws-space-4) 0; padding: var(--dshws-space-3) var(--dshws-space-4); border: 1px solid var(--dsw-alias-state-error-primary); border-radius: var(--dshws-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); text-wrap: pretty; overflow-wrap: anywhere; }
.dshws-note-error, .dshws-action-error, .dshws-message-error, .dshws-field-error { color: var(--dsw-alias-state-error-primary); }
.dshws-field-error { margin: 0; font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); }
.dshws-readonly { margin: 0 0 var(--dshws-space-3); color: var(--dsw-alias-label-tertiary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); }
.dshws-page-note { margin: var(--dshws-space-4) 0; }
.dshws-actions { display: flex; flex-wrap: wrap; gap: var(--dshws-space-2) var(--dshws-space-4); padding: var(--dshws-space-3) 0; }
.dshws-action { display: flex; align-items: center; flex-wrap: wrap; gap: var(--dshws-space-2); min-width: 0; max-width: 100%; }
.dshws-action-status:empty { display: none; }
.dshws-action-status { min-width: 0; overflow-wrap: anywhere; }
.dshws-credential-block { display: flex; flex-direction: column; gap: var(--dshws-space-2); margin: var(--dshws-space-3) 0; padding: var(--dshws-space-4); border-radius: var(--dshws-radius-md); background: var(--dsw-alias-bg-module-platform); }
.dshws-key-slot { display: flex; align-items: flex-start; flex-wrap: wrap; gap: var(--dshws-space-2) var(--dshws-space-3); min-width: 0; }
.dshws-key-slot > :first-child { flex: 1 1 200px; min-width: 0; }
.dshws-key-actions { display: inline-flex; align-items: center; flex-wrap: wrap; gap: var(--dshws-space-2); max-width: 100%; }
.dshws-secret-box { display: flex; flex-direction: column; gap: var(--dshws-space-1); min-width: 0; }
.dshws-service-advanced { margin-top: var(--dshws-space-2); border-top: 1px solid var(--dsw-alias-border-l2); }
.dshws-subtle-toggle, .dshws-global-advanced-toggle { display: flex; align-items: center; justify-content: space-between; gap: var(--dshws-space-2); width: 100%; min-height: 32px; padding: var(--dshws-space-2) 0; border: 0; border-radius: var(--dshws-radius-xs); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); font-weight: 500; text-align: left; cursor: pointer; transition: color var(--dshws-duration) ease; }
.dshws-global-advanced-toggle { font-size: var(--dshws-text-md); line-height: var(--dshws-leading-md); font-weight: 600; color: var(--dsw-alias-label-primary); padding: 0; }
.dshws-advanced { min-width: 0; margin-top: var(--dshws-space-8); }
.dshws-advanced-tabs { display: flex; flex-wrap: wrap; gap: var(--dshws-space-2); margin-top: var(--dshws-space-4); }
.dshws-advanced-tabs > * { max-width: 100%; }
.dshws-advanced-error-link { margin: var(--dshws-space-2) 0 0; }
.dshws-advanced-panel { min-width: 0; padding-top: var(--dshws-space-3); }
.dshws-advanced-group { min-width: 0; margin-top: var(--dshws-space-4); }
.dshws-advanced-group:not(:has([data-field]:not([hidden]))) { display: none; }
.dshws-advanced-group-title { margin: 0 0 var(--dshws-space-1); color: var(--dsw-alias-label-secondary); font-size: var(--dshws-text-base); font-weight: 600; line-height: var(--dshws-leading-base); text-wrap: balance; }
.dshws-message { margin: var(--dshws-space-2) 0 0; }
.dshws-form-shell { display: flex; flex-direction: column; min-width: 0; }
.dshws-form-actions { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--dshws-space-3); margin-top: var(--dshws-space-6); padding-top: var(--dshws-space-4); border-top: 1px solid var(--dsw-alias-border-l2); }
.dshws-form-buttons { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: var(--dshws-space-2); margin-inline-start: auto; }
.dshws-save-failure { flex: 1 1 240px; min-width: 0; margin: 0; color: var(--dsw-alias-state-error-primary); font-size: var(--dshws-text-sm); line-height: var(--dshws-leading-sm); overflow-wrap: anywhere; }
@media (hover: hover) {
.dshws-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshws-button-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-on-color)); }
.dshws-button-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshws-subtle-toggle:hover, .dshws-global-advanced-toggle:hover, .dshws-back-button:hover { color: var(--dsw-alias-label-primary); }
.dshws-service-row:hover:not(.dshws-service-row-selected) { background: var(--dsw-alias-interactive-bg-hover); }
.dshws-service-select:hover .dshws-service-name { color: var(--dsw-alias-label-primary); }
.dshws-segment:hover:not([aria-selected=true]):not([aria-checked=true]) { color: var(--dsw-alias-label-primary); }
.dshws-subtle-toggle, .dshws-global-advanced-toggle { border-radius: var(--dshws-radius-xs); }
}
@container (max-width: 640px) {
.dshws-primary-field { grid-template-columns: minmax(0, 1fr); gap: var(--dshws-space-2); }
.dshws-primary-mode, .dshws-fetch-control, .dshws-field-control { justify-content: flex-start; width: 100%; }
.dshws-mode-field .dshws-segmented, .dshws-fetch-control > .dshws-segmented { width: 100%; }
.dshws-segment { flex: 1; }
.dshws-field-row { grid-template-columns: minmax(0, 1fr); gap: var(--dshws-space-2); }
.dshws-field-control > .dshws-segmented { width: 100%; }
.dshws-credential-block { padding: var(--dshws-space-3); }
}
@container (max-width: 640px) {
.dshws-workspace { grid-template-columns: minmax(0, 1fr); gap: var(--dshws-space-4); }
.dshws-workspace[data-drill=true] .dshws-service-list { display: none; }
.dshws-workspace[data-drill=false] .dshws-detail { display: none; }
.dshws-back-button { display: inline-flex; }
.dshws-row-arrow { display: inline-flex; }
}
@media (pointer: coarse) {
.dshws-button, .dshws-button-sm, .dshws-segment, .dshws-input { min-height: 40px; }
}
@media (prefers-reduced-motion: reduce) {
.dshws-page *, .dshws-page *::before, .dshws-page *::after { scroll-behavior: auto; transition-duration: 0ms !important; animation-duration: 0ms !important; }
}
@media (forced-colors: active) {
.dshws-button, .dshws-input, .dshws-service-row-selected { border: 1px solid CanvasText; }
.dshws-service-row-selected .dshws-service-select, .dshws-segment[aria-selected=true], .dshws-segment[aria-checked=true] { outline: 2px solid Highlight; outline-offset: -2px; background: transparent; color: CanvasText; }
.dshws-page [role=switch] { border: 1px solid CanvasText; background: transparent; }
.dshws-page [role=switch][aria-checked=true] { background: Highlight; }
.dshws-switch::after { background: CanvasText; }
.dshws-page [role=switch][aria-checked=true]::after { background: HighlightText; }
.dshws-page :focus-visible { outline-color: Highlight; }
}
`;
