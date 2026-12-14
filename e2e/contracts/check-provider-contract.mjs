#!/usr/bin/env node

import {
  a2IdentityTriplet,
  a3AvailabilitySendsNoRequest,
  a4ReturnShapes,
  a5SettingsReadLive,
  a6ExtraEntryPoints,
  b8ToolRegistryAndCredentialLogs,
  b9ProviderBoundaries,
} from './provider-contract/cases-a.mjs';
import {
  c1KeylessHeaderTable,
  c2KeenableFetchEnvelope,
  c4ExaFetchContentType,
  c5ExaSearchHighlightsOnly,
  c29AbortedSignalStaysOffTheWire,
  c38NoToolRegistration,
  c40NoProviderToolNames,
  c505AnySearchTimeoutCredentialAndEmptyFetch,
  c506KeenableFetchTruncationMarkers,
  c507Crawl4aiBalanceHeaderRecording,
  c508ExaFetchRejectsNonHttpUrl,
  c509ResultListRequiresAnArray,
  c537ApplyAssemblyWiresHostContext,
  c546UntrustedMarkerOnSearchAndFetch,
  c570TavilyRegisteredFreeAssembly,
  c571TavilyPaygoConfirmationGate,
} from './provider-contract/cases-c.mjs';
import { c489GeneratedBrandListStaysPinned, d22UserAgentSingleSource, d30ObserveBeforeMap } from './provider-contract/cases-d.mjs';
import {
  c460WireTransportInjectionPositiveProbe,
  c461WireTierSlotting,
  c462WireRequestAssembly,
  c463WireLoaderFailureDegrades,
  c464WireInjectedSenderSkipsLoader,
  c539WireTransportFailureRetriesNextSend,
  c540WireTransportBuiltOncePerSlotOnSuccess,
  c93KeenableSearchQuirks,
  f1TavilyDateBoundsAndZhihuSort,
} from './provider-contract/cases-tools.mjs';
import { runChecks, OFFLINE_FETCH_STUB } from '../../scripts/gates-lib.mjs';

globalThis.fetch = OFFLINE_FETCH_STUB;

const CHECKS = [
  ['A2', a2IdentityTriplet],
  ['A3', a3AvailabilitySendsNoRequest],
  ['A4', a4ReturnShapes],
  ['A5', a5SettingsReadLive],
  ['A6', a6ExtraEntryPoints],
  ['B8', b8ToolRegistryAndCredentialLogs],
  ['B9', b9ProviderBoundaries],
  ['C1', c1KeylessHeaderTable],
  ['C2', c2KeenableFetchEnvelope],
  ['C4', c4ExaFetchContentType],
  ['C5', c5ExaSearchHighlightsOnly],
  ['C29', c29AbortedSignalStaysOffTheWire],
  ['C38', c38NoToolRegistration],
  ['C40', c40NoProviderToolNames],
  ['D22', d22UserAgentSingleSource],
  ['D30', d30ObserveBeforeMap],
  ['C489', c489GeneratedBrandListStaysPinned],
  ['C93', c93KeenableSearchQuirks],
  ['F1', f1TavilyDateBoundsAndZhihuSort],
  ['C460', c460WireTransportInjectionPositiveProbe],
  ['C461', c461WireTierSlotting],
  ['C462', c462WireRequestAssembly],
  ['C463', c463WireLoaderFailureDegrades],
  ['C464', c464WireInjectedSenderSkipsLoader],
  ['C505', c505AnySearchTimeoutCredentialAndEmptyFetch],
  ['C506', c506KeenableFetchTruncationMarkers],
  ['C507', c507Crawl4aiBalanceHeaderRecording],
  ['C508', c508ExaFetchRejectsNonHttpUrl],
  ['C509', c509ResultListRequiresAnArray],
  ['C537', c537ApplyAssemblyWiresHostContext],
  ['C539', c539WireTransportFailureRetriesNextSend],
  ['C540', c540WireTransportBuiltOncePerSlotOnSuccess],
  ['C546', c546UntrustedMarkerOnSearchAndFetch],
  ['C570', c570TavilyRegisteredFreeAssembly],
  ['C571', c571TavilyPaygoConfirmationGate],
];

await runChecks(CHECKS, { note: 'paren' });
