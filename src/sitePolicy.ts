const sites = [
  { id: 'x', host: /^(?:www\.)?(?:x|twitter)\.com$/iu },
  { id: 'github', host: /^(?:www\.)?github\.com$/iu },
] as const;

export function specializedSite(host: string | undefined) {
  return host ? sites.find((site) => site.host.test(host))?.id : undefined;
}

export function githubFile(target: URL) {
  return specializedSite(target.hostname) === 'github' && /^\/[^/]+\/[^/]+\/blob\/[^/]+\/.+/u.test(target.pathname);
}
