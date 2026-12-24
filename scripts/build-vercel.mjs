// 生成 Vercel Build Output API v3 产物（.vercel/output）。
//
// Vercel 默认的 @vercel/node 会把本地 TS 模块按原生 ESM 外置，仓库内无扩展名导入
// 与跨 workspace 的 TS 源码无法直接运行，因此这里用 esbuild 把服务端打成单文件函数，
// 再把前端产物与迁移 SQL 一并放入输出目录。Vercel 检测到 .vercel/output 后会直接使用。
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, '.vercel', 'output');
const funcDir = join(outDir, 'functions', 'api.func');
const webDist = join(root, 'apps', 'web', 'dist');
const migrationsDir = join(root, 'apps', 'server', 'src', 'migrations');

if (!existsSync(join(webDist, 'index.html'))) {
  throw new Error('缺少前端构建产物 apps/web/dist，请先执行 npm run build -w @dashboard/web');
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(funcDir, { recursive: true });

await build({
  entryPoints: [join(root, 'apps', 'server', 'src', 'vercel.ts')],
  outfile: join(funcDir, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'none',
  // 打包进 ESM 的 CJS 依赖（如 fastify/pino）可能调用动态 require，补一个真实的 require
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

cpSync(migrationsDir, join(funcDir, 'migrations'), { recursive: true });
cpSync(webDist, join(outDir, 'static'), { recursive: true });

writeFileSync(
  join(funcDir, '.vc-config.json'),
  JSON.stringify(
    {
      runtime: 'nodejs22.x',
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      shouldAddHelpers: false,
    },
    null,
    2,
  ) + '\n',
);

writeFileSync(
  join(outDir, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: '^/api(/.*)?$', dest: '/api' },
        { handle: 'filesystem' },
        { src: '^/(.*)$', dest: '/index.html', methods: ['GET'] },
      ],
    },
    null,
    2,
  ) + '\n',
);

console.log('已生成 Vercel 产物 .vercel/output（api.func + static）');
