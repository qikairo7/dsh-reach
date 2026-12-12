#!/usr/bin/env node

import {
  a1ClassSectionOrder,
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
  c29AbortedSignalStaysOffTheWire,
  c5ExaSearchHighlightsOnly,
  c38NoToolRegistration,
  c39NoXSearchTool,
  c40NoProviderToolNames,
  c505AnySearchTimeoutCredentialAndEmptyFetch,
  c506KeenableFetchTruncationMarkers,
  c507Crawl4aiBalanceHeaderRecording,
  c508ExaFetchRejectsNonHttpUrl,
  c509ResultListRequiresAnArray,
  c537ApplyAssemblyWiresHostContext,
  c546UntrustedMarkerOnSearchAndFetch,
} from './provider-contract/cases-c.mjs';
import {
  c485XRequestHeadersRideGeneratedBrands,
  c486XGraphqlHeadersRideGeneratedBrands,
  c487BilibiliRequestHeadersRideGeneratedBrands,
  c488XiaohongshuUaStaysAlignedWithItsTransportBrowser,
  c489GeneratedBrandListStaysPinned,
  d22UserAgentSingleSource,
  d30ObserveBeforeMap,
  d32GithubTypeOperatorsAndReleases,
} from './provider-contract/cases-d.mjs';
import {
  e1WbiVectorsPinnedBeforeLive,
  e2DmImgFixedVector,
  e4CatbusXhsSignedSearchShape,
  e3BiliSearchParameterTable,
  e5BiliSubtitleClock,
  e6SubtitleTracksFailLoudAndFetchInParallel,
  e7ToolBodiesAreBoundedAndValidated,
  e8PlatformScriptFailuresAreNotCached,
  e9BiliUnmappedStatusStaysUpstreamChanged,
  e10BiliBodyReadFailureStaysRaw,
  c134BingSerpQuirks,
  c500BingBadSchemeHref,
  c93KeenableSearchQuirks,
  f1TavilyDateBoundsAndZhihuSort,
  c460WireTransportInjectionPositiveProbe,
  c461WireTierSlotting,
  c462WireRequestAssembly,
  c463WireLoaderFailureDegrades,
  c464WireInjectedSenderSkipsLoader,
  c539WireTransportFailureRetriesNextSend,
  c540WireTransportBuiltOncePerSlotOnSuccess,
  c515BiliFetchFailureCodes,
  c516XSearchMapRejectsJunk,
  c517XProviderGuards,
  c518XhsOpenClientNeedsSession,
  c519XClientViewPieces,
  c520XClientReadJsonSurfacesRealErrors,
  c521XCookieJsonArrayForm,
  c522XhsSearchFiltersBody,
  c523XhsReadJsonStatusAndReadErrors,
  c524XhsTitleStripsMarkup,
} from './provider-contract/cases-tools.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CHECKS = [
  ['A1', a1ClassSectionOrder],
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
  ['C39', c39NoXSearchTool],
  ['C40', c40NoProviderToolNames],
  ['D22', d22UserAgentSingleSource],
  ['D30', d30ObserveBeforeMap],
  ['D32', d32GithubTypeOperatorsAndReleases],
  ['C485', c485XRequestHeadersRideGeneratedBrands],
  ['C486', c486XGraphqlHeadersRideGeneratedBrands],
  ['C487', c487BilibiliRequestHeadersRideGeneratedBrands],
  ['C488', c488XiaohongshuUaStaysAlignedWithItsTransportBrowser],
  ['C489', c489GeneratedBrandListStaysPinned],
  ['E1', e1WbiVectorsPinnedBeforeLive],
  ['E2', e2DmImgFixedVector],
  ['E3', e3BiliSearchParameterTable],
  ['E4', e4CatbusXhsSignedSearchShape],
  ['E5', e5BiliSubtitleClock],
  ['E6', e6SubtitleTracksFailLoudAndFetchInParallel],
  ['E7', e7ToolBodiesAreBoundedAndValidated],
  ['E8', e8PlatformScriptFailuresAreNotCached],
  ['E9', e9BiliUnmappedStatusStaysUpstreamChanged],
  ['E10', e10BiliBodyReadFailureStaysRaw],
  ['C134', c134BingSerpQuirks],
  ['C500', c500BingBadSchemeHref],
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
  ['C515', c515BiliFetchFailureCodes],
  ['C516', c516XSearchMapRejectsJunk],
  ['C517', c517XProviderGuards],
  ['C518', c518XhsOpenClientNeedsSession],
  ['C519', c519XClientViewPieces],
  ['C520', c520XClientReadJsonSurfacesRealErrors],
  ['C521', c521XCookieJsonArrayForm],
  ['C522', c522XhsSearchFiltersBody],
  ['C523', c523XhsReadJsonStatusAndReadErrors],
  ['C524', c524XhsTitleStripsMarkup],
  ['C539', c539WireTransportFailureRetriesNextSend],
  ['C540', c540WireTransportBuiltOncePerSlotOnSuccess],
  ['C546', c546UntrustedMarkerOnSearchAndFetch],
];

function oneLine(message) {
  return String(message).split('\n')[0];
}

let passed = 0;
let failed = 0;
const skipped = 0;
for (const [id, check] of CHECKS) {
  try {
    const note = await check();
    passed += 1;
    console.log(`${id} ok${note === undefined ? '' : ` (${note})`}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${oneLine(error?.message ?? error)}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
