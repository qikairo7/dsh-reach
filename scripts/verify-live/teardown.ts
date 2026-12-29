import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { validateTeardownLayout, type TeardownLayout } from './layout.ts';
import type { VerifyOptions } from './options.ts';
import {
  claimOf,
  delay,
  errorMessage,
  evidenceLine,
  finish,
  portOpen,
  processStartedAt,
  pruneArtifactRoot,
  readSession,
  redact,
  removeQuietly,
  resolveClaimSessionPath,
  stopProcess,
} from './shared.ts';

export async function teardownMode(options: VerifyOptions): Promise<void> {
  const sessionPathArg = options.sessionPath;
  if (sessionPathArg === undefined) {
    finish('NOT VERIFIED', ['原因：缺少会话文件路径，未发送信号、未删除目录']);
    return;
  }
  const requestedSessionPath = resolve(sessionPathArg);
  let claim: string;
  let sessionPath: string;
  try {
    ({ claim, sessionPath } = await resolveClaimSessionPath(requestedSessionPath));
    if (options.claim !== undefined && claimOf(options.claim, '') !== claim) throw new Error('--claim 与会话目录不一致');
  } catch (error) {
    finish('NOT VERIFIED', [`原因：会话路径或主张校验失败，未发送信号、未删除目录：${errorMessage(error)}`]);
    return;
  }
  let rawSession: unknown;
  try {
    rawSession = await readSession(sessionPath);
  } catch (error) {
    finish('INCONCLUSIVE', [`原因：会话文件读不到或不是 JSON：${sessionPath}（${errorMessage(error)}）`]);
    return;
  }
  let layout: TeardownLayout;
  let startedAt: string | undefined;
  try {
    layout = await validateTeardownLayout(rawSession, claim);
    if (layout.session.hasPidStartedAt) {
      if (
        typeof layout.session.pidStartedAt !== 'string' ||
        layout.session.pidStartedAt === '' ||
        layout.session.pidStartedAt.length > 128
      ) {
        throw new Error('pidStartedAt 格式无效');
      }
      startedAt = layout.session.pidStartedAt;
    }
  } catch (error) {
    finish('NOT VERIFIED', [`原因：会话归属或格式校验失败，未发送信号、未删除目录：${errorMessage(error)}`]);
    return;
  }
  const { paths, session } = layout;
  const lines: string[] = [];
  const pid = session.pid;
  const port = session.port;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
    finish('NOT VERIFIED', ['原因：会话没有有效进程号，未发送信号、未删除目录']);
    return;
  }
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port > 65_535) {
    finish('NOT VERIFIED', ['原因：会话没有可核实的端口，未发送信号、未删除目录']);
    return;
  }
  if (await portOpen(port)) {
    if (startedAt === undefined) {
      finish('NOT VERIFIED', [`原因：旧会话缺少进程启动时间且端口 ${port} 仍在监听，未发送信号、未删除目录`]);
      return;
    }
    const stop = await stopProcess(pid, startedAt);
    await delay(300);
    const listeningAfter = await portOpen(port);
    if (!stop.stopped || listeningAfter) {
      const why = listeningAfter ? `端口 ${port} 仍在监听` : stop.note;
      finish('NOT VERIFIED', [`原因：${why}，实例与端口未同时确认，保留现场`]);
      return;
    }
    lines.push(evidenceLine('实例进程', '无', stop.note, '无', '已退出'));
    lines.push(evidenceLine('端口', '无', `已释放 ${port}`, '无', '不再监听'));
  } else {
    let current;
    try {
      current = await processStartedAt(pid);
    } catch (error) {
      finish('NOT VERIFIED', [`原因：${errorMessage(error)}，保留现场且不删除目录`]);
      return;
    }
    if (current !== undefined) {
      finish('NOT VERIFIED', [`原因：端口 ${port} 已释放但记录 PID ${pid} 仍存活，保留现场且不发送信号`]);
      return;
    }
    lines.push(evidenceLine('实例进程', '无', '记录进程号已不存在', '无', '已退出'));
    lines.push(evidenceLine('端口', '无', `已释放 ${port}`, '无', '不再监听'));
  }
  const verdictText = await readFile(join(paths.artifact, 'verdict.md'), 'utf8').catch(() => '');
  const runGone = await removeQuietly(paths.run).then(
    () => true,
    () => false,
  );
  lines.push(evidenceLine('临时目录', '无', runGone ? '已删除' : '没有删掉', '无', '已删除'));
  if (!runGone) {
    console.log(`会话文件：${sessionPath}`);
    finish('NOT VERIFIED', [...lines, '原因：临时目录未删除，保留产物现场']);
    return;
  }
  const artifactGone = await removeQuietly(paths.artifact).then(
    () => true,
    () => false,
  );
  await pruneArtifactRoot();
  lines.push(evidenceLine('产物目录', '无', artifactGone ? '已删除' : '没有删掉', '无', '已删除'));
  if (verdictText !== '') lines.push(`结论文件摘要（目录删除前带出）：\n${redact(verdictText).trim()}`);
  console.log(`会话文件：${sessionPath}`);
  if (!artifactGone) {
    finish('NOT VERIFIED', [...lines, '原因：清理后仍有残留，见上面的行']);
    return;
  }
  finish('VERIFIED', lines);
}
