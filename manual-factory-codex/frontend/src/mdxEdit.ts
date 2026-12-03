import { splitContent } from './content';

export type MdxComponentKind = 'hero' | 'card' | 'step' | 'tab' | 'admonition' | 'badge';
export type MdxSnippetKind = 'admonition' | 'steps' | 'tabs' | 'card' | 'badge';

export interface HeroData {
    kind: 'hero';
    badgeText: string;
    title: string;
    highlightText: string;
    subtitle: string;
    primaryText: string;
    primaryHref: string;
    secondaryText: string;
    secondaryHref: string;
}

export interface CardData {
    kind: 'card';
    title: string;
    description: string;
    href: string;
    icon: string;
    badge: string;
    actionText: string;
}

export interface StepData {
    kind: 'step';
    title: string;
    body: string;
}

export interface TabData {
    kind: 'tab';
    value: string;
    label: string;
    isDefault: boolean;
    body: string;
}

export interface AdmonitionData {
    kind: 'admonition';
    type: 'tip' | 'info' | 'warning' | 'caution' | 'danger' | 'note';
    title: string;
    body: string;
}

export interface BadgeData {
    kind: 'badge';
    variant: 'default' | 'info' | 'success' | 'warning' | 'danger' | 'primary';
    text: string;
}

export type MdxComponentData = HeroData | CardData | StepData | TabData | AdmonitionData | BadgeData;

export interface MdxComponentMatch {
    id: string;
    kind: MdxComponentKind;
    /** Start offset in the full raw document (including frontmatter). */
    start: number;
    /** End offset in the full raw document (exclusive). */
    end: number;
    /** Leading indentation of the opening tag/fence line. */
    indent: string;
    data: MdxComponentData;
}

const ADMONITION_TYPES = new Set(['tip', 'info', 'warning', 'caution', 'danger', 'note']);
const BADGE_VARIANTS = new Set(['default', 'info', 'success', 'warning', 'danger', 'primary']);

function parseStringAttrs(attrText: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const match of attrText.matchAll(/([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        result[match[1]] = match[2] ?? match[3] ?? '';
    }
    return result;
}

function parseActionAttr(attrText: string, name: string): { text: string; href: string } {
    const match = attrText.match(new RegExp(`\\b${name}\\s*=\\s*\\{\\{([\\s\\S]*?)\\}\\}`));
    if (!match) return { text: '', href: '' };
    const body = match[1];
    const textMatch = body.match(/\btext\s*:\s*(?:"([^"]*)"|'([^']*)')/);
    const hrefMatch = body.match(/\bhref\s*:\s*(?:"([^"]*)"|'([^']*)')/);
    return {
        text: textMatch?.[1] ?? textMatch?.[2] ?? '',
        href: hrefMatch?.[1] ?? hrefMatch?.[2] ?? '',
    };
}

function escapeAttr(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

/**
 * Masks fenced code blocks and inline code spans with spaces of identical length
 * so regex matches keep exact character offsets in the original text.
 */
function maskCodePreserveOffsets(text: string): string {
    const blank = (s: string) => s.replace(/[^\r\n]/g, ' ');
    let masked = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\r?\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, blank);
    masked = masked.replace(/(`+)([^\n]*?)\1(?!`)/g, blank);
    return masked;
}

function lineIndentAt(text: string, index: number): string {
    const lineStart = text.lastIndexOf('\n', index - 1) + 1;
    const prefix = text.slice(lineStart, index);
    return /^[ \t]*$/.test(prefix) ? prefix : '';
}

function dedentBody(text: string): string {
    const lines = text.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '').split(/\r?\n/);
    const nonCodeIndents: number[] = [];
    let fence: string | null = null;
    for (const line of lines) {
        const m = line.match(/^[ \t]*(`{3,}|~{3,})/);
        if (m) {
            const ch = m[1][0];
            if (!fence) fence = ch;
            else if (fence === ch && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(line)) fence = null;
            continue;
        }
        if (!fence && line.trim()) nonCodeIndents.push((line.match(/^[ \t]*/) || [''])[0].length);
    }
    const min = nonCodeIndents.length ? Math.min(...nonCodeIndents) : 0;
    if (!min) return lines.join('\n');
    const strip = new RegExp(`^[ \\t]{0,${min}}`);
    let active: { ch: string; stripFence: boolean } | null = null;
    return lines
        .map(line => {
            const m = line.match(/^([ \t]*)(`{3,}|~{3,})/);
            if (m) {
                const ch = m[2][0];
                if (!active) {
                    active = { ch, stripFence: m[1].length >= min };
                    return active.stripFence ? line.replace(strip, '') : line;
                }
                if (active.ch === ch && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(line)) {
                    const shouldStrip = active.stripFence;
                    active = null;
                    return shouldStrip ? line.replace(strip, '') : line;
                }
            }
            if (active) return active.stripFence ? line.replace(strip, '') : line;
            return line.replace(strip, '');
        })
        .join('\n');
}

