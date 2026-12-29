import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { VerifyOptions } from './options.ts';
import { EVIDENCE_BYTES, artifactDirOf, claimOf, errorMessage, finish, redact } from './shared.ts';

export async function verdictMode(options: VerifyOptions): Promise<void> {
  const claim = claimOf(options.claim, 'live');
  const artifact = artifactDirOf(claim);
  const evidencePath = options.evidencePath;
  const verdict = options.verdict;
  if (evidencePath === undefined || verdict === undefined) {
    finish('INCONCLUSIVE', ['原因：--verdict 缺少证据文件或判决']);
    return;
  }
  let raw: string;
  try {
    raw = await readFile(evidencePath, 'utf8');
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：证据文件读不到：${evidencePath}（${errorMessage(error)}）`]);
    return;
  }
  let evidence = '';
  let evidenceBytes = 0;
  for (const char of redact(raw)) {
    const charBytes = Buffer.byteLength(char, 'utf8');
    if (evidenceBytes + charBytes > EVIDENCE_BYTES) break;
    evidence += char;
    evidenceBytes += charBytes;
  }
  await mkdir(artifact, { recursive: true });
  const verdictFile = join(artifact, 'verdict.md');
  const body = [
    `# 验证结论：${claim}`,
    '',
    `判决：${verdict}`,
    `时间：${new Date().toISOString()}`,
    `证据来源：${basename(evidencePath)}`,
    '',
    '## 证据',
    '',
    evidence.trimEnd(),
    '',
  ].join('\n');
  await writeFile(verdictFile, body, 'utf8');
  console.log(`产物目录：${artifact}`);
  console.log(`结论文件：${verdictFile}`);
  console.log(`证据行数：${evidence.split(/\r?\n/u).filter((line) => line.trim() !== '').length}`);
  finish(verdict);
}
