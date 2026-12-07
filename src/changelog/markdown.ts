// Release notes are text written by strangers. They're turned into a small tree of plain-text blocks here,
// and the webview builds DOM nodes from that tree with textContent, so nothing in them is ever parsed as
// HTML. Links survive only as absolute http(s) URLs, which the extension opens after VS Code asks.

export interface Inline {
  text: string;
  code?: true;
  strong?: true;
  href?: string;
}

export type Block =
  | { kind: 'heading'; level: number; content: Inline[] }
  | { kind: 'paragraph'; content: Inline[] }
  | { kind: 'list'; items: { depth: number; content: Inline[] }[] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; content: Inline[] };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function safeHref(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && url.length <= 2048 ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** HTML in Markdown: images and comments go, <br> becomes a space, any other tag is dropped but its text kept. */
function stripHtml(line: string): string {
  return line
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, '');
}

// [text](url), <url>, bare URLs, `code`, ``code`` (reStructuredText), **strong**, __strong__,
// `text <url>`_ (reStructuredText links) and Sphinx roles like :ref:`name`.
const INLINE =
  /!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)|\[([^\]]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)|<(https?:\/\/[^>\s]+)>|`([^`<>]+?)\s*<(https?:\/\/[^>\s]+)>`__?|:[a-z:]+:`([^`]+)`|``([^`]+)``|`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|(https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"])/g;

export function parseInline(raw: string): Inline[] {
  const text = decodeEntities(stripHtml(raw)).replace(/\s+/g, ' ');
  const out: Inline[] = [];
  const push = (part: Inline) => {
    if (!part.text) {
      return;
    }
    const last = out[out.length - 1];
    if (last && !last.code && !last.strong && !last.href && !part.code && !part.strong && !part.href) {
      last.text += part.text;
    } else {
      out.push(part);
    }
  };
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    push({ text: text.slice(at, m.index) });
    at = m.index + m[0].length;
    const [, imageAlt, linkText, linkUrl, angleUrl, rstText, rstUrl, role, rstCode, code, strong1, strong2, bare] = m;
    if (imageAlt !== undefined) {
      push({ text: imageAlt });
    } else if (linkText !== undefined) {
      const href = safeHref(linkUrl);
      push(href ? { text: linkText.replace(/`/g, ''), href } : { text: linkText });
    } else if (angleUrl !== undefined || bare !== undefined) {
      const url = angleUrl ?? bare;
      const href = safeHref(url);
      push(href ? { text: url, href } : { text: url });
    } else if (rstText !== undefined) {
      const href = safeHref(rstUrl);
      push(href ? { text: rstText, href } : { text: rstText });
    } else if (role !== undefined) {
      push({ text: role, code: true });
    } else if (rstCode !== undefined || code !== undefined) {
      push({ text: rstCode ?? code, code: true });
    } else {
      push({ text: strong1 ?? strong2, strong: true });
    }
  }
  push({ text: text.slice(at) });
  if (out.length) {
    out[0].text = out[0].text.replace(/^\s+/, '');
    out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, '');
  }
  return out.filter((part) => part.text);
}

export function plainText(content: Inline[]): string {
  return content.map((part) => part.text).join('');
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const ATX = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const UNDERLINE = /^\s*([=\-~^"'`#*+])\1{2,}\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

export interface Parsed {
  blocks: Block[];
  /** Text was left out to stay within the size limit. */
  truncated: boolean;
}

/**
 * Markdown (and the parts of reStructuredText changelogs use) to blocks, keeping at most `maxChars`
 * characters of text.
 */
export function parseMarkdown(source: string, maxChars = 20_000): Parsed {
  const lines = source.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const blocks: Block[] = [];
  let used = 0;
  let truncated = false;
  let paragraph: string[] = [];
  let list: { depth: number; text: string[] }[] | undefined;
  let listIndent = 0;

  const add = (block: Block, size: number) => {
    if (truncated) {
      return;
    }
    if (used + size > maxChars) {
      truncated = true;
      return;
    }
    used += size;
    blocks.push(block);
  };
  const flushParagraph = () => {
    if (paragraph.length) {
      const content = parseInline(paragraph.join(' '));
      if (content.length) {
        add({ kind: 'paragraph', content }, plainText(content).length);
      }
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      const items = list.map((item) => ({ depth: item.depth, content: parseInline(item.text.join(' ')) })).filter((item) => item.content.length);
      if (items.length) {
        add({ kind: 'list', items }, items.reduce((n, item) => n + plainText(item.content).length, 0));
      }
      list = undefined;
    }
  };
  const flush = () => {
    flushParagraph();
    flushList();
  };

  for (let i = 0; i < lines.length && !truncated; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i].trimStart().startsWith(fence[1])) {
        code.push(lines[i]);
      }
      const text = code.join('\n').replace(/\s+$/, '');
      if (text) {
        add({ kind: 'code', text }, text.length);
      }
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      // A blank line inside a list only ends it if the next line isn't another item or a continuation.
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (list && !(next && (ITEM.test(next) || /^\s{2,}\S/.test(next)))) {
        flushList();
      }
      continue;
    }
    const atx = ATX.exec(line);
    if (atx) {
      flush();
      const content = parseInline(atx[2]);
      if (content.length) {
        add({ kind: 'heading', level: atx[1].length, content }, plainText(content).length);
      }
      continue;
    }
    // A Setext / reStructuredText heading: a line of text underlined with = - ~ and similar.
    const below = lines[i + 1];
    if (below !== undefined && UNDERLINE.test(below) && !ITEM.test(line) && !UNDERLINE.test(line) && line.trim().length <= 200) {
      flush();
      const char = below.trim()[0];
      const content = parseInline(line.trim());
      if (content.length) {
        add({ kind: 'heading', level: char === '=' ? 1 : char === '-' ? 2 : 3, content }, plainText(content).length);
      }
      i++;
      continue;
    }
    if (UNDERLINE.test(line) || RULE.test(line) || TABLE_RULE.test(line)) {
      flush();
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flushParagraph();
      const indent = item[1].replace(/\t/g, '    ').length;
      if (!list) {
        list = [];
        listIndent = indent;
      }
      list.push({ depth: Math.min(3, Math.max(0, Math.floor((indent - listIndent) / 2))), text: [item[2]] });
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      const content = parseInline(quote[1]);
      if (content.length) {
        add({ kind: 'quote', content }, plainText(content).length);
      }
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list[list.length - 1].text.push(line.trim()); // an item's continuation line
      continue;
    }
    flushList();
    // Table rows read as text, one row per paragraph.
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushParagraph();
      paragraph.push(
        line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(' · '),
      );
      flushParagraph();
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return { blocks, truncated };
}

/** Headings over a part of the notes that is about breaking changes. */
const BREAKING_HEADING =
  /\bbreaking\b|\bmajor changes?\b|\bbackwards?[- ]incompatib|\bincompatible changes?\b|\bmigration guide\b|\bmigrating\b|\bhow to (?:migrate|upgrade)\b|\bupgrad(?:e|ing) (?:guide|notes)\b|⚠|💥/i;

/** A single line that announces a breaking change, as release tools and maintainers write them. */
const BREAKING_LINE = [
  /^[\s*_]*(?:\[breaking(?:[\s-]+changes?)?\]|\(breaking(?:[\s-]+changes?)?\)|breaking(?:[\s-]+changes?)?[\s*_]*[:!\-–—])/i,
  /\bBREAKING[\s-]CHANGES?\b/,
  /^[\s*_]*[a-z]+(?:\([^)]*\))?!:/i, // Conventional Commits: feat!: / fix(api)!:
  /^\s*(?:⚠️?|💥|:warning:|:boom:|🚨)/u,
];

export function isBreakingHeading(text: string): boolean {
  return BREAKING_HEADING.test(text);
}

export function isBreakingLine(text: string): boolean {
  return BREAKING_LINE.some((pattern) => pattern.test(text));
}

export interface Breaking {
  blocks: Block[];
  /** How many separate changes (list items and paragraphs) were found. */
  count: number;
}

/**
 * The breaking changes in a release's notes: everything under a "Breaking changes" (or "Major changes",
 * "Backwards incompatible changes", ...) heading, and single lines marked as breaking anywhere else.
 */
export function breakingChanges(blocks: Block[], maxItems = 40): Breaking {
  const found: Block[] = [];
  let count = 0;
  let sectionLevel: number | undefined;
  const seen = new Set<string>();
  const addItems = (items: { depth: number; content: Inline[] }[]) => {
    const fresh = items.filter((item) => {
      const key = plainText(item.content).toLowerCase();
      if (seen.has(key) || count >= maxItems) {
        return false;
      }
      seen.add(key);
      count++;
      return true;
    });
    if (!fresh.length) {
      return;
    }
    const last = found[found.length - 1];
    if (last?.kind === 'list') {
      last.items.push(...fresh);
    } else {
      found.push({ kind: 'list', items: fresh });
    }
  };
  for (const block of blocks) {
    if (block.kind === 'heading') {
      if (sectionLevel !== undefined && block.level <= sectionLevel) {
        sectionLevel = undefined;
      }
      if (sectionLevel === undefined && isBreakingHeading(plainText(block.content))) {
        sectionLevel = block.level;
        continue;
      }
      if (sectionLevel !== undefined) {
        found.push(block); // a sub-heading inside the breaking section
      }
      continue;
    }
    if (count >= maxItems) {
      break;
    }
    if (sectionLevel !== undefined) {
      if (block.kind === 'list') {
        addItems(block.items);
      } else {
        if (block.kind !== 'code') {
          count++;
        }
        found.push(block);
      }
      continue;
    }
    if (block.kind === 'list') {
      const marked = block.items.filter((item) => isBreakingLine(plainText(item.content)));
      addItems(marked.map((item) => ({ ...item, depth: 0 })));
    } else if ((block.kind === 'paragraph' || block.kind === 'quote') && isBreakingLine(plainText(block.content))) {
      count++;
      found.push(block);
    }
  }
  // Sub-headings with nothing under them aren't worth showing.
  const blocksOut = found.filter((block, i) => block.kind !== 'heading' || (found[i + 1] && found[i + 1].kind !== 'heading'));
  return { blocks: blocksOut, count };
}

/** Keeps the first blocks up to `maxChars` characters of text. */
export function limitBlocks(blocks: Block[], maxChars: number): Parsed {
  const out: Block[] = [];
  let used = 0;
  for (const block of blocks) {
    const size =
      block.kind === 'code' ? block.text.length : block.kind === 'list' ? block.items.reduce((n, item) => n + plainText(item.content).length, 0) : plainText(block.content).length;
    if (used + size > maxChars) {
      return { blocks: out, truncated: true };
    }
    used += size;
    out.push(block);
  }
  return { blocks: out, truncated: false };
}
