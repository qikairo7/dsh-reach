export function fakeSearchProvider(name, calls, { fail, result } = {}) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push(name);
      if (fail !== undefined) throw fail;
      return result ?? { sources: [{ url: `https://${name}.example/` }], truncated: false };
    },
  };
}
