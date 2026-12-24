function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface Segment {
  text: string;
  quoted: boolean;
}

/** 将 SQL 按单引号/双引号字符串切分，占位符与关键字替换只作用于非字符串部分 */
function splitQuoted(sql: string): Segment[] {
  const segments: Segment[] = [];
  let buffer = '';
  let index = 0;

  const flush = (quoted: boolean) => {
    if (buffer.length > 0) {
      segments.push({ text: buffer, quoted });
      buffer = '';
    }
  };

  while (index < sql.length) {
    const char = sql[index];
    if (char === "'" || char === '"') {
      flush(false);
      const quote = char;
      let literal = quote;
      index += 1;
      while (index < sql.length) {
        const current = sql[index];
        literal += current;
        index += 1;
        if (current === quote) {
          if (sql[index] === quote) {
            // 转义引号（'' 或 ""）
            literal += quote;
            index += 1;
          } else {
            break;
          }
        }
      }
      segments.push({ text: literal, quoted: true });
      continue;
    }
    buffer += char;
    index += 1;
  }
  flush(false);
  return segments;
}

export interface TranslatedSql {
  text: string;
  values: unknown[];
}

/**
 * 把 SQLite 风格的 SQL 翻译为 PostgreSQL 方言：
 * - 命名参数 @name 与位置参数 ? 转为 $n
 * - INSERT OR IGNORE INTO ... 转为 INSERT INTO ... ON CONFLICT DO NOTHING
 * - LIKE 转为大小写不敏感的 ILIKE（与 SQLite 默认行为一致）
 */
export function translateSql(sql: string, params: unknown[]): TranslatedSql {
  const named = params.length === 1 && isPlainObject(params[0]) ? params[0] : null;
  const positional = named ? [] : params;
  const values: unknown[] = [];
  const nameIndex = new Map<string, number>();

  let ignoreInsert = false;
  const segments = splitQuoted(sql).map((segment) => {
    if (segment.quoted) return segment;
    let text = segment.text;

    if (/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(text)) {
      ignoreInsert = true;
      text = text.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
    }

    // 排除 @like 之类的命名参数（@ 后紧跟的 like 不是 SQL 关键字）
    text = text.replace(/(?<![@\w])LIKE\b/gi, 'ILIKE');

    if (named) {
      text = text.replace(/@([A-Za-z_][A-Za-z0-9_]*)/g, (_match, name: string) => {
        if (!(name in named)) throw new Error(`缺少命名参数 @${name}`);
        let position = nameIndex.get(name);
        if (position === undefined) {
          position = values.length + 1;
          values.push(named[name] === undefined ? null : named[name]);
          nameIndex.set(name, position);
        }
        return `$${position}`;
      });
    } else {
      text = text.replace(/\?/g, () => {
        values.push(positional[values.length]);
        return `$${values.length}`;
      });
    }

    return { text, quoted: false };
  });

  let result = segments.map((segment) => segment.text).join('');
  if (ignoreInsert && !/\bON\s+CONFLICT\b/i.test(result)) {
    result = `${result.replace(/;\s*$/, '')} ON CONFLICT DO NOTHING`;
  }
  return { text: result, values };
}
