import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** 默认项目：个人工作台（本地目录不会生成 .multica/project/resources.json，需有可用的默认值） */
export const DEFAULT_PROJECT_ID = '4c1f83ee-828d-4be2-8341-6f0ab608dcfd';
/** 默认工作区：调用 multica CLI 时显式传入，避免 CLI 回退到本机其他工作区 */
export const DEFAULT_WORKSPACE_ID = 'ab0c5ee1-a1d6-4a81-87b6-91a2019d112d';
/** 默认领取人：开发小队（创建 issue 后由平台自动派发给小队并启动处理） */
export const DEFAULT_ASSIGNEE_ID = 'dbc431f1-57c2-4632-83f5-c084020562c0';
const DISPATCH_TIMEOUT_MS = 30_000;
const MAX_ERROR_LENGTH = 500;

export interface IssueDispatchInput {
  requestId: string;
  title: string;
  description: string;
  /** 本地附件文件绝对路径，创建 issue 时通过 --attachment 透传 */
  attachments?: string[];
}

export interface IssueDispatchResult {
  issueId: string;
  issueIdentifier: string;
}

export interface IssueDispatcher {
  dispatch(input: IssueDispatchInput): Promise<IssueDispatchResult>;
}

export interface MulticaCliConfig {
  cliPath: string;
  workspaceId: string | null;
  projectId: string | null;
  assigneeId: string | null;
  /** 临时描述文件目录，同时作为 CLI 子进程工作目录（--description-file 需位于 cwd 内） */
  workDir: string;
}

function readProjectIdFromDisk(searchDir: string): string | null {
  let dir = path.resolve(searchDir);
  for (let i = 0; i < 6; i += 1) {
    const file = path.join(dir, '.multica', 'project', 'resources.json');
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { project_id?: unknown };
        if (typeof parsed.project_id === 'string' && parsed.project_id.trim()) {
          return parsed.project_id.trim();
        }
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function resolveMulticaCliConfig(options: { searchDir: string; workDir: string }): MulticaCliConfig {
  return {
    cliPath: process.env.MULTICA_CLI_PATH?.trim() || 'multica',
    workspaceId: process.env.MULTICA_WORKSPACE_ID?.trim() || DEFAULT_WORKSPACE_ID,
    projectId: process.env.MULTICA_PROJECT_ID?.trim() || readProjectIdFromDisk(options.searchDir) || DEFAULT_PROJECT_ID,
    assigneeId: process.env.MULTICA_ASSIGNEE_ID?.trim() || DEFAULT_ASSIGNEE_ID,
    workDir: options.workDir,
  };
}

export function buildIssueDescription(input: IssueDispatchInput): string {
  const body = input.description.trim();
  return [
    body || '（提交人未填写补充说明）',
    '',
    '---',
    '来源：个人工作台 · 页面提需求',
    `需求 ID：${input.requestId}`,
  ].join('\n');
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

interface ParsedIssue {
  issueId: string;
  issueIdentifier: string;
}

function parseIssueOutput(stdout: string): ParsedIssue | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const root = parsed as Record<string, unknown> | null;
  const candidates: unknown[] = [
    root,
    root?.issue,
    root?.data,
    (root?.data as Record<string, unknown> | undefined)?.issue,
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : null;
    const identifier = typeof record.identifier === 'string' ? record.identifier : null;
    if (id && identifier) return { issueId: id, issueIdentifier: identifier };
  }
  return null;
}

interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

function runProcess(
  cliPath: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(cliPath, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`自动领取超时（${Math.round(timeoutMs / 1000)} 秒未响应）`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法启动 multica CLI（${cliPath}）：${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code });
    });
  });
}

export class MulticaCliDispatcher implements IssueDispatcher {
  constructor(private readonly config: MulticaCliConfig) {}

  async dispatch(input: IssueDispatchInput): Promise<IssueDispatchResult> {
    const { cliPath, workspaceId, projectId, assigneeId, workDir } = this.config;
    if (!projectId) {
      throw new Error('未配置 Multica 项目 ID（请设置 MULTICA_PROJECT_ID 或提供 .multica/project/resources.json）');
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (workspaceId) env.MULTICA_WORKSPACE_ID = workspaceId;

    const descFile = path.join(workDir, `.feature-request-${input.requestId}.md`);
    writeFileSync(descFile, buildIssueDescription(input), 'utf8');
    try {
      const args = [
        'issue',
        'create',
        '--title',
        input.title,
        '--description-file',
        descFile,
        '--project',
        projectId,
        '--output',
        'json',
      ];
      if (assigneeId) args.push('--assignee-id', assigneeId);
      let needsExternalFile = false;
      for (const attachment of input.attachments ?? []) {
        const relative = path.relative(workDir, attachment);
        const insideWorkDir = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
        // CLI 默认只允许读取工作目录内的附件路径，工作目录内的传相对路径
        args.push('--attachment', insideWorkDir ? relative : attachment);
        if (!insideWorkDir) needsExternalFile = true;
      }
      if (needsExternalFile) args.push('--allow-external-file');

      const result = await runProcess(cliPath, args, workDir, DISPATCH_TIMEOUT_MS, env);
      if (result.exitCode !== 0) {
        const detail = truncate(result.stderr || result.stdout || `退出码 ${result.exitCode ?? 'unknown'}`, MAX_ERROR_LENGTH);
        throw new Error(`创建 Multica issue 失败：${detail}`);
      }
      const parsed = parseIssueOutput(result.stdout);
      if (!parsed) {
        throw new Error(`无法解析 multica issue create 输出：${truncate(result.stdout || result.stderr, MAX_ERROR_LENGTH)}`);
      }
      return parsed;
    } finally {
      try {
        unlinkSync(descFile);
      } catch {
        // 临时文件清理失败不影响结果
      }
    }
  }
}
