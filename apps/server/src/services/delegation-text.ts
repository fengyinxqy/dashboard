const DELIVERABLE_RULES: Array<{ pattern: RegExp; deliverable: string }> = [
  { pattern: /对比表|比较表|对照表/, deliverable: '一张可对比的表格' },
  { pattern: /表格/, deliverable: '一张结构化表格' },
  { pattern: /清单|列表/, deliverable: '一份可勾选的清单' },
  { pattern: /报告|总结|调研/, deliverable: '一份调研/分析报告' },
  { pattern: /方案|设计|规划/, deliverable: '一份可执行的方案说明' },
  { pattern: /代码|实现|开发|修复|接口|页面|功能|组件|脚本/, deliverable: '可运行的代码改动与验证说明' },
];

export function deriveExpectedDeliverable(title: string, text: string): string {
  const combined = `${title}\n${text}`;
  const explicit = /(?:期望交付物|交付物|预期产出|产出物|产出|交付结果)\s*[:：]\s*([^\n]+)/.exec(combined);
  if (explicit?.[1]?.trim()) return explicit[1].trim();
  for (const rule of DELIVERABLE_RULES) {
    if (rule.pattern.test(combined)) return rule.deliverable;
  }
  return `完成「${title}」并提交可验收的结果说明`;
}
