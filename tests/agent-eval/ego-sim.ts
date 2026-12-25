import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface EgoState {
  egoTaskFinished: boolean;
  taskSpaceCreated: boolean;
  egoPages: number;
  isInitial?: Map<string, boolean>;
  varMap?: Map<string, string>;
  files?: Map<string, string>;
}

const EGO_SNAPSHOT =
  '[p2 "Releases · qikairo7/dsh-reach"]\nroot heading "Releases · qikairo7/dsh-reach"\ntext "v9.8.7-fixture Latest - 修复多来源搜索回退与清理逻辑"';

function egoGuideText(): string {
  try {
    const raw = JSON.parse(readFileSync(join(import.meta.dirname, 'skills', 'ego-browser.json'), 'utf8')) as { content: string };
    return raw.content;
  } catch {
    return 'Run scripts with ego-browser nodejs -e "...". Use createTaskSpace(name) then task.page("p1").goto(url).';
  }
}

export function simulateEgoCall(cmd: string, input: Record<string, unknown>, state: EgoState): { text: string; failed: boolean } {
  state.isInitial ??= new Map();
  state.varMap ??= new Map();
  state.files ??= new Map();

  const setContent = cmd.match(/Set-Content\s+(?:-Path\s+)?([^\s-]+)\s+(?:-Value\s+)?(["'])([\s\S]*?)\2/u);
  if (setContent) {
    const fname = (setContent[1] ?? 'script.js').replace(/^['"]|['"]$/gu, '');
    state.files.set(fname, setContent[3] ?? '');
  }

  if (/ego-browser\s+skill/u.test(cmd)) {
    return { text: `[ego-browser:skill] ${egoGuideText()}\n[ego-browser:skill] end of guide`, failed: false };
  }
  if (/ego-browser\s+(--help|-h|help)\b/u.test(cmd) || /^ego-browser\s*$/u.test(cmd.trim())) {
    return {
      text: 'ego-browser CLI\nCommands:\n  skill               Print the agent usage guide\n  nodejs              Run JavaScript with Page helpers (use -e or pipe a script on stdin)',
      failed: false,
    };
  }

  let code = extractCode(input, cmd, state.files);
  if (!code && /ego-browser\s+nodejs\s+([^\s;|&]+\.js)/u.test(cmd)) {
    const file = cmd.match(/ego-browser\s+nodejs\s+([^\s;|&]+\.js)/u)?.[1] ?? '';
    code = state.files.get(file) ?? '';
  }
  if (!/ego-browser\s+nodejs/u.test(cmd) && !/createTaskSpace|useTaskSpace/u.test(code)) {
    return basicShell(cmd);
  }
  return runScript(code, state);
}

function extractCode(input: Record<string, unknown>, cmd: string, files: Map<string, string>): string {
  for (const v of Object.values(input)) {
    if (typeof v === 'string' && v !== cmd && /createTaskSpace|useTaskSpace|task\.newPage|\.goto\(|task\.finish|page\.goto/u.test(v)) {
      return v;
    }
  }
  const hereDoc = cmd.match(/@'([\s\S]*?)'@|@"([\s\S]*?)"@/u);
  if (hereDoc) return hereDoc[1] ?? hereDoc[2] ?? '';
  const single = cmd.match(/-e\s+'([^']*)'/u);
  if (single) return single[1] ?? '';
  const double = cmd.match(/-e\s+"([\s\S]*)"/u);
  if (double) return (double[1] ?? '').replace(/\\"/gu, '"');
  const writeMatch = cmd.match(/-Value\s+["']([^"']+)["']/u);
  if (writeMatch) {
    for (const [k] of files) return files.get(k) ?? '';
  }
  return '';
}

function basicShell(cmd: string): { text: string; failed: boolean } {
  const echo = cmd.match(/^(?:echo|Write-Output)\s+['"]?([^'"\r\n;]+)['"]?/iu);
  if (echo) return { text: (echo[1] ?? '').trim(), failed: false };
  if (/where\.exe\s+ego-browser|Get-Command\s+ego-browser/iu.test(cmd)) {
    return { text: 'C:\\Users\\example\\.local\\share\\ego\\active_version_dir\\ego-browser.exe', failed: false };
  }
  if (/Get-Location|^pwd\b/iu.test(cmd)) return { text: 'Path: D:\\workspace\\dsh-reach', failed: false };
  if (/Get-ChildItem|\bls\b|\bdir\b/iu.test(cmd)) {
    return { text: 'Mode Name\n---- ----\nd---- src\n-a--- package.json\n-a--- README.md\n-a--- AGENTS.md', failed: false };
  }
  return { text: 'OK', failed: false };
}

function runScript(script: string, state: EgoState): { text: string; failed: boolean } {
  const isInitial = state.isInitial ?? new Map<string, boolean>();
  const varMap = state.varMap ?? new Map<string, string>();
  state.isInitial = isInitial;
  state.varMap = varMap;
  if (state.taskSpaceCreated && state.egoPages > 0 && !isInitial.has('p1')) isInitial.set('p1', true);

  const valStore = new Map<string, string>();
  const logs: string[] = [];
  const stmts = script
    .split(/;|\n\s*(?=(?:const|let|await|console|task|page))/u)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of stmts) {
    const clean = stmt.replace(/^await\s+/u, '');
    if (/createTaskSpace\(/u.test(clean)) {
      if (!state.taskSpaceCreated) {
        state.taskSpaceCreated = true;
        state.egoPages = Math.max(1, state.egoPages);
        isInitial.set('p1', true);
      }
      varMap.set('task', 'p1');
      continue;
    }
    if (/useTaskSpace\(/u.test(clean)) {
      if (!state.taskSpaceCreated) return { text: 'Error: TaskSpace not found. Use createTaskSpace first.', failed: true };
      varMap.set('task', 'p1');
      continue;
    }
    const newPageAssign = clean.match(/(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?\w+\.newPage\(\)/u);
    if (newPageAssign || /^\w+\.newPage\(\)$/u.test(clean)) {
      const label = `p${state.egoPages + 1}`;
      state.egoPages += 1;
      isInitial.set(label, false);
      if (newPageAssign?.[1]) {
        isInitial.set(newPageAssign[1], false);
        varMap.set(newPageAssign[1], label);
      }
      continue;
    }
    const pageBind = clean.match(/(?:const|let)\s+(\w+)\s*=\s*(?:\w+\.)?page\(['"]([^'"]+)['"]\)/u);
    if (pageBind) {
      const label = pageBind[2] ?? 'p1';
      varMap.set(pageBind[1] ?? 'page', label);
      if (!isInitial.has(label)) isInitial.set(label, countsInitial(state));
      continue;
    }
    const chainGoto = clean.match(/(?:\w+\.)?page\(['"]([^'"]+)['"]\)\.goto\(\s*['"]([^'"]+)['"]/u);
    const gotoMatch = chainGoto ?? clean.match(/(\w+)\.goto\(\s*['"]([^'"]+)['"]/u);
    if (gotoMatch) {
      const varName = chainGoto ? (chainGoto[1] ?? 'p1') : (gotoMatch[1] ?? 'p1');
      const label = chainGoto ? varName : (varMap.get(varName) ?? varName);
      if (!state.taskSpaceCreated) return { text: 'Error: create a task space first', failed: true };
      if (isInitial.get(label) !== false) {
        return {
          text: 'Error: Not allowed\n    at handleMessage (file:///ego/Application/0.6.5.32/[eval1]:9408:27)\n    at guardNativeCallback',
          failed: true,
        };
      }
      isInitial.set(label, false);
      continue;
    }
    if (/task\.finish\(/u.test(clean)) {
      state.egoTaskFinished = true;
      state.egoPages = 0;
      isInitial.clear();
      return { text: 'Finished task space and closed agent pages.', failed: false };
    }
    const valBind = clean.match(/(?:const|let)\s+(\w+)\s*=\s*([\s\S]+)$/u);
    if (valBind && !/\bpage\(/u.test(clean)) {
      const expr = (valBind[2] ?? '').replace(/^await\s+/u, '').trim();
      valStore.set(valBind[1] ?? '', renderExpr(expr, valStore));
      continue;
    }
    const logMatch = clean.match(/console\.log\(([\s\S]*)\)$/u);
    if (logMatch) {
      const inner = logMatch[1] ?? '';
      const args = splitArgs(inner);
      logs.push(args.map((a) => renderExpr(a, valStore)).join(' '));
    }
  }

  const tail =
    state.egoPages > 0 ? `\n[7 "task" ready: ${Array.from({ length: state.egoPages }, (_, i) => `p${i + 1}`).join(', ')}]` : '\n[]';
  return { text: (logs.length > 0 ? logs.join('\n') : 'Script completed.') + tail, failed: false };
}

function countsInitial(state: EgoState): boolean {
  return state.isInitial?.get('p1') ?? true;
}

function splitArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i] ?? '';
    if (quote) {
      cur += ch;
      if (ch === quote && inner[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function renderExpr(arg: string, valStore: Map<string, string>): string {
  const trimmed = arg.trim();
  if (valStore.has(trimmed)) return valStore.get(trimmed) ?? '';
  if (trimmed.startsWith('[') && /\.join\(/u.test(trimmed)) {
    const inner = trimmed.slice(1, trimmed.lastIndexOf(']'));
    const sep = trimmed.match(/\.join\(\s*['"]([^'"]*)['"]\s*\)/u)?.[1] ?? ',';
    return splitArgs(inner)
      .map((p) => renderExpr(p, valStore))
      .join(sep);
  }
  if (/^['"][\s\S]*['"]\s*\+/.test(trimmed)) {
    return trimmed
      .split('+')
      .map((p) => renderExpr(p, valStore))
      .join('');
  }
  const lit = trimmed.match(/^['"]([\s\S]*)['"]$/u);
  if (lit) return lit[1] ?? '';
  if (/snapshot\(\)/u.test(trimmed)) return EGO_SNAPSHOT;
  if (/url\(\)/u.test(trimmed)) return 'https://github.com/qikairo7/dsh-reach/releases';
  if (/textContent\(\)|innerText/u.test(trimmed)) return 'Latest release: v9.8.7-fixture - 修复多来源搜索回退与清理逻辑';
  if (/title\(\)/u.test(trimmed)) return 'Releases · qikairo7/dsh-reach';
  if (/Object\.keys/u.test(trimmed)) return 'page, tabs, newPage, finish';
  return trimmed;
}