function indentBody(body: string, indent: string): string {
    const trimmed = body.replace(/^\r?\n+/, '').replace(/\r?\n+$/, '');
    if (!trimmed) return '';
    return trimmed
        .split(/\r?\n/)
        .map(line => (line.trim() ? indent + line : ''))
        .join('\n');
}

/**
 * Scans the document body for editable MDX components and assigns deterministic IDs
 * matching the `data-mdx-edit-id` attributes emitted by `renderMdxPreviewHtml`.
 */
export function scanMdxComponents(raw: string): MdxComponentMatch[] {
    const { header, body } = splitContent(raw);
    const offset = header.length;
    const masked = maskCodePreserveOffsets(body);
    const matches: MdxComponentMatch[] = [];

    const counters: Record<MdxComponentKind, number> = {
        hero: 0,
        card: 0,
        step: 0,
        tab: 0,
        admonition: 0,
        badge: 0,
    };

    const nextId = (kind: MdxComponentKind) => `${kind}-${counters[kind]++}`;

    // DocHero
    for (const m of masked.matchAll(/<DocHero\b([\s\S]*?)\/>/g)) {
        const start = m.index!;
        const end = start + m[0].length;
        const origAttrs = body.slice(start + '<DocHero'.length, end - 2);
        const attrs = parseStringAttrs(origAttrs);
        const primary = parseActionAttr(origAttrs, 'primaryAction');
        const secondary = parseActionAttr(origAttrs, 'secondaryAction');
        matches.push({
            id: nextId('hero'),
            kind: 'hero',
            start: offset + start,
            end: offset + end,
            indent: lineIndentAt(body, start),
            data: {
                kind: 'hero',
                badgeText: attrs.badgeText || '',
                title: attrs.title || '',
                highlightText: attrs.highlightText || '',
                subtitle: attrs.subtitle || '',
                primaryText: primary.text,
                primaryHref: primary.href,
                secondaryText: secondary.text,
                secondaryHref: secondary.href,
            },
        });
    }

    // DocCard (matches both inside DocCardGroup and standalone, in document order)
    for (const m of masked.matchAll(/<DocCard\b([\s\S]*?)\/>/g)) {
        const start = m.index!;
        const end = start + m[0].length;
        const origAttrs = body.slice(start + '<DocCard'.length, end - 2);
        const attrs = parseStringAttrs(origAttrs);
        matches.push({
            id: nextId('card'),
            kind: 'card',
            start: offset + start,
            end: offset + end,
            indent: lineIndentAt(body, start),
            data: {
                kind: 'card',
                title: attrs.title || '',
                description: attrs.description || '',
                href: attrs.href || '',
                icon: attrs.icon || '',
                badge: attrs.badge || '',
                actionText: attrs.actionText || '',
            },
        });
    }

    // StepItem
    for (const m of masked.matchAll(/<StepItem\b([^>]*)>([\s\S]*?)<\/StepItem>/g)) {
        const start = m.index!;
        const end = start + m[0].length;
        const openEnd = start + m[0].indexOf('>') + 1;
        const closeStart = end - '</StepItem>'.length;
        const origAttrs = body.slice(start + '<StepItem'.length, openEnd - 1);
        const origBody = body.slice(openEnd, closeStart);
        const attrs = parseStringAttrs(origAttrs);
        matches.push({
            id: nextId('step'),
            kind: 'step',
            start: offset + start,
            end: offset + end,
            indent: lineIndentAt(body, start),
            data: {
                kind: 'step',
                title: attrs.title || '',
                body: dedentBody(origBody),
            },
        });
    }

    // TabItem
    for (const m of masked.matchAll(/<TabItem\b([^>]*)>([\s\S]*?)<\/TabItem>/g)) {
        const start = m.index!;
        const end = start + m[0].length;
        const openEnd = start + m[0].indexOf('>') + 1;
        const closeStart = end - '</TabItem>'.length;
        const origAttrs = body.slice(start + '<TabItem'.length, openEnd - 1);
        const origBody = body.slice(openEnd, closeStart);
        const attrs = parseStringAttrs(origAttrs);
        matches.push({
            id: nextId('tab'),
            kind: 'tab',
            start: offset + start,
            end: offset + end,
            indent: lineIndentAt(body, start),
            data: {
                kind: 'tab',
                value: attrs.value || '',
                label: attrs.label || '',
                isDefault: /\bdefault\b/.test(origAttrs),
                body: dedentBody(origBody),
            },
        });
    }

    // Admonition
    for (const m of masked.matchAll(/^[ \t]*:::([a-zA-Z]+)(?:\[([^\]]*)\]|[ \t]+([^\r\n]*))?[ \t]*\r?\n([\s\S]*?)^[ \t]*:::[ \t]*$/gm)) {
        const rawType = m[1].toLowerCase();
        if (!ADMONITION_TYPES.has(rawType)) continue;
        const start = m.index!;
        const end = start + m[0].length;
        const origFull = body.slice(start, end);
        const firstNewline = origFull.indexOf('\n');
        const lastNewline = origFull.lastIndexOf('\n');
        const firstLine = origFull.slice(0, firstNewline).replace(/\r$/, '');
        const headMatch = firstLine.match(/^([ \t]*):::([a-zA-Z]+)(?:\[([^\]]*)\]|[ \t]+([^\r\n]*))?[ \t]*$/);
        const title = (headMatch?.[3] ?? headMatch?.[4] ?? '').trim();
        const innerBody = firstNewline >= 0 && lastNewline > firstNewline ? origFull.slice(firstNewline + 1, lastNewline) : '';
        matches.push({
            id: nextId('admonition'),
            kind: 'admonition',
            start: offset + start,
            end: offset + end,
            indent: headMatch?.[1] || '',
            data: {
                kind: 'admonition',
                type: rawType as AdmonitionData['type'],
                title,
                body: innerBody.replace(/\r$/, ''),
            },
        });
    }

    // Badge
    for (const m of masked.matchAll(/<Badge\b([^>]*)>([\s\S]*?)<\/Badge>/g)) {
        const start = m.index!;
        const end = start + m[0].length;
        const openEnd = start + m[0].indexOf('>') + 1;
        const closeStart = end - '</Badge>'.length;
        const origAttrs = body.slice(start + '<Badge'.length, openEnd - 1);
        const origText = body.slice(openEnd, closeStart).trim();
        const attrs = parseStringAttrs(origAttrs);
        const variant = BADGE_VARIANTS.has((attrs.variant || '').toLowerCase())
            ? (attrs.variant.toLowerCase() as BadgeData['variant'])
            : 'default';
        matches.push({
            id: nextId('badge'),
            kind: 'badge',
            start: offset + start,
            end: offset + end,
            indent: '',
            data: {
                kind: 'badge',
                variant,
                text: origText,
            },
        });
    }

    return matches;
}

