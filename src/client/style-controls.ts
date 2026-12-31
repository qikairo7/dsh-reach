export const CONTROLS_STYLE = `
.dshws-button{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:36px;padding:8px 16px;border:1px solid var(--dshws-line2);border-radius:6px;background:var(--dsw-alias-button-elevated-fill);color:var(--dshws-text);font-size:13px;font-weight:500;line-height:20px;white-space:nowrap;cursor:pointer;transition:background-color 160ms ease,border-color 160ms ease}
.dshws-button:active:not(:disabled){transform:translateY(1px)}.dshws-button-sm{min-height:32px;padding:4px 12px}
.dshws-button-primary{border-color:transparent;background:var(--dshws-btn);color:var(--dshws-onbtn);font-size:14px;min-width:88px}
.dshws-button-ghost{border-color:transparent;background:transparent;color:var(--dshws-muted)}.dshws-button:disabled,.dshws-segment:disabled,.dshws-switch:disabled,.dshws-checkbox:disabled{cursor:not-allowed;opacity:.45}
.dshws-button[aria-busy=true]{cursor:progress}[data-probe] .dshws-button{min-width:88px}[data-probe] .dshws-button[aria-busy=true]{min-width:88px}
.dshws-input{min-height:36px;width:100%;min-width:0;padding:4px 12px;border:1px solid var(--dshws-line);border-radius:6px;background:var(--dshws-surface);color:var(--dshws-text);font-size:14px;line-height:22px;transition:border-color 160ms ease}
.dshws-input:focus{border-color:var(--dsw-alias-state-business-primary);outline:none}.dshws-input:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dshws-input[aria-invalid=true]{border-color:var(--dshws-danger)}.dshws-input:disabled{cursor:not-allowed;color:var(--dshws-faint)}
.dshws-segmented{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;padding:4px;border-radius:8px;background:var(--dshws-hover);max-width:100%}
.dshws-segment{display:inline-flex;align-items:center;justify-content:center;min-height:32px;padding:4px 16px;border:0;border-radius:6px;background:transparent;color:var(--dshws-muted);font-size:13px;font-weight:500;line-height:20px;cursor:pointer;transition:background-color 160ms ease,color 160ms ease}
.dshws-segment[aria-selected=true],.dshws-segment[aria-checked=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dshws-text);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.dshws-chip-group{padding:0;background:transparent;gap:8px}.dshws-chip-group .dshws-segment{padding:4px 12px;border:1px solid var(--dshws-line);background:transparent;color:var(--dshws-text);border-radius:6px}
.dshws-chip-group .dshws-segment[aria-checked=true]{background:var(--dshws-text);color:var(--dsw-alias-bg-layer-1);border-color:var(--dshws-text)}
.dshws-switch{position:relative;flex:none;width:40px;height:24px;padding:0;border:0;border-radius:999px;background:var(--dshws-line2);cursor:pointer;transition:background-color 160ms ease}
.dshws-switch::before{content:"";position:absolute;inset:-10px -2px}.dshws-switch[aria-checked=true]{background:var(--dshws-btn)}
.dshws-switch::after{content:"";position:absolute;top:4px;left:4px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:transform 160ms ease}
.dshws-switch[aria-checked=true]::after{transform:translateX(16px);background:var(--dshws-onbtn)}.dshws-checkbox{position:relative;flex:none;width:18px;height:18px;padding:0;border:1px solid var(--dshws-line2);border-radius:4px;background:var(--dshws-surface);cursor:pointer}
.dshws-checkbox[aria-checked=true]{border-color:var(--dshws-btn);background:var(--dshws-btn)}.dshws-checkbox[aria-checked=true]::after{content:"";position:absolute;left:5px;top:1px;width:5px;height:10px;border:solid var(--dshws-onbtn);border-width:0 2px 2px 0;transform:rotate(45deg)}
.dshws-switch-row{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:44px;min-height:44px;flex:none}
.dshws-check-row{display:inline-flex;align-items:center;gap:8px;min-height:32px}.dshws-check-label{color:var(--dshws-text);font-size:13px;cursor:pointer}
.dshws-undo{padding:4px 0;border:0;background:transparent;color:var(--dsw-alias-link);font-size:12px;cursor:pointer}
.dshws-disclosure{border-top:1px solid var(--dshws-hairline)}.dshws-disclosure-trigger{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:48px;padding:12px 0;border:0;background:transparent;color:var(--dshws-text);font-size:14px;font-weight:500;text-align:left;cursor:pointer}
.dshws-disclosure-trigger svg{color:var(--dshws-muted);transition:transform 160ms ease}.dshws-disclosure[data-open=true] .dshws-disclosure-trigger svg{transform:rotate(180deg)}
.dshws-disclosure-panel{display:grid;grid-template-rows:0fr;overflow:hidden;opacity:0;visibility:hidden;transition:grid-template-rows 160ms ease,opacity 160ms ease,visibility 160ms step-end}
.dshws-disclosure-panel[data-open=true]{grid-template-rows:1fr;opacity:1;visibility:visible;transition:grid-template-rows 160ms ease,opacity 160ms ease}
.dshws-disclosure-inner{min-height:0;min-width:0;padding-bottom:8px}@media (hover:hover){.dshws-button:hover:not(:disabled):not(.dshws-button-primary){background:var(--dshws-hover)}
.dshws-button-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}.dshws-button-ghost:hover:not(:disabled){color:var(--dshws-text)}
.dshws-segment:hover:not([aria-selected=true]):not([aria-checked=true]){color:var(--dshws-text)}}
`;
