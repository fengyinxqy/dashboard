import { describe, expect, it } from 'vitest';
import { getMonogramChar, getMonogramStyle, hashMonogramIndex } from '@/utils/monogram';

describe('monogram color badge helpers', () => {
  it('maps inputs deterministically into the 8-swatch palette', () => {
    const idx1 = hashMonogramIndex('GitHub');
    const idx2 = hashMonogramIndex('  github  ');
    expect(idx1).toBe(idx2);
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx1).toBeLessThan(8);
    expect(hashMonogramIndex('')).toBe(0);
  });

  it('extracts an uppercase monogram character with a safe fallback', () => {
    expect(getMonogramChar('vue docs')).toBe('V');
    expect(getMonogramChar('  个人工作台')).toBe('个');
    expect(getMonogramChar('   ')).toBe('•');
  });

  it('returns matching background and foreground CSS variable tokens', () => {
    const style = getMonogramStyle('Multica');
    expect(style.background).toMatch(/^var\(--mono-[0-7]-bg\)$/);
    expect(style.color).toMatch(/^var\(--mono-[0-7]-fg\)$/);
  });
});
