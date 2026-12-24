const MONOGRAM_PALETTE_SIZE = 8;

export function hashMonogramIndex(seed: string): number {
  const normalized = seed.trim().toLowerCase();
  if (!normalized) return 0;
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % MONOGRAM_PALETTE_SIZE;
}

export function getMonogramChar(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return '•';
  return trimmed.slice(0, 1).toUpperCase();
}

export function getMonogramStyle(seed: string): Record<string, string> {
  const idx = hashMonogramIndex(seed);
  return {
    background: `var(--mono-${idx}-bg)`,
    color: `var(--mono-${idx}-fg)`,
  };
}
