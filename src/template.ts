import { normalizeKey } from './keys';

export type TemplateNode =
  | { type: 'text'; value: string }
  | { type: 'placeholder'; name: string; fallback: string | null }
  | { type: 'spintax'; options: TemplateNode[][] };

export interface TemplatePlaceholder {
  name: string;
  hasFallback: boolean;
}

export interface ParsedTemplate {
  nodes: TemplateNode[];
  errors: string[];
  placeholders: TemplatePlaceholder[];
}

interface ParseContext {
  errors: string[];
  placeholders: TemplatePlaceholder[];
}

export interface TemplateCheck {
  parsed: ParsedTemplate;
  errors: string[];
}

export type RenderResult = { ok: true; text: string } | { ok: false; errors: string[] };

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function readSpintaxCandidate(src: string, start: number): { end: number; content: string; nested: boolean } | null {
  let i = start + 1;
  let depth = 0;
  let nested = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      if (src[i + 1] === '{') {
        const endPlaceholder = src.indexOf('}}', i + 2);
        if (endPlaceholder === -1) return null;
        i = endPlaceholder + 2;
        continue;
      }
      nested = true;
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      if (depth > 0) {
        depth--;
        i++;
        continue;
      }
      return { end: i, content: src.slice(start + 1, i), nested };
    }
    i++;
  }
  return null;
}

function splitSpintaxParts(content: string): { parts: string[]; hasNested: boolean } {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let hasNested = false;
  let i = 0;
  while (i < content.length) {
    const ch = content[i] ?? '';
    if (ch === '{') {
      if (content[i + 1] === '{') {
        const endPlaceholder = content.indexOf('}}', i + 2);
        if (endPlaceholder === -1) {
          current += content.slice(i);
          break;
        }
        current += content.slice(i, endPlaceholder + 2);
        i = endPlaceholder + 2;
        continue;
      }
      depth++;
      hasNested = true;
      current += ch;
      i++;
      continue;
    }
    if (ch === '}') {
      if (depth > 0) depth--;
      current += ch;
      i++;
      continue;
    }
    if (ch === '|' && depth === 0) {
      parts.push(current);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  parts.push(current);
  return { parts, hasNested };
}

function parseFragment(src: string, allowSpintax: boolean, ctx: ParseContext): TemplateNode[] {
  const nodes: TemplateNode[] = [];
  let text = '';
  let i = 0;

  const flushText = () => {
    if (text.length > 0) {
      nodes.push({ type: 'text', value: text });
      text = '';
    }
  };

  while (i < src.length) {
    const ch = src[i] ?? '';

    if (ch === '{' && src[i + 1] === '{') {
      const end = src.indexOf('}}', i + 2);
      if (end === -1) {
        ctx.errors.push('Placeholder thiếu dấu đóng "}}"');
        text += src.slice(i);
        i = src.length;
        break;
      }
      const inner = src.slice(i + 2, end);
      if (inner.includes('{') || inner.includes('}')) {
        ctx.errors.push(`Placeholder không hợp lệ: {{${inner}}}`);
        i = end + 2;
        continue;
      }
      const pipe = inner.indexOf('|');
      const rawName = pipe === -1 ? inner : inner.slice(0, pipe);
      const rawFallback = pipe === -1 ? null : inner.slice(pipe + 1);
      const name = rawName.trim();
      if (!name) {
        ctx.errors.push('Placeholder rỗng "{{}}"');
        i = end + 2;
        continue;
      }
      flushText();
      nodes.push({ type: 'placeholder', name, fallback: rawFallback === null ? null : rawFallback.trim() });
      ctx.placeholders.push({ name, hasFallback: rawFallback !== null });
      i = end + 2;
      continue;
    }

    if (ch === '{' && allowSpintax) {
      const candidate = readSpintaxCandidate(src, i);
      if (candidate) {
        const { parts, hasNested } = splitSpintaxParts(candidate.content);
        if (parts.length >= 2) {
          if (candidate.nested || hasNested) {
            ctx.errors.push('Không hỗ trợ biến thể lồng nhau trong dấu { }');
            i = candidate.end + 1;
            continue;
          }
          flushText();
          nodes.push({
            type: 'spintax',
            options: parts.map((part) => parseFragment(part, false, ctx)),
          });
          i = candidate.end + 1;
          continue;
        }
      }
      text += '{';
      i++;
      continue;
    }

    text += ch;
    i++;
  }

  flushText();
  return nodes;
}

export function parseTemplate(template: string): ParsedTemplate {
  const ctx: ParseContext = { errors: [], placeholders: [] };
  const nodes = parseFragment(template, true, ctx);
  return { nodes, errors: uniqueStrings(ctx.errors), placeholders: ctx.placeholders };
}

export function checkTemplate(template: string, columns: string[]): TemplateCheck {
  const parsed = parseTemplate(template);
  const errors = [...parsed.errors];
  const columnKeys = new Set(columns.map(normalizeKey));
  const seen = new Set<string>();
  for (const placeholder of parsed.placeholders) {
    if (placeholder.hasFallback) continue;
    if (!columnKeys.has(normalizeKey(placeholder.name))) {
      const message = `Không tìm thấy cột "${placeholder.name}" cho placeholder {{${placeholder.name}}}`;
      if (!seen.has(message)) {
        seen.add(message);
        errors.push(message);
      }
    }
  }
  return { parsed, errors: uniqueStrings(errors) };
}

function renderNodes(nodes: TemplateNode[], lookup: Map<string, string>, rng: () => number, errors: string[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += node.value;
    } else if (node.type === 'placeholder') {
      const value = lookup.get(normalizeKey(node.name));
      if (value !== undefined && value !== '') {
        out += value;
      } else if (node.fallback !== null) {
        out += node.fallback;
      } else {
        const message = `Thiếu dữ liệu cho {{${node.name}}}`;
        if (!errors.includes(message)) errors.push(message);
      }
    } else {
      const count = node.options.length;
      const index = Math.min(count - 1, Math.max(0, Math.floor(rng() * count)));
      out += renderNodes(node.options[index] ?? [], lookup, rng, errors);
    }
  }
  return out;
}

export function renderTemplate(
  template: string,
  values: Record<string, unknown>,
  rng: () => number = Math.random,
): RenderResult {
  const parsed = parseTemplate(template);
  if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  return renderParsedTemplate(parsed, values, rng);
}

export function renderParsedTemplate(
  parsed: ParsedTemplate,
  values: Record<string, unknown>,
  rng: () => number = Math.random,
): RenderResult {
  if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  const lookup = new Map<string, string>();
  for (const [key, value] of Object.entries(values)) {
    lookup.set(normalizeKey(key), value === null || value === undefined ? '' : String(value).trim());
  }
  const errors: string[] = [];
  const text = renderNodes(parsed.nodes, lookup, rng, errors);
  if (errors.length > 0) return { ok: false, errors: uniqueStrings(errors) };
  if (text.trim() === '') return { ok: false, errors: ['Nội dung tin rỗng sau khi thay placeholder'] };
  return { ok: true, text };
}
