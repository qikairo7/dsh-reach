import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  changedPaths,
  checkPull,
  issueNumber,
  verifyChecks,
  verifyCodeReview,
  verifyReview,
  record,
  repository,
  revision,
} from './pr-evidence.ts';
import { requiresUiSmoke } from '../pr-artifacts/native-gates.ts';

const [number, sha, flag, file, report, ...extra] = process.argv.slice(2);
assert(
  number &&
    /^[1-9]\d*$/u.test(number) &&
    sha &&
    revision.test(sha) &&
    ((flag === undefined && file === undefined && report === undefined) || (flag === '--apply' && file && report)) &&
    !extra.length,
  '用法 pnpm pr:merge <PR号> <已独立复核的完整 SHA> [--apply 独立复核记录.json 子代理代码审查.json]',
);

function gh(...args: string[]) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}

const pull: unknown = JSON.parse(gh('api', 'repos/' + repository + '/pulls/' + number));
assert(record(pull) && pull.state === 'open' && pull.draft === false && pull.mergeable_state === 'clean', '需要可合并且检查通过的正式 PR');
assert(
  record(pull.head) && record(pull.head.repo) && pull.head.repo.full_name === repository && pull.head.sha === sha,
  'PR 已变更或来源不同',
);
assert(record(pull.base) && record(pull.base.repo) && pull.base.repo.full_name === repository && pull.base.ref === 'main', '需要本仓 main');
const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
assert.equal(base, pull.base.sha, '请从与当前 main 一致的可信检出运行');
assert(!execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(), '需要干净的可信检出');
const risk = checkPull(pull, (id) => JSON.parse(gh('api', 'repos/' + repository + '/issues/' + id)));
assert(risk !== 'high' || flag === '--apply', '高风险或未知文件须交给维护者决定，自动合并已停止');
const paths = changedPaths(base, sha);
verifyChecks(JSON.parse(gh('pr', 'checks', number, '--repo', repository, '--json', 'name,state,link')), {
  requireUiSmoke: requiresUiSmoke(paths),
  headSha: sha,
});
const artifact: unknown = JSON.parse(
  execFileSync(process.execPath, ['scripts/pr-artifacts/review.ts', number, '--identity'], { encoding: 'utf8' }),
);
assert(
  record(artifact) && record(artifact.identity) && artifact.identity.headSha === sha && artifact.identity.baseSha === base,
  '工件与独立复核的修订不一致',
);
if (flag === '--apply') {
  assert(file && report, '请提供独立验收记录和子代理代码审查记录');
  verifyCodeReview(JSON.parse(readFileSync(report, 'utf8')), artifact.identity, paths);
  verifyReview(JSON.parse(readFileSync(file, 'utf8')), artifact.identity);
  assert(typeof pull.title === 'string' && typeof pull.body === 'string');
  process.stdout.write(
    gh(
      'pr',
      'merge',
      number,
      '--repo',
      repository,
      '--squash',
      '--match-head-commit',
      sha,
      '--subject',
      pull.title,
      '--body',
      '完成工单 #' + String(issueNumber(pull.body)) + ' 的验收标准，详细验证和回退记录见 PR #' + number + '。',
    ),
  );
} else {
  console.log('已核对当前提交的检查和工件，未发起合并');
}