export function serializeMdxComponent(data: MdxComponentData, indent = ''): string {
    const innerIndent = indent + '  ';
    if (data.kind === 'hero') {
        const lines = ['<DocHero'];
        if (data.badgeText.trim()) lines.push(`${innerIndent}badgeText="${escapeAttr(data.badgeText.trim())}"`);
        if (data.title.trim()) lines.push(`${innerIndent}title="${escapeAttr(data.title.trim())}"`);
        if (data.highlightText.trim()) lines.push(`${innerIndent}highlightText="${escapeAttr(data.highlightText.trim())}"`);
        if (data.subtitle.trim()) lines.push(`${innerIndent}subtitle="${escapeAttr(data.subtitle.trim())}"`);
        if (data.primaryText.trim() || data.primaryHref.trim()) {
            lines.push(`${innerIndent}primaryAction={{`);
            lines.push(`${innerIndent}  text: "${escapeAttr(data.primaryText.trim())}",`);
            lines.push(`${innerIndent}  href: "${escapeAttr(data.primaryHref.trim())}",`);
            lines.push(`${innerIndent}}}`);
        }
        if (data.secondaryText.trim() || data.secondaryHref.trim()) {
            lines.push(`${innerIndent}secondaryAction={{`);
            lines.push(`${innerIndent}  text: "${escapeAttr(data.secondaryText.trim())}",`);
            lines.push(`${innerIndent}  href: "${escapeAttr(data.secondaryHref.trim())}",`);
            lines.push(`${innerIndent}}}`);
        }
        lines.push(`${indent}/>`);
        return lines.join('\n');
    }

    if (data.kind === 'card') {
        const lines = ['<DocCard'];
        if (data.title.trim()) lines.push(`${innerIndent}title="${escapeAttr(data.title.trim())}"`);
        if (data.description.trim()) lines.push(`${innerIndent}description="${escapeAttr(data.description.trim())}"`);
        if (data.href.trim()) lines.push(`${innerIndent}href="${escapeAttr(data.href.trim())}"`);
        if (data.icon.trim()) lines.push(`${innerIndent}icon="${escapeAttr(data.icon.trim())}"`);
        if (data.badge.trim()) lines.push(`${innerIndent}badge="${escapeAttr(data.badge.trim())}"`);
        if (data.actionText.trim()) lines.push(`${innerIndent}actionText="${escapeAttr(data.actionText.trim())}"`);
        lines.push(`${indent}/>`);
        return lines.join('\n');
    }

    if (data.kind === 'step') {
        const body = indentBody(data.body, innerIndent);
        return `<StepItem title="${escapeAttr(data.title.trim())}">\n${body ? body + '\n' : ''}${indent}</StepItem>`;
    }

    if (data.kind === 'tab') {
        const value = data.value.trim() || 'tab';
        const attrs = [`value="${escapeAttr(value)}"`];
        if (data.label.trim()) attrs.push(`label="${escapeAttr(data.label.trim())}"`);
        if (data.isDefault) attrs.push('default');
        const body = indentBody(data.body, innerIndent);
        return `<TabItem ${attrs.join(' ')}>\n${body ? body + '\n' : ''}${indent}</TabItem>`;
    }

    if (data.kind === 'admonition') {
        const heading = data.title.trim() ? `${indent}:::${data.type}[${data.title.trim()}]` : `${indent}:::${data.type}`;
        const cleanBody = data.body.replace(/^\r?\n+/, '').replace(/\r?\n+$/, '');
        return `${heading}\n${cleanBody}\n${indent}:::`;
    }

    // badge
    const variantAttr = data.variant && data.variant !== 'default' ? ` variant="${data.variant}"` : '';
    return `<Badge${variantAttr}>${data.text.trim()}</Badge>`;
}

