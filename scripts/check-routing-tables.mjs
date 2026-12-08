#!/usr/bin/env node

import { Skipped } from './gates-lib.mjs';
import {
  a23ExtraEntrypointsDeclared,
  a13FallbackWhitelistTruthTable,
  a22CatalogDeclaresFiveFields,
  c30EmptyWhitelistAbortsEverything,
  c33DisallowedClassSkipsBreakerAndChain,
  c97TierAndOperatorsDeclared,
  c98FallbackListsAreLiteral,
  d5FallbackIdsResolve,
  d12CapabilitySwitchUsesNotFalse,
} from './routing-tables/catalog.mjs';
import { c130GithubDiscussionEndpoints, d26bBilibiliFetchTargetShapes, d26GithubFetchTargetShapes } from './routing-tables/targets.mjs';
import { c23WeakSearchBudget, c24WeakFetchShapes, c25WeakNeverEscalatesToPaid, c28TrailShapeSnapshot } from './routing-tables/weak.mjs';
import {
  c34InternalDeadlineDegrades,
  c37CallerCancellationAtEveryStage,
  c35FastHeadBudget,
  c35bFloorProviderKeepsCallerSignal,
  c36DeadlineConstantsAndDateBounds,
  d15RemainingMsFloor,
} from './routing-tables/deadlines.mjs';
import {
  c186SearchHandsInternalDeadlineToRunner,
  c187FastFallbackCapStandsAlone,
  c188RealtimeDistinguishesInternalDeadlineFromCancel,
  c189FetchOrderKeepsSiteRouting,
  c191FallbackCapCountsOnlyRealAttempts,
  c192DefaultConfigWalksSixBackends,
  d34EnrichmentFetcherUsesDefaultOrder,
  d33HasErrorCodeLivesInErrors,
} from './routing-tables/runtime.mjs';
import {
  c41AihotTailStrip,
  c42ZhihuHostRouting,
  c43KeenableExaOperators,
  c44OperatorStrippingAtEveryConstructionPoint,
  c46DeclaredOperatorReachesRequest,
  c45SingleDateBoundaryImplementation,
} from './routing-tables/operators.mjs';
import { c47XStaysOutsideRouting, c51FirecrawlDateShapes, c52ResearchDepthDerivation } from './routing-tables/tools.mjs';
import {
  c48OfficialDocsFourConditions,
  c49NewsFreshnessFiveGates,
  c50SupplementFailuresDegrade,
  c55SiteRecheckAndSupplementTrail,
  d18AuthorityScoreTable,
  d19TruncatedFromCandidateCount,
  d23EnrichmentThresholds,
  d24NewsNumbers,
  d28NewsYearTableRebuilds,
} from './routing-tables/quality.mjs';
import {
  c82RoleTablesStayFree,
  c83ChineseRowsKeepZhihu,
  c84DefaultOrdersEndWithPaidTail,
  c85BingSitsAfterExa,
  c86OrdersDeriveFromRoleTable,
  c87SixCellOrderTable,
  c88CatalogOrderIsRegistrationOrder,
  c90RoutingIsPure,
  c91TechnicalVocabulary,
} from './routing-tables/roles.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CHECKS = [
  ['A23', a23ExtraEntrypointsDeclared],
  ['A13', a13FallbackWhitelistTruthTable],
  ['A22', a22CatalogDeclaresFiveFields],
  ['C130', c130GithubDiscussionEndpoints],
  ['C23', c23WeakSearchBudget],
  ['C24', c24WeakFetchShapes],
  ['C25', c25WeakNeverEscalatesToPaid],
  ['C28', c28TrailShapeSnapshot],
  ['C30', c30EmptyWhitelistAbortsEverything],
  ['C33', c33DisallowedClassSkipsBreakerAndChain],
  ['C34', c34InternalDeadlineDegrades],
  ['C35', c35FastHeadBudget],
  ['C35B', c35bFloorProviderKeepsCallerSignal],
  ['C36', c36DeadlineConstantsAndDateBounds],
  ['C37', c37CallerCancellationAtEveryStage],
  ['C186', c186SearchHandsInternalDeadlineToRunner],
  ['C187', c187FastFallbackCapStandsAlone],
  ['C188', c188RealtimeDistinguishesInternalDeadlineFromCancel],
  ['C189', c189FetchOrderKeepsSiteRouting],
  ['C191', c191FallbackCapCountsOnlyRealAttempts],
  ['C192', c192DefaultConfigWalksSixBackends],
  ['C41', c41AihotTailStrip],
  ['C42', c42ZhihuHostRouting],
  ['C43', c43KeenableExaOperators],
  ['C44', c44OperatorStrippingAtEveryConstructionPoint],
  ['C45', c45SingleDateBoundaryImplementation],
  ['C46', c46DeclaredOperatorReachesRequest],
  ['C47', c47XStaysOutsideRouting],
  ['C48', c48OfficialDocsFourConditions],
  ['C49', c49NewsFreshnessFiveGates],
  ['C50', c50SupplementFailuresDegrade],
  ['C51', c51FirecrawlDateShapes],
  ['C52', c52ResearchDepthDerivation],
  ['C55', c55SiteRecheckAndSupplementTrail],
  ['C82', c82RoleTablesStayFree],
  ['C83', c83ChineseRowsKeepZhihu],
  ['C84', c84DefaultOrdersEndWithPaidTail],
  ['C85', c85BingSitsAfterExa],
  ['C86', c86OrdersDeriveFromRoleTable],
  ['C87', c87SixCellOrderTable],
  ['C88', c88CatalogOrderIsRegistrationOrder],
  ['C90', c90RoutingIsPure],
  ['C91', c91TechnicalVocabulary],
  ['C97', c97TierAndOperatorsDeclared],
  ['C98', c98FallbackListsAreLiteral],
  ['D5', d5FallbackIdsResolve],
  ['D12', d12CapabilitySwitchUsesNotFalse],
  ['D15', d15RemainingMsFloor],
  ['D18', d18AuthorityScoreTable],
  ['D19', d19TruncatedFromCandidateCount],
  ['D23', d23EnrichmentThresholds],
  ['D24', d24NewsNumbers],
  ['D26', d26GithubFetchTargetShapes],
  ['D26B', d26bBilibiliFetchTargetShapes],
  ['D28', d28NewsYearTableRebuilds],
  ['D34', d34EnrichmentFetcherUsesDefaultOrder],
  ['D33', d33HasErrorCodeLivesInErrors],
];

let passed = 0;
let failed = 0;
let skipped = 0;
for (const [id, run] of CHECKS) {
  try {
    await run();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    if (error instanceof Skipped) {
      skipped += 1;
      console.log(`${id} SKIP: ${error.message}`);
      continue;
    }
    failed += 1;
    console.log(`${id} FAIL: ${error.message}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
