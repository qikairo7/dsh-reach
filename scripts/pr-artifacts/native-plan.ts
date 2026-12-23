import { pageNames, type ArtifactName, type Overlap, type Snapshot } from './native-model.ts';

export function needsVisualDiff(paths: readonly string[]) {
  return paths.some((path) => /^(?:src\/client\/|locale\/|assets\/(?:settings-overview|icon|wordmark[^/]*)\.png)/u.test(path));
}

export function artifactPlan(s: Pick<Snapshot, 'files' | 'total'>, peers: readonly Overlap[]) {
  if (s.total !== s.files.length || new Set(s.files.map((file) => file.filename)).size !== s.total) {
    throw new Error('变更文件清单不完整或重复');
  }
  const paths = s.files.flatMap((file) => (file.previous_filename ? [file.filename, file.previous_filename] : [file.filename]));
  const code = paths.filter(
    (path) => !/\.(?:md|mdx|txt|rst|png|jpg|svg|gif|webp|pdf)$/iu.test(path) && !/^(?:LICENSE|NOTICE|AUTHORS)$/u.test(path),
  );
  return {
    visual: needsVisualDiff(paths),
    behavior: code.some((path) =>
      /^(?:src\/|locale\/|scripts\/|config\/|\.github\/workflows\/|\.githooks\/|package\.json$|pnpm-lock\.yaml$)/u.test(path),
    ),
    tour: code.some((path) => !/^(?:docs|references|locale|assets)\//u.test(path)),
    collision: peers.length > 0,
  };
}

export function plannedNames(plan: ReturnType<typeof artifactPlan>): ArtifactName[] {
  const names: ArtifactName[] = ['Review Summary'];
  if (plan.visual) names.push(pageNames.visual);
  if (plan.behavior) names.push(pageNames.behavior);
  if (plan.tour) names.push(pageNames.tour);
  if (plan.collision) names.push(pageNames.collision);
  return names;
}
