import {
  AI_API_KEY_MASK,
  AI_BASE_URL_EXAMPLES,
  AI_PROVIDER_PRESETS,
  emptyAiModelConfigView,
  type AiModelConfigView,
} from '@dashboard/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createAiModelConfigController,
  createWeeklyReportController,
  formatAiChannelDisplay,
  inspectAiBaseUrl,
  isAiDestinationChanged,
  normalizeAiBaseUrlForClient,
  previewAiEndpointUrl,
  validateAiModelConfigDraft,
  WEEKLY_REPORT_CACHED_FIXTURE,
  WEEKLY_REPORT_NOT_GENERATED_FIXTURE,
} from '@/modules/insights/weekly-report';

const SAVED_DEEPSEEK_OPENAI: AiModelConfigView = {
  configured: true,
  provider: 'openai',
  provider_label: AI_PROVIDER_PRESETS.openai.label,
  base_url: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  api_key_configured: true,
  api_key_mask: AI_API_KEY_MASK,
  updated_at: '2026-12-26T05:00:00.000Z',
};

describe('AI model config URL normalization, endpoint preview & validation', () => {
  it('normalizes trailing slashes, duplicate slashes, host case, and default ports', () => {
    expect(normalizeAiBaseUrlForClient('https://API.DeepSeek.com///')).toBe('https://api.deepseek.com');
    expect(normalizeAiBaseUrlForClient('https://api.openai.com:443//v1//')).toBe('https://api.openai.com/v1');
    expect(normalizeAiBaseUrlForClient('https://api.deepseek.com/anthropic/')).toBe(
      'https://api.deepseek.com/anthropic',
    );
  });

  it('flags blocking structural URL errors and non-blocking SSRF/http warnings', () => {
    expect(inspectAiBaseUrl('').blockingError).toContain('请填写');
    expect(inspectAiBaseUrl('not a url').blockingError).toContain('空白');
    expect(inspectAiBaseUrl('ftp://api.example.com').blockingError).toContain('https://');
    expect(inspectAiBaseUrl('https://user:pass@api.example.com').blockingError).toContain('用户名或密码');
    expect(inspectAiBaseUrl('https://api.example.com/v1?x=1').blockingError).toContain('查询参数');
    expect(inspectAiBaseUrl('https://api.example.com/v1#frag').blockingError).toContain('锚点');

    const httpCheck = inspectAiBaseUrl('http://api.example.com/v1');
    expect(httpCheck.blockingError).toBeNull();
    expect(httpCheck.warning).toContain('https://');

    const localHttpCheck = inspectAiBaseUrl('http://127.0.0.1:11434/v1');
    expect(localHttpCheck.blockingError).toBeNull();
    expect(localHttpCheck.warning).toContain('AI_LOCAL_MODEL_ENDPOINTS');
    expect(localHttpCheck.warning).toContain('云端');

    const privateCheck = inspectAiBaseUrl('https://127.0.0.1:8443/v1');
    expect(privateCheck.blockingError).toBeNull();
    expect(privateCheck.warning).toContain('内网');
    expect(privateCheck.warning).toContain('AI_LOCAL_MODEL_ENDPOINTS');

    const metadataCheck = inspectAiBaseUrl('https://169.254.169.254');
    expect(metadataCheck.warning).toContain('内网');
  });

  it('provides copyable local model examples for both OpenAI and Anthropic protocols', () => {
    const openAiLocal = AI_BASE_URL_EXAMPLES.find(
      (ex) => ex.provider === 'openai' && ex.base_url === 'http://127.0.0.1:11434/v1',
    );
    expect(openAiLocal).toBeDefined();
    expect(openAiLocal?.note).toContain('AI_LOCAL_MODEL_ENDPOINTS');
    expect(openAiLocal?.note).toContain('/v1/chat/completions');

    const anthropicLocal = AI_BASE_URL_EXAMPLES.find(
      (ex) => ex.provider === 'anthropic' && ex.base_url === 'http://127.0.0.1:11434/v1',
    );
    expect(anthropicLocal).toBeDefined();
    expect(anthropicLocal?.note).toContain('AI_LOCAL_MODEL_ENDPOINTS');
    expect(anthropicLocal?.note).toContain('/v1/messages');
  });

  it('previews OpenAI, Anthropic, and DeepSeek endpoints without duplicating version or endpoint paths', () => {
    expect(previewAiEndpointUrl('openai', 'https://api.openai.com/v1/')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
    expect(previewAiEndpointUrl('openai', 'https://api.deepseek.com/')).toBe(
      'https://api.deepseek.com/chat/completions',
    );
    expect(previewAiEndpointUrl('openai', 'https://api.deepseek.com/v1/chat/completions/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );

    expect(previewAiEndpointUrl('anthropic', 'https://api.anthropic.com/')).toBe(
      'https://api.anthropic.com/v1/messages',
    );
    expect(previewAiEndpointUrl('anthropic', 'https://api.deepseek.com/anthropic///')).toBe(
      'https://api.deepseek.com/anthropic/v1/messages',
    );
    expect(previewAiEndpointUrl('anthropic', 'https://api.deepseek.com/anthropic/v1/')).toBe(
      'https://api.deepseek.com/anthropic/v1/messages',
    );
    expect(previewAiEndpointUrl('anthropic', 'https://api.anthropic.com/v1/messages')).toBe(
      'https://api.anthropic.com/v1/messages',
    );
  });

  it('enforces API key rules on first save, model-only edit, slash/case-only edit, and destination change', () => {
    // First save requires api_key
    const firstErrs = validateAiModelConfigDraft(
      {
        provider: 'openai',
        base_url: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        api_key: '',
      },
      emptyAiModelConfigView(),
    );
    expect(firstErrs.api_key).toContain('首次保存');

    // Trailing slash / duplicate slash / host uppercase is NOT a destination change
    expect(
      isAiDestinationChanged(SAVED_DEEPSEEK_OPENAI, 'openai', 'https://API.DeepSeek.com///'),
    ).toBe(false);
    const modelOnlyErrs = validateAiModelConfigDraft(
      {
        provider: 'openai',
        base_url: 'https://API.DeepSeek.com/',
        model: 'deepseek-v4-pro',
        api_key: '',
      },
      SAVED_DEEPSEEK_OPENAI,
    );
    expect(modelOnlyErrs).toEqual({});

    // Changing provider requires re-entering api_key
    expect(
      isAiDestinationChanged(SAVED_DEEPSEEK_OPENAI, 'anthropic', 'https://api.deepseek.com'),
    ).toBe(true);
    const providerChangeErrs = validateAiModelConfigDraft(
      {
        provider: 'anthropic',
        base_url: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-flash',
        api_key: '',
      },
      SAVED_DEEPSEEK_OPENAI,
    );
    expect(providerChangeErrs.api_key).toContain('重新填写');

    // Whitespace inside API key or model is rejected
    const spaceErrs = validateAiModelConfigDraft(
      {
        provider: 'openai',
        base_url: 'https://api.deepseek.com',
        model: 'bad model',
        api_key: 'sk-bad key',
      },
      SAVED_DEEPSEEK_OPENAI,
    );
    expect(spaceErrs.model).toContain('空白');
    expect(spaceErrs.api_key).toContain('空白');
  });

  it('formats channel names cleanly for display', () => {
    expect(formatAiChannelDisplay('model:openai:deepseek-flash')).toBe('OpenAI · deepseek-flash');
    expect(formatAiChannelDisplay('model:anthropic:claude-sonnet-5-6')).toBe(
      'Anthropic · claude-sonnet-5-6',
    );
    expect(formatAiChannelDisplay('verified-mock-channel')).toBe('verified-mock-channel');
    expect(formatAiChannelDisplay(null)).toBe('已配置');
  });
});

describe('createAiModelConfigController lifecycle & security behavior', () => {
  it('loads unconfigured view, switches presets/examples, saves, and wipes draft api_key', async () => {
    const getSpy = vi.fn().mockResolvedValue(emptyAiModelConfigView());
    const saveSpy = vi.fn().mockResolvedValue(SAVED_DEEPSEEK_OPENAI);
    const deleteSpy = vi.fn().mockResolvedValue(emptyAiModelConfigView());

    const ctrl = createAiModelConfigController({
      client: {
        getInsightsAiConfig: getSpy,
        saveInsightsAiConfig: saveSpy,
        deleteInsightsAiConfig: deleteSpy,
      },
    });

    await ctrl.load();
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(ctrl.savedConfig.value.configured).toBe(false);
    expect(ctrl.draft.api_key).toBe('');
    expect(ctrl.requiresApiKey.value).toBe(true);
    // Validation errors stay hidden until blur/submit
    expect(ctrl.visibleFieldErrors.value).toEqual({});

    // Switching protocol replaces preset defaults when still on default
    ctrl.selectProvider('anthropic');
    expect(ctrl.draft.base_url).toBe(AI_PROVIDER_PRESETS.anthropic.default_base_url);
    expect(ctrl.draft.model).toBe(AI_PROVIDER_PRESETS.anthropic.default_model);

    // Apply DeepSeek OpenAI example
    const deepseekOpenAi = AI_BASE_URL_EXAMPLES.find(
      (ex) => ex.provider === 'openai' && ex.base_url === 'https://api.deepseek.com',
    )!;
    ctrl.applyExample(deepseekOpenAi);
    expect(ctrl.draft.provider).toBe('openai');
    expect(ctrl.draft.base_url).toBe('https://api.deepseek.com');
    expect(ctrl.draft.model).toBe('deepseek-flash');

    // Submit without api_key -> blocked client-side, error revealed, PUT not called
    expect(await ctrl.save()).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(ctrl.visibleFieldErrors.value.api_key).toContain('首次保存');

    // Enter API key and save
    ctrl.draft.api_key = 'sk-test-secret-1234';
    ctrl.clearErrorOnInput('api_key');
    expect(ctrl.visibleFieldErrors.value.api_key).toBeUndefined();

    const saved = await ctrl.save();
    expect(saved).toEqual(SAVED_DEEPSEEK_OPENAI);
    expect(saveSpy).toHaveBeenCalledWith({
      provider: 'openai',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      api_key: 'sk-test-secret-1234',
    });
    // Secret must be cleared from client memory immediately after save
    expect(ctrl.draft.api_key).toBe('');
    expect(ctrl.savedConfig.value.configured).toBe(true);
    expect(ctrl.requiresApiKey.value).toBe(false);

    // Model-only update omits api_key
    ctrl.draft.model = 'deepseek-v4-pro';
    saveSpy.mockResolvedValueOnce({
      ...SAVED_DEEPSEEK_OPENAI,
      model: 'deepseek-v4-pro',
    });
    await ctrl.save();
    expect(saveSpy).toHaveBeenLastCalledWith({
      provider: 'openai',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-v4-pro',
    });

    // Clear config calls DELETE and resets state
    const cleared = await ctrl.clear();
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(cleared?.configured).toBe(false);
    expect(ctrl.savedConfig.value.configured).toBe(false);
    expect(ctrl.draft.api_key).toBe('');
  });

  it('surfaces server errors (e.g. 503 missing encryption key) without wiping user draft', async () => {
    const saveSpy = vi
      .fn()
      .mockRejectedValue(new Error('服务端未配置 AI_CONFIG_ENCRYPTION_KEY，无法加密保存 API Key'));

    const ctrl = createAiModelConfigController({
      client: {
        getInsightsAiConfig: vi.fn().mockResolvedValue(emptyAiModelConfigView()),
        saveInsightsAiConfig: saveSpy,
        deleteInsightsAiConfig: vi.fn().mockResolvedValue(emptyAiModelConfigView()),
      },
    });

    ctrl.draft.base_url = 'https://api.deepseek.com';
    ctrl.draft.model = 'deepseek-flash';
    ctrl.draft.api_key = 'sk-temp-key';

    const res = await ctrl.save();
    expect(res).toBeNull();
    expect(ctrl.submitError.value).toContain('AI_CONFIG_ENCRYPTION_KEY');
    expect(ctrl.draft.base_url).toBe('https://api.deepseek.com');

    // Closing modal clears sensitive draft
    ctrl.clearSensitiveDraft();
    expect(ctrl.draft.api_key).toBe('');
  });
});

describe('weekly report controller cache invalidation on model config change', () => {
  it('clears cached weeks and reloads active week via GET only (never POST)', async () => {
    const getSpy = vi
      .fn()
      .mockResolvedValueOnce(WEEKLY_REPORT_CACHED_FIXTURE)
      .mockResolvedValueOnce(WEEKLY_REPORT_NOT_GENERATED_FIXTURE);
    const postSpy = vi.fn();

    const ctrl = createWeeklyReportController({
      client: {
        getInsightsWeeklyReport: getSpy,
        generateInsightsWeeklyReportAi: postSpy,
      },
    });

    await ctrl.loadWeek();
    expect(ctrl.report.value?.ai.status).toBe('generated');
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Re-loading without force hits memory cache
    await ctrl.loadWeek();
    expect(getSpy).toHaveBeenCalledTimes(1);

    // After saving/clearing model config -> cache invalidated and fresh GET issued, zero POST
    await ctrl.invalidateCacheAndReload();
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(postSpy).not.toHaveBeenCalled();
    expect(ctrl.report.value?.ai.status).toBe('not_generated');
  });
});
