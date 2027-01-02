import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAllDocuments } from 'yaml';

const uses: Record<string, string> = {
  '@deepseek-ai/schemastery': '在插件入口定义设置结构和校验规则。',
  entities: '解码正文和链接中的 HTML 实体，重建表格时转义单元格文本。',
  parse5: '在本机解析 GitHub 源文件和 X 页面，不执行脚本或加载子资源。',
  '@deepseek-ai/cordis': '提供插件上下文和服务注入接口。',
  '@deepseek-ai/dsh-credentials': '创建凭据引用，供插件向宿主查询密钥。',
  '@deepseek-ai/dsh-tool-web': '宿主提供 `web_search` 和 `web_fetch` 的工具包；插件核对 profile 是否加载它，测试用其注册函数挂载工具。',
  '@deepseek-ai/dsh-tools': '为轮次跟踪和调用注记补充 `tools/execute` 事件与工具调用上下文类型。',
  '@deepseek-ai/dsh-web': '定义搜索和抓取接口、结果结构与错误类型。',
  '@ai-sdk/openai-compatible': '为评测脚本和 E2E 智能体配置创建兼容 OpenAI 接口的模型客户端。',
  '@ai-sdk/typesafe-ai': '当前仓库没有直接消费者，保留为开发依赖。',
  '@dshq/cli': '检查插件包的质量评分，验证未知服务能否被识别并拒绝。',
  '@e2e-dev/core': '满足 Web 测试适配器对测试核心的 peer 依赖。',
  '@e2e-dev/html-reporter': '输出可在浏览器中查看的测试报告。',
  '@e2e-dev/web': '在隔离的宿主网页中执行交互测试。',
  '@jridgewell/trace-mapping': '当前仓库没有直接消费者，保留为开发依赖。',
  '@types/node': '为 Node.js 内置接口提供类型声明。',
  '@types/react': '为设置页的 React 组件调用提供类型声明，运行时不加载。',
  '@types/semver': '为版本比较和范围判断提供类型声明。',
  '@ui-sdk/core': '提供开关、复选框、单选组、标签页和渲染器行为原语，随设置页打包。',
  ai: '在模型评测脚本和智能体测试运行时中调用模型；插件运行时不依赖它选源。',
  'conventional-commits-parser': '解析提交记录，为发布计划提取变更类型。',
  e2e: '运行行为测试并汇总结果。',
  'fast-check': '生成并收缩 Key 冷却边界的公开接口随机属性测试。',
  marked: '解析 Markdown，供文档预览、链接检查和发布计划核对 CHANGELOG 标题。',
  'marked-gfm-heading-id': '生成与 GitHub 风格一致的标题锚点，供文档预览和页内链接检查使用。',
  knip: '检查运行入口未引用的文件、导出与依赖。',
  oxlint: '检查代码规范与潜在错误。',
  'oxlint-tsgolint': '为 Oxlint 类型感知规则提供 TypeScript 类型检查后端。',
  prettier: '统一代码和文档格式，并格式化生成内容。',
  react: '开发时提供宿主 React 的类型与模块解析；发布包把 `react` 外部化，由宿主模块表提供。',
  rolldown: '解析源码语法树，检查仓库工程约束。',
  semver: '比较版本、判断兼容范围并计算发布版本。',
  tla: '为状态与安全约束运行形式化模型检查。',
  tsdown: '分别构建 Node.js 插件和浏览器设置页。',
  typescript: '检查插件、脚本和测试的类型。',
  yaml: '读取工作流、锁文件和测试宿主配置。',
};

