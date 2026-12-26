import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const roots = process.argv.slice(2);
if (roots.length === 0) roots.push('.e2e/run');
const extensions = new Set(['.html', '.json', '.jsonl', '.log', '.md', '.txt', '.xml']);
const token = /([?&]token=)[^&\s"'<>]+/gu;
const windowsPath = /[A-Za-z]:\\[^\s"<>]+/gu;
const posixPath = /(?:\/tmp\/|\/home\/|\/Users\/|\/var\/folders\/)[^\s"<>]+/gu;

async function files(directory: string): Promise<string[]> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(directory);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  if (info.isFile()) return extensions.has(extname(directory)) ? [directory] : [];
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return files(path);
      if (!entry.isFile() || !extensions.has(extname(entry.name))) return [];
      return [path];
    }),
  );
  return nested.flat();
}

function redact(text: string) {
  return text.replace(token, '$1<redacted>').replace(windowsPath, '<local-path>').replace(posixPath, '<local-path>');
}

function redactJson(text: string) {
  if (!text.trim()) return text;
  const clean = text.replace(/"(?:[^"\\]|\\.)*"/gu, (literal) => JSON.stringify(redact(JSON.parse(literal))));
  JSON.parse(clean);
  return clean;
}

for (const path of (await Promise.all(roots.map(files))).flat()) {
  const before = await readFile(path, 'utf8');
  const ext = extname(path);
  const after = ext === '.json' ? redactJson(before) : ext === '.jsonl' ? before.split('\n').map(redactJson).join('\n') : redact(before);
  if (after !== before) await writeFile(path, after, 'utf8');
}
