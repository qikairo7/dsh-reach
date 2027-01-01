export const ANNOTATION_STYLE = `
.dshws-call-annotation,.dshws-annotation-popover{--at:var(--dsw-alias-label-primary);--am:var(--dsw-alias-label-secondary);--af:var(--dsw-alias-label-tertiary);--ae:var(--dsw-alias-state-error-primary);--aw:var(--dsw-alias-state-warn-label);--ab:var(--dsw-alias-border-l1)}
.dshws-call-annotation{display:inline-flex;margin-inline-start:8px;font-size:12px;line-height:18px;vertical-align:middle;max-width:min(100%,420px);color:var(--am);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif)}
.dshws-annotation-trigger{display:inline-flex;align-items:center;min-height:24px;padding:0 8px;border:0;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover);color:var(--at);font-size:12px;font-weight:500;line-height:18px;cursor:pointer;transition:background-color 140ms ease;max-width:100%}
.dshws-annotation-trigger:hover{background:var(--dsw-alias-interactive-bg-active)}.dshws-annotation-trigger[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-active)}
.dshws-annotation-label{display:inline-flex;align-items:center;gap:6px;min-width:0;white-space:nowrap}.dshws-annotation-label > span:nth-child(2){overflow:hidden;text-overflow:ellipsis}
.dshws-annotation-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--am)}.dshws-annotation-dot[data-outcome=failed]{background:var(--ae)}
.dshws-annotation-dot[data-outcome=empty]{background:var(--aw)}.dshws-annotation-chevron{color:var(--am);font-size:12px}
.dshws-annotation-popover{z-index:10000;box-sizing:border-box;padding:16px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-module-platform));color:var(--at);box-shadow:var(--dsw-shadow-lv3,0 8px 28px rgba(0,0,0,.14));font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif);font-size:12px;line-height:18px}
.dshws-annotation-card{display:flex;flex-direction:column;gap:12px}.dshws-annotation-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dshws-annotation-title{font-size:14px;font-weight:600;line-height:22px;color:var(--at)}.dshws-annotation-outcome{font-size:12px;font-weight:500;color:var(--am)}
.dshws-annotation-outcome[data-outcome=failed],.dshws-annotation-reason,.dshws-step-row[data-step-status=failed] .dshws-step-mark{color:var(--ae)}
.dshws-annotation-outcome[data-outcome=empty],.dshws-step-row[data-step-status=empty] .dshws-step-mark{color:var(--aw)}
.dshws-annotation-meta,.dshws-annotation-reason{margin:0;font-size:12px;line-height:18px;color:var(--am);font-variant-numeric:tabular-nums}
.dshws-annotation-reason{color:var(--ae)}.dshws-annotation-steps{display:flex;flex-direction:column;gap:8px;padding-top:12px;border-top:1px solid var(--ab)}
.dshws-step-row{display:grid;grid-template-columns:16px minmax(64px,auto) minmax(0,1fr);align-items:baseline;gap:8px;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.dshws-step-mark{font-weight:600;text-align:center;color:var(--af)}.dshws-step-row[data-step-status=used] .dshws-step-mark{color:var(--dsw-alias-state-success-primary,var(--at))}
.dshws-step-provider{font-weight:500;color:var(--at);overflow-wrap:anywhere}.dshws-step-detail{color:var(--am);overflow-wrap:anywhere}
.dshws-annotation-footnote{margin:0;padding-top:8px;border-top:1px solid var(--ab);font-size:12px;line-height:18px;color:var(--am)}
.dshws-call-annotation :focus-visible,.dshws-annotation-popover :focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
`;
