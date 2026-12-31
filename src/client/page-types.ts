import type { SettingsRow } from './catalog.ts';
import type { HostPrimitives, HostReact } from './host.ts';

export type SetState<Value> = (next: Value | ((previous: Value) => Value)) => void;

export type MenuState = { items: Array<{ id: string; label: string }>; label: string; open: boolean; disabled?: boolean };

export type ActionToken = { key: string; seq: number };

export type ActionReading = { text: string; error: boolean };

export type RuntimeState = {
  actionSeq: number;
  active: Map<string, number>;
  credentialSeq: number;
};

export type VerifyTarget = {
  key: string;
  providerId: string;
  capability: 'search' | 'fetch';
  labelKey: string;
  enabledKey?: string;
};

export type SettingsPageDeps = { React: HostReact; h: HostReact['createElement']; UI: HostPrimitives };

export type FocusNodes = {
  choice: Map<string, HTMLElement | null>;
  detail: Map<string, HTMLElement | null>;
  back: Map<string, HTMLElement | null>;
};

export type BackendStatus = { dot: 'idle' | 'warning' | 'done' | 'error' | null; tone: string; text: string; key: string };

export type BackendView = {
  referenceRow: SettingsRow | undefined;
  enabled: boolean;
  targets: VerifyTarget[];
  advanced: boolean;
  mainRows: SettingsRow[];
  advancedRows: SettingsRow[];
  mainCredentials: boolean;
  status: BackendStatus;
  unsaved: boolean;
  message: ActionReading | undefined;
  advancedId: string;
  detailId: string;
  statusId: string;
};