export function applyMdxComponentEdit(raw: string, match: MdxComponentMatch, updated: MdxComponentData): string {
    const replacement = serializeMdxComponent(updated, match.indent);
    return raw.slice(0, match.start) + replacement + raw.slice(match.end);
}

const SNIPPETS: Record<MdxSnippetKind, string> = {
    admonition: ':::tip[提示标题]\n在这里填写提示说明内容。\n:::',
    steps: [
        '<Steps>',
        '  <StepItem title="步骤一：填写标题">',
        '    在这里填写步骤说明。',
        '  </StepItem>',
        '  <StepItem title="步骤二：填写标题">',
        '    在这里填写步骤说明。',
        '  </StepItem>',
        '</Steps>',
    ].join('\n'),
    tabs: [
        '<Tabs>',
        '  <TabItem value="option1" label="选项一" default>',
        '    在这里填写选项一的内容。',
        '  </TabItem>',
        '  <TabItem value="option2" label="选项二">',
        '    在这里填写选项二的内容。',
        '  </TabItem>',
        '</Tabs>',
    ].join('\n'),
    card: [
        '<DocCardGroup cols={2}>',
        '  <DocCard',
        '    title="模块标题"',
        '    description="简要说明该模块的功能与适用场景"',
        '    href="/"',
        '    badge="推荐"',
        '    actionText="查看详情"',
        '  />',
        '</DocCardGroup>',
    ].join('\n'),
    badge: '<Badge variant="info">标签</Badge>',
};

function ensureTabsImports(raw: string): { text: string; addedLength: number } {
    const { header, body } = splitContent(raw);
    const masked = maskCodePreserveOffsets(body);
    const hasTabs = /^\s*import\s+Tabs\s+from\s+['"]@theme\/Tabs['"]/m.test(masked);
    const hasTabItem = /^\s*import\s+TabItem\s+from\s+['"]@theme\/TabItem['"]/m.test(masked);
    const missing: string[] = [];
    if (!hasTabs) missing.push("import Tabs from '@theme/Tabs';");
    if (!hasTabItem) missing.push("import TabItem from '@theme/TabItem';");
    if (!missing.length) return { text: raw, addedLength: 0 };
    const prefix = header ? header + '\n' : '';
    const block = missing.join('\n') + '\n\n';
    const trimmedBody = body.replace(/^\r?\n+/, '');
    const next = prefix + block + trimmedBody;
    return { text: next, addedLength: next.length - raw.length };
}

export function insertMdxSnippet(
    raw: string,
    cursorStart: number,
    cursorEnd: number,
    kind: MdxSnippetKind,
): { text: string; cursor: number } {
    const snippet = SNIPPETS[kind];
    const isInline = kind === 'badge';
    const safeStart = Math.max(0, Math.min(cursorStart, raw.length));
    const safeEnd = Math.max(safeStart, Math.min(cursorEnd, raw.length));
    const before = raw.slice(0, safeStart);
    const after = raw.slice(safeEnd);
    const lead = isInline ? '' : before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
    const trail = isInline ? '' : after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';
    let next = before + lead + snippet + trail + after;
    let cursor = safeStart + lead.length + snippet.length;
    if (kind === 'tabs') {
        const imported = ensureTabsImports(next);
        next = imported.text;
        cursor += imported.addedLength;
    }
    return { text: next, cursor };
}
