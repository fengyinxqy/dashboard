import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ASSIGNEE_ID,
  DEFAULT_MULTICA_SERVER_URL,
  DEFAULT_PROJECT_ID,
  DEFAULT_WORKSPACE_ID,
  createMulticaDispatcher,
  hasMulticaApiToken,
  MulticaApiDispatcher,
  MulticaCliDispatcher,
  resolveMulticaApiConfig,
} from '../src/services/multica-dispatcher';

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

let requests: RecordedRequest[] = [];
let server: http.Server;
let baseUrl = '';
let members: unknown[] = [];
let agents: unknown[] = [];
let squads: unknown[] = [{ id: DEFAULT_ASSIGNEE_ID, name: '开发小队' }];
let uploadStatus = 200;
let uploadResponse: Record<string, unknown> = {};
let issueStatus = 200;
let issueResponse: unknown = { issue: { id: 'issue-1', identifier: 'ARIE-1' } };

beforeEach(async () => {
  requests = [];
  members = [];
  agents = [];
  squads = [{ id: DEFAULT_ASSIGNEE_ID, name: '开发小队' }];
  uploadStatus = 200;
  uploadResponse = {};
  issueStatus = 200;
  issueResponse = { issue: { id: 'issue-1', identifier: 'ARIE-1' } };
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = req.url ?? '';
      requests.push({ method: req.method ?? '', url, headers: req.headers, body });
      res.setHeader('Content-Type', 'application/json');
      const send = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(payload));
      };
      if (req.method === 'GET' && /\/api\/workspaces\/[^/]+\/members$/.test(url)) return send(200, members);
      if (req.method === 'GET' && url.startsWith('/api/agents')) return send(200, agents);
      if (req.method === 'GET' && url === '/api/squads') return send(200, squads);
      if (req.method === 'POST' && url === '/api/upload-file') {
        const payload = {
          id: 'att-1',
          markdown_url: `${baseUrl}/api/attachments/att-1/download`,
          ...uploadResponse,
        };
        return send(uploadStatus, payload);
      }
      if (req.method === 'POST' && url === '/api/issues') return send(issueStatus, issueResponse);
      return send(404, { error: { message: 'not found' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function apiConfig(overrides: Partial<{ apiToken: string; assigneeId: string }> = {}) {
  return {
    serverUrl: baseUrl,
    apiToken: 'mul_test_token',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    assigneeId: DEFAULT_ASSIGNEE_ID,
    ...overrides,
  };
}

describe('Multica API 调度器', () => {
  it('解析领取人、上传附件并创建 issue', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-dispatch-'));
    try {
      const filePath = path.join(dir, 'shot.png');
      writeFileSync(filePath, PNG_BYTES);

      const dispatcher = new MulticaApiDispatcher(apiConfig());
      const result = await dispatcher.dispatch({
        requestId: 'req-1',
        title: '线上提需求',
        description: '见截图',
        attachments: [filePath],
      });
      expect(result).toEqual({ issueId: 'issue-1', issueIdentifier: 'ARIE-1' });

      const upload = requests.find((item) => item.url === '/api/upload-file');
      expect(upload?.method).toBe('POST');
      expect(upload?.headers.authorization).toBe('Bearer mul_test_token');
      expect(upload?.headers['x-workspace-id']).toBe('ws-1');
      expect(upload?.body.includes(PNG_BYTES)).toBe(true);
      expect(upload?.body.toString('utf8')).toContain('filename="shot.png"');

      const create = requests.find((item) => item.url === '/api/issues');
      expect(create?.method).toBe('POST');
      expect(create?.headers.authorization).toBe('Bearer mul_test_token');
      expect(create?.headers['x-workspace-id']).toBe('ws-1');
      const body = JSON.parse(create?.body.toString('utf8') ?? '{}') as Record<string, unknown>;
      expect(body).toMatchObject({
        title: '线上提需求',
        project_id: 'proj-1',
        assignee_id: DEFAULT_ASSIGNEE_ID,
        assignee_type: 'squad',
        attachment_ids: ['att-1'],
      });
      const description = body.description as string;
      expect(description).toContain('见截图');
      expect(description).toContain('来源：个人工作台 · 页面提需求');
      expect(description).toContain(`![shot.png](${baseUrl}/api/attachments/att-1/download)`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('按成员或 Agent 解析领取人类型，无附件时不带 attachment_ids', async () => {
    agents = [{ id: 'agent-1', name: '前端工程师' }];
    const dispatcher = new MulticaApiDispatcher(apiConfig({ assigneeId: 'agent-1' }));
    await dispatcher.dispatch({ requestId: 'req-2', title: '无附件需求', description: '' });
    const create = requests.find((item) => item.url === '/api/issues');
    const body = JSON.parse(create?.body.toString('utf8') ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({ assignee_id: 'agent-1', assignee_type: 'agent' });
    expect(body).not.toHaveProperty('attachment_ids');
    expect(requests.some((item) => item.url === '/api/upload-file')).toBe(false);
  });

  it('未找到领取人、API 报错与缺少令牌时给出明确中文错误', async () => {
    const notFound = new MulticaApiDispatcher(apiConfig({ assigneeId: 'missing-id' }));
    await expect(notFound.dispatch({ requestId: 'req-3', title: 'x', description: '' })).rejects.toThrow(
      '未找到领取人（missing-id）',
    );

    issueStatus = 401;
    issueResponse = { error: { message: '令牌无效' } };
    const unauthorized = new MulticaApiDispatcher(apiConfig());
    await expect(unauthorized.dispatch({ requestId: 'req-4', title: 'x', description: '' })).rejects.toThrow(
      /创建 Multica issue 失败：Multica API 请求失败（401）：令牌无效/,
    );

    uploadStatus = 413;
    uploadResponse = { error: { message: '文件过大' } };
    issueStatus = 200;
    issueResponse = { issue: { id: 'issue-2', identifier: 'ARIE-2' } };
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-dispatch-'));
    try {
      const filePath = path.join(dir, 'big.png');
      writeFileSync(filePath, PNG_BYTES);
      const failedUpload = new MulticaApiDispatcher(apiConfig());
      await expect(
        failedUpload.dispatch({ requestId: 'req-5', title: 'x', description: '', attachments: [filePath] }),
      ).rejects.toThrow(/上传附件失败（big\.png）：Multica API 请求失败（413）：文件过大/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const noToken = new MulticaApiDispatcher(apiConfig({ apiToken: '' }));
    await expect(noToken.dispatch({ requestId: 'req-6', title: 'x', description: '' })).rejects.toThrow(
      '未配置 Multica API 令牌',
    );
  });
});

describe('Multica API 配置解析', () => {
  const envKeys = [
    'MULTICA_API_TOKEN',
    'MULTICA_SERVER_URL',
    'MULTICA_WORKSPACE_ID',
    'MULTICA_PROJECT_ID',
    'MULTICA_ASSIGNEE_ID',
  ] as const;

  function withEnv<T>(overrides: Partial<Record<(typeof envKeys)[number], string>>, fn: () => T): T {
    const saved = new Map<string, string | undefined>();
    for (const key of envKeys) {
      saved.set(key, process.env[key]);
      delete process.env[key];
      if (overrides[key] !== undefined) process.env[key] = overrides[key];
    }
    try {
      return fn();
    } finally {
      for (const key of envKeys) {
        const value = saved.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it('未配置令牌时回退默认值并选择 CLI 调度器', () => {
    withEnv({}, () => {
      const config = resolveMulticaApiConfig({ searchDir: os.tmpdir() });
      expect(config).toEqual({
        serverUrl: DEFAULT_MULTICA_SERVER_URL,
        apiToken: '',
        workspaceId: DEFAULT_WORKSPACE_ID,
        projectId: DEFAULT_PROJECT_ID,
        assigneeId: DEFAULT_ASSIGNEE_ID,
      });
      expect(hasMulticaApiToken()).toBe(false);
      const dispatcher = createMulticaDispatcher({ searchDir: os.tmpdir(), workDir: os.tmpdir() });
      expect(dispatcher).toBeInstanceOf(MulticaCliDispatcher);
    });
  });

  it('环境变量覆盖 API 地址、令牌与领取配置并选择 API 调度器', () => {
    withEnv(
      {
        MULTICA_API_TOKEN: 'mul_online',
        MULTICA_SERVER_URL: 'https://api.example.com/',
        MULTICA_WORKSPACE_ID: 'env-workspace',
        MULTICA_PROJECT_ID: 'env-project',
        MULTICA_ASSIGNEE_ID: 'env-assignee',
      },
      () => {
        const config = resolveMulticaApiConfig({ searchDir: os.tmpdir() });
        expect(config).toEqual({
          serverUrl: 'https://api.example.com',
          apiToken: 'mul_online',
          workspaceId: 'env-workspace',
          projectId: 'env-project',
          assigneeId: 'env-assignee',
        });
        expect(hasMulticaApiToken()).toBe(true);
        const dispatcher = createMulticaDispatcher({ searchDir: os.tmpdir(), workDir: os.tmpdir() });
        expect(dispatcher).toBeInstanceOf(MulticaApiDispatcher);
      },
    );
  });
});