const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const manifest = JSON.parse(read('package.json'));
const documents = parseAllDocuments(read('pnpm-lock.yaml'));
for (const doc of documents) {
  if (doc.errors.length) throw doc.errors[0];
}
const root = ['importers', '.'];
const projects = documents.filter((doc) => doc.hasIn([...root, 'dependencies']));
if (projects.length !== 1) throw new Error('无法唯一定位 pnpm-lock.yaml 中的项目依赖');
const lock = projects[0];
const notices = read('.github/THIRD_PARTY_NOTICES.md').split(/^## /mu);
const remaining = new Set(Object.keys(uses));
const lines = [
  '# 项目依赖说明',
  '本页由 [依赖文档脚本](../scripts/dependency-reference.ts) 生成。修改依赖后按[本地开发命令](../CONTRIBUTING.md#本地开发命令)更新，请勿直接编辑本页。',
  '新增或更新依赖、核对依赖用途与许可证时阅读本文。安装范围来自 [package.json](../package.json)，锁定版本来自 [pnpm-lock.yaml](../pnpm-lock.yaml)。许可证标识取自对应版本的包清单。移植源码和随包分发的许可见[第三方声明](../.github/THIRD_PARTY_NOTICES.md)。',
];

function group(title: string, intro: string, kind: 'dependencies' | 'peerDependencies' | 'devDependencies') {
  lines.push('## ' + title, intro);
  const declarations: Record<string, string> = manifest[kind];
  const names = Object.keys(declarations)
    .filter((name) => kind !== 'devDependencies' || !Object.hasOwn(manifest.peerDependencies, name))
    .sort();
  const section = { dependencies: 'Runtime npm dependencies', peerDependencies: 'Peer dependencies', devDependencies: '' }[kind];
  const rows = section
    ? notices
        .find((part) => part.startsWith(section + '\n'))
        ?.split('\n')
        .filter((line) => line.startsWith('- '))
    : [];
  if (!rows || (section && rows.length !== names.length)) throw new Error('请核对第三方声明中的 ' + section);
  const entries = names.map((name) => {
    if (!remaining.delete(name)) throw new Error('缺少用途说明或重复列出依赖 ' + name);
    const field = kind === 'peerDependencies' ? 'devDependencies' : kind;
    const path = [...root, field, name];
    const resolved = lock.getIn([...path, 'version']);
    if (typeof resolved !== 'string' || lock.getIn([...path, 'specifier']) !== manifest[field]?.[name])
      throw new Error('请同步锁文件中的 ' + name);
    const version = resolved.split('(')[0];
    const pkg = JSON.parse(read(join(import.meta.dirname, '..', 'node_modules', name, 'package.json')));
    if (pkg.name !== name || pkg.version !== version || typeof pkg.license !== 'string') throw new Error('请核对安装版本和许可证 ' + name);
    const link = '[`' + name + '`](https://www.npmjs.com/package/' + name + ')';
    if (section && !rows.some((row) => row.startsWith('- ' + link + ' (' + pkg.license + ') ')))
      throw new Error('请核对第三方声明中的包名、链接和许可证 ' + name);
    const range =
      declarations[name] === version
        ? ''
        : (kind === 'peerDependencies' ? '宿主范围为 ' : '声明范围为 ') + '`' + declarations[name] + '`。';
    return '- ' + link + ' `' + version + '`（' + pkg.license + '）。' + uses[name] + range;
  });
  lines.push(entries.join('\n'));
}

group(
  '运行依赖',
  '[插件入口](../src/index.ts)和[正文清洗](../src/clean.ts)会加载这些包。升级后检查设置校验、特殊字符、链接和表格。',
  'dependencies',
);
group(
  '宿主接口',
  'DSH 提供以下接口。版本号是开发环境锁定的版本，宿主范围是插件声明的兼容条件。升级后在真实宿主中复查工具注册、凭据读取和请求隔离。',
  'peerDependencies',
);
lines.push(
  '[设置页](../src/client/index.ts)通过 DSH Web 的模块加载器使用宿主提供的 `react`。控件基于内联打包的 `@ui-sdk/core` 行为原语和 `--dsw-alias-*` 主题令牌实现。升级宿主后应检查设置页能否打开、交互和保存，以及工具调用注记能否显示。',
);
group(
  '开发工具',
  '这些包用于构建、测试、文档和发布。开发环境也安装上面的宿主包，本节不重复列出。间接依赖由锁文件记录，版本覆盖规则见 [pnpm 工作区配置](../pnpm-workspace.yaml)。',
  'devDependencies',
);
if (remaining.size) throw new Error('请清理已移除的依赖说明 ' + [...remaining].join(', '));

const target = 'docs/dependencies.md';
const output = lines.join('\n\n') + '\n';
const mode = process.argv[2];
if (mode === '--write') writeFileSync(target, output);
else if (mode !== '--check') throw new Error('用法：node scripts/dependency-reference.ts --check 或 --write');
else if (!existsSync(target) || read(target) !== output) {
  console.error(target + ' 缺失或与依赖不一致，请运行 pnpm docs:generate');
  process.exitCode = 1;
}
