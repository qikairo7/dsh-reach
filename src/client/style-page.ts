export const PAGE_STYLE = `
.dshws-form-shell{display:flex;flex-direction:column;min-width:0}.dshws-primary{display:flex;flex-direction:column;min-width:0;padding:8px 16px;margin-bottom:24px;border-radius:8px;background:var(--dshws-panel)}
.dshws-primary-field{display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:0;padding:12px 0}
.dshws-primary-copy{flex:1;min-width:0}.dshws-primary-mode,.dshws-fetch-control{flex:none;display:flex;align-items:center;min-width:0}
.dshws-services-section{margin-bottom:24px;min-width:0}.dshws-services-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:12px}
.dshws-services-count{color:var(--dshws-muted);font-size:12px;font-variant-numeric:tabular-nums}.dshws-workspace{display:grid;grid-template-columns:188px minmax(0,1fr);gap:16px;align-items:start;min-width:0}
.dshws-service-list{display:flex;flex-direction:column;gap:4px;min-width:0}.dshws-service-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;min-width:0;padding:2px 6px 2px 12px;border-radius:8px;transition:background-color 160ms ease}
.dshws-service-row-selected{background:var(--dshws-active)}.dshws-service-copy{display:flex;flex-direction:column;min-width:0}
.dshws-service-select{display:flex;align-items:center;width:100%;min-height:40px;padding:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer}
.dshws-service-nameblock{display:flex;flex-direction:column;min-width:0}.dshws-service-name{min-width:0;color:var(--dshws-text);font-size:14px;font-weight:500;line-height:22px}
.dshws-service-row-selected .dshws-service-name{font-weight:600}.dshws-service-note{padding:0 0 4px}.dshws-service-meta-error,.dshws-status-error,.dshws-action-error,.dshws-message-error,.dshws-field-error,.dshws-status[data-tone=error]{color:var(--dshws-danger)}
.dshws-service-meta-warn,.dshws-status-warning,.dshws-key-unsaved,.dshws-key-clear-note,.dshws-status[data-tone=warning]{color:var(--dshws-warn)}
.dshws-detail{min-width:0;padding:16px 20px;border-radius:8px;background:var(--dshws-panel)}.dshws-detail-head{display:flex;flex-direction:column;gap:4px;margin-bottom:4px}
.dshws-detail-title-row{display:flex;align-items:baseline;flex-wrap:wrap;gap:12px}.dshws-detail-title{margin:0;color:var(--dshws-text);font-size:16px;font-weight:600;line-height:24px}
.dshws-detail-status-neutral{display:none}.dshws-service-description{margin:0;max-inline-size:var(--dshws-measure)}
.dshws-section-block{margin-top:20px}.dshws-block-title{margin:0 0 8px;color:var(--dshws-muted);font-size:12px;font-weight:600;line-height:18px}
.dshws-field-row{display:flex;align-items:center;justify-content:space-between;gap:12px 24px;min-width:0;padding:10px 0}
.dshws-field-copy{flex:1;min-width:0}.dshws-field-control{flex:none;display:flex;align-items:center;min-width:0}
.dshws-value-field,.dshws-field-stack{min-width:0;padding:8px 0}.dshws-field-stack .dshws-field-note{margin-bottom:8px}
.dshws-input-number{max-width:220px}.dshws-value-box,.dshws-secret-box{display:flex;flex-direction:column;gap:6px;min-width:0}
.dshws-value-box{width:100%;max-width:100%}.dshws-value-row{display:flex;align-items:center;gap:8px}.dshws-checks{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:4px}
.dshws-credential-block{display:flex;flex-direction:column;gap:8px}.dshws-key-slot{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:4px 12px;padding:12px;border-radius:6px;background:var(--dshws-surface)}
.dshws-key-main{display:contents}.dshws-key-main>.dshws-secret-box{display:contents}.dshws-key-slot .dshws-field-label{grid-column:1;grid-row:1;font-size:12px;font-weight:500;line-height:18px;color:var(--dshws-muted)}
.dshws-key-actions{grid-column:2;grid-row:1;display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px 8px}
.dshws-key-actions .dshws-quota-node{display:flex;align-items:center;gap:4px}.dshws-key-slot .dshws-input{grid-column:1/-1;grid-row:2}
.dshws-key-slot .dshws-field-error,.dshws-key-unsaved,.dshws-key-clear-note{grid-column:1/-1;grid-row:3;margin-top:4px;font-size:12px;line-height:18px}
.dshws-key-slot .dshws-key-saved{grid-column:1;grid-row:1;font-size:13px;font-weight:500;color:var(--dshws-text)}
.dshws-key-status-saved{font-size:13px;font-weight:500;color:var(--dshws-text)}.dshws-credential-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;min-height:36px}
.dshws-credential-state{flex:1;min-width:0}.dshws-actions{display:flex;flex-wrap:wrap;gap:8px 12px;padding-top:12px}
.dshws-action{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}.dshws-action-status:empty{display:none}
.dshws-field-error{margin:0;font-size:12px;line-height:18px;color:var(--dshws-danger)}.dshws-service-hint{margin:4px 0 0}
.dshws-message{margin:12px 0 0;padding:8px 12px;border-radius:6px;background:var(--dshws-surface)}.dshws-page-alert{margin:16px 0;padding:12px 16px;border-radius:6px;background:var(--dshws-panel);color:var(--dshws-danger);font-size:13px;line-height:20px}
.dshws-readonly{margin:0 0 16px;color:var(--dshws-muted);font-size:13px}.dshws-page-note{margin:16px 0}.dshws-service-advanced{margin-top:8px}
.dshws-advanced{min-width:0;margin-top:16px}.dshws-advanced-tabs{display:flex;margin-bottom:12px}.dshws-advanced-panel{min-width:0}
.dshws-advanced-group{min-width:0;margin-top:12px;padding-top:12px;border-top:1px solid var(--dshws-hairline)}.dshws-advanced-group-title{margin:0 0 4px;color:var(--dshws-muted);font-size:12px;font-weight:600;line-height:18px}
.dshws-advanced-group:not(:has([data-field]:not([hidden]))){display:none}.dshws-form-actions{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-top:24px;padding-top:16px;border-top:1px solid var(--dshws-hairline)}
.dshws-form-feedback{margin:0;color:var(--dshws-muted);font-size:12px;line-height:18px}.dshws-form-feedback:empty{display:none}
.dshws-form-buttons{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-inline-start:auto}.dshws-save-failure{margin:0;color:var(--dshws-danger);font-size:13px;line-height:20px}
.dshws-back-button{display:none;align-items:center;gap:8px;min-height:44px;margin:0 0 8px;padding:0;border:0;background:transparent;color:var(--dshws-muted);font-size:13px;cursor:pointer}
@media (hover:hover){.dshws-service-row:hover:not(.dshws-service-row-selected){background:var(--dshws-hover)}}@container (max-width:640px){.dshws-workspace{grid-template-columns:minmax(0,1fr)}
.dshws-workspace[data-drill=true] .dshws-service-list{display:none}.dshws-workspace[data-drill=false] .dshws-detail{display:none}
.dshws-back-button{display:inline-flex}.dshws-service-row{min-height:48px}}@container (max-width:420px){.dshws-primary-field,.dshws-field-row{flex-direction:column;align-items:stretch;gap:8px}
.dshws-primary-mode,.dshws-fetch-control,.dshws-field-control{width:100%;justify-content:flex-start}.dshws-key-slot{grid-template-columns:minmax(0,1fr)}
.dshws-key-actions{grid-column:1;grid-row:4;justify-content:flex-start}}@media (forced-colors:active){.dshws-button,.dshws-input{border:1px solid CanvasText}
.dshws-service-row-selected{outline:2px solid Highlight;outline-offset:-2px;background:transparent}}
`;
