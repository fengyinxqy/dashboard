import { describe, expect, it } from 'vitest';
import { getCustomLinkIconText, getLinkIconComponent, LINK_ICON_OPTIONS } from '@/utils/linkIcon';

describe('link icon helpers', () => {
  it('resolves all preset icon keys to components case-insensitively', () => {
    const presetKeys = [
      'code',
      'book-open',
      'terminal',
      'search',
      'sparkles',
      'message-square',
      'play-circle',
      'book-marked',
    ];
    for (const key of presetKeys) {
      expect(getLinkIconComponent(key)).toBeTruthy();
      expect(getLinkIconComponent(`  ${key.toUpperCase()}  `)).toBeTruthy();
    }
    expect(LINK_ICON_OPTIONS.length).toBeGreaterThanOrEqual(presetKeys.length);
  });

  it('returns null for empty or unknown icon keys', () => {
    expect(getLinkIconComponent('')).toBeNull();
    expect(getLinkIconComponent(null)).toBeNull();
    expect(getLinkIconComponent('unknown-icon')).toBeNull();
  });

  it('allows short custom text/emoji fallback while rejecting known keys and URLs', () => {
    expect(getCustomLinkIconText('🚀')).toBe('🚀');
    expect(getCustomLinkIconText('AI')).toBe('AI');
    expect(getCustomLinkIconText('code')).toBeNull();
    expect(getCustomLinkIconText('https://example.com/icon.png')).toBeNull();
    expect(getCustomLinkIconText('too-long-label')).toBeNull();
  });
});
