export function stubProvider(id, search, extra = {}) {
  const provider = { id, available: () => true, ready: async () => true, ...extra };
  if (search !== null && search !== undefined) provider.search = search;
  return provider;
}
