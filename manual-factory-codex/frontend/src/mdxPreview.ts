import { marked } from 'marked';

const ADMONITION_LABELS: Record<string, string> = {
    note: '备注',
    tip: '提示',
    info: '说明',
    warning: '警告',
    caution: '注意',
    danger: '危险',
};

const ADMONITION_TYPES = new Set(Object.keys(ADMONITION_LABELS));
const BADGE_VARIANTS = new Set(['default', 'info', 'success', 'warning', 'danger', 'primary']);

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function dedent(text: string): string {
    const lines = text.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '').split(/\r?\n/);
    const nonCodeIndents: number[] = [];
    const allIndents: number[] = [];
    let fence: string | null = null;
    for (const line of lines) {
        const fenceMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
        if (fenceMatch) {
            const marker = fenceMatch[1][0];
            if (!fence) fence = marker;
            else if (fence === marker && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(line)) fence = null;
            allIndents.push((line.match(/^[ \t]*/) || [''])[0].length);
            continue;
        }
        if (line.trim().length > 0) {
            const indent = (line.match(/^[ \t]*/) || [''])[0].length;
            allIndents.push(indent);
            if (!fence) nonCodeIndents.push(indent);
        }
    }
    const candidates = nonCodeIndents.length ? nonCodeIndents : allIndents;
    const minIndent = candidates.length ? Math.min(...candidates) : 0;
    if (!minIndent) return lines.join('\n');
    const strip = new RegExp(`^[ \\t]{0,${minIndent}}`);
    let activeFence: { marker: string; stripFence: boolean } | null = null;
    return lines
        .map(line => {
            const fenceMatch = line.match(/^([ \t]*)(`{3,}|~{3,})/);
            if (fenceMatch) {
                const marker = fenceMatch[2][0];
                if (!activeFence) {
                    const stripFence = fenceMatch[1].length >= minIndent;
                    activeFence = { marker, stripFence };
                    return stripFence ? line.replace(strip, '') : line;
                }
                if (activeFence.marker === marker && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(line)) {
                    const stripFence = activeFence.stripFence;
                    activeFence = null;
                    return stripFence ? line.replace(strip, '') : line;
                }
            }
            if (activeFence) return activeFence.stripFence ? line.replace(strip, '') : line;
            return line.replace(strip, '');
        })
        .join('\n');
}

function parseStringAttrs(attrText: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const match of attrText.matchAll(/([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        result[match[1]] = match[2] ?? match[3] ?? '';
    }
    return result;
}

function parseNumericAttr(attrText: string, name: string): number | null {
    const match = attrText.match(new RegExp(`\\b${name}\\s*=\\s*\\{\\s*(\\d+)\\s*\\}`));
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
}

function parseActionAttr(attrText: string, name: string): { text: string; href: string } | null {
    const match = attrText.match(new RegExp(`\\b${name}\\s*=\\s*\\{\\{([\\s\\S]*?)\\}\\}`));
    if (!match) return null;
    const body = match[1];
    const textMatch = body.match(/\btext\s*:\s*(?:"([^"]*)"|'([^']*)')/);
    const hrefMatch = body.match(/\bhref\s*:\s*(?:"([^"]*)"|'([^']*)')/);
    const text = textMatch?.[1] ?? textMatch?.[2] ?? '';
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? '';
    if (!text && !href) return null;
    return { text: text || href, href };
}

function makeMarker(prefix: string, body: string): string {
    let token = `MFPREVIEW${prefix}TOKEN`;
    while (body.includes(token)) token += 'X';
    return token;
}

export interface MdxPreviewOptions {
    interactiveEdit?: boolean;
}

/**
 * Converts Docusaurus-flavored Markdown/MDX into static HTML suitable for
 * DOMPurify sanitization. Preserves fenced/inline code verbatim and never
 * executes JavaScript or React components.
 */
export function renderMdxPreviewHtml(markdownBody: string, options?: MdxPreviewOptions): string {
    const interactive = options?.interactiveEdit === true;
    const editCounters = { hero: 0, card: 0, step: 0, tab: 0, admonition: 0, badge: 0 };
    const editAttr = (kind: keyof typeof editCounters): string =>
        interactive ? ` data-mdx-edit-id="${kind}-${editCounters[kind]++}"` : '';

    const codeTokens: string[] = [];
    const htmlBlocks: string[] = [];
    const codeMarker = makeMarker('CODE', markdownBody);
    const blockMarker = makeMarker('BLOCK', markdownBody);

    const stashCode = (raw: string): string => {
        const index = codeTokens.push(raw) - 1;
        return `${codeMarker}${index}END`;
    };

    const restoreCode = (input: string): string => {
        return input.replace(new RegExp(`${codeMarker}(\\d+)END`, 'g'), (_, idx) => codeTokens[Number(idx)] ?? '');
    };

    const stashBlock = (html: string): string => {
        const index = htmlBlocks.push(html) - 1;
        return `\n\n${blockMarker}${index}END\n\n`;
    };

    const renderInnerMarkdown = (inner: string): string => {
        const clean = dedent(restoreCode(inner));
        if (!clean.trim()) return '';
        // Nested components render statically; editing is handled through the parent container modal.
        return renderMdxPreviewHtml(clean, { interactiveEdit: false });
    };

    let text = markdownBody;

    // 1. Protect fenced code blocks and inline code spans before any MDX transforms.
    text = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\r?\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, match => `\n${stashCode(match)}\n`);
    text = text.replace(/(`+)([^\n]*?)\1(?!`)/g, match => stashCode(match));

    // 2. Strip top-level ESM import/export statements and JSX comments.
    text = text.replace(/^[ \t]*import\s[\s\S]*?from\s+['"][^'"]+['"]\s*;?[ \t]*$/gm, '');
    text = text.replace(/^[ \t]*import\s+['"][^'"]+['"]\s*;?[ \t]*$/gm, '');
    text = text.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

    // 3. Transform <DocFeedback ... /> into a subtle static preview note.
    text = text.replace(/<DocFeedback\b[^>]*\/>/g, () =>
        stashBlock('<div class="mdx-placeholder">页面反馈组件（仅在线站点可用，预览不执行交互）</div>'),
    );

    // 4. Transform <DocHero ... /> into a static hero card with navigable action links.
    text = text.replace(/<DocHero\b([\s\S]*?)\/>/g, (_, attrText: string) => {
        const attrs = parseStringAttrs(attrText);
        const primary = parseActionAttr(attrText, 'primaryAction');
        const secondary = parseActionAttr(attrText, 'secondaryAction');
        const parts: string[] = [];
        if (attrs.badgeText) parts.push(`<span class="mdx-hero-badge">${escapeHtml(attrs.badgeText)}</span>`);
        if (attrs.title || attrs.highlightText) {
            const titleText = attrs.title ? escapeHtml(attrs.title) : '';
            const highlight = attrs.highlightText ? ` <span class="mdx-hero-highlight">${escapeHtml(attrs.highlightText)}</span>` : '';
            parts.push(`<h2 class="mdx-hero-title">${titleText}${highlight}</h2>`);
        }
        if (attrs.subtitle) parts.push(`<p class="mdx-hero-subtitle">${escapeHtml(attrs.subtitle)}</p>`);
        const actions: string[] = [];
        if (primary) {
            actions.push(
                primary.href
                    ? `<a class="mdx-hero-action mdx-hero-action-primary" href="${escapeHtml(primary.href)}">${escapeHtml(primary.text)}</a>`
                    : `<span class="mdx-hero-action mdx-hero-action-primary">${escapeHtml(primary.text)}</span>`,
            );
        }
        if (secondary) {
            actions.push(
                secondary.href
                    ? `<a class="mdx-hero-action" href="${escapeHtml(secondary.href)}">${escapeHtml(secondary.text)}</a>`
                    : `<span class="mdx-hero-action">${escapeHtml(secondary.text)}</span>`,
            );
        }
        if (actions.length) parts.push(`<div class="mdx-hero-actions">${actions.join('')}</div>`);
        return stashBlock(`<section class="mdx-hero"${editAttr('hero')}>${parts.join('')}</section>`);
    });

    // 5. Transform <DocCardGroup> and <DocCard ... /> into a responsive card grid (single pass preserves order).
    const renderCard = (attrText: string): string => {
        const attrs = parseStringAttrs(attrText);
        const badge = attrs.badge ? `<span class="mdx-card-badge">${escapeHtml(attrs.badge)}</span>` : '';
        const title = attrs.title ? `<div class="mdx-card-title">${escapeHtml(attrs.title)}</div>` : '';
        const desc = attrs.description ? `<p class="mdx-card-desc">${escapeHtml(attrs.description)}</p>` : '';
        const actionLabel = attrs.actionText || '查看详情';
        const action = attrs.href
            ? `<a class="mdx-card-link" href="${escapeHtml(attrs.href)}">${escapeHtml(actionLabel)} →</a>`
            : '';
        return `<article class="mdx-card"${editAttr('card')}>${badge}${title}${desc}${action}</article>`;
    };

    text = text.replace(
        /<DocCardGroup\b([^>]*)>([\s\S]*?)<\/DocCardGroup>|<DocCard\b([\s\S]*?)\/>/g,
        (_, groupAttrs: string | undefined, inner: string | undefined, standaloneAttrs: string | undefined) => {
            if (standaloneAttrs !== undefined) {
                return stashBlock(`<div class="mdx-card-grid" data-cols="1">${renderCard(standaloneAttrs)}</div>`);
            }
            const cols = Math.min(4, Math.max(1, parseNumericAttr(groupAttrs || '', 'cols') ?? 3));
            const cards = [...(inner || '').matchAll(/<DocCard\b([\s\S]*?)\/>/g)].map(m => renderCard(m[1]));
            if (!cards.length) return '';
            return stashBlock(`<div class="mdx-card-grid" data-cols="${cols}">${cards.join('')}</div>`);
        },
    );

    // 6. Transform <Steps> / <StepItem title="..."> into numbered static steps.
    const renderStepItem = (attrText: string, inner: string, stepNumber: number): string => {
        const attrs = parseStringAttrs(attrText);
        const title = attrs.title || `步骤 ${stepNumber}`;
        const bodyHtml = renderInnerMarkdown(inner);
        return `<div class="mdx-step"${editAttr('step')}><div class="mdx-step-header"><span class="mdx-step-num">${stepNumber}</span><span class="mdx-step-title">${escapeHtml(title)}</span></div><div class="mdx-step-body">${bodyHtml}</div></div>`;
    };

    text = text.replace(/<Steps\b[^>]*>([\s\S]*?)<\/Steps>/g, (_, inner: string) => {
        let index = 0;
        const items = [...inner.matchAll(/<StepItem\b([^>]*)>([\s\S]*?)<\/StepItem>/g)].map(m => {
            index += 1;
            return renderStepItem(m[1], m[2], index);
        });
        if (!items.length) return renderInnerMarkdown(inner);
        return stashBlock(`<div class="mdx-steps">${items.join('')}</div>`);
    });
    text = text.replace(/<StepItem\b([^>]*)>([\s\S]*?)<\/StepItem>/g, (_, attrText: string, inner: string) =>
        stashBlock(`<div class="mdx-steps">${renderStepItem(attrText, inner, 1)}</div>`),
    );

    // 7. Transform <Tabs> / <TabItem value="..." label="..." default> into static stacked panels.
    const renderTabItem = (attrText: string, inner: string): string => {
        const attrs = parseStringAttrs(attrText);
        const label = attrs.label || attrs.value || '选项';
        const isDefault = /\bdefault\b/.test(attrText);
        const defaultBadge = isDefault ? '<span class="mdx-tab-default">默认</span>' : '';
        const bodyHtml = renderInnerMarkdown(inner);
        return `<section class="mdx-tab-panel"${editAttr('tab')}><header class="mdx-tab-header"><span>${escapeHtml(label)}</span>${defaultBadge}</header><div class="mdx-tab-body">${bodyHtml}</div></section>`;
    };

    text = text.replace(/<Tabs\b[^>]*>([\s\S]*?)<\/Tabs>/g, (_, inner: string) => {
        const panels = [...inner.matchAll(/<TabItem\b([^>]*)>([\s\S]*?)<\/TabItem>/g)].map(m => renderTabItem(m[1], m[2]));
        if (!panels.length) return renderInnerMarkdown(inner);
        return stashBlock(`<div class="mdx-tabs">${panels.join('')}</div>`);
    });
    text = text.replace(/<TabItem\b([^>]*)>([\s\S]*?)<\/TabItem>/g, (_, attrText: string, inner: string) =>
        stashBlock(`<div class="mdx-tabs">${renderTabItem(attrText, inner)}</div>`),
    );

    // 8. Transform Docusaurus Admonitions (:::tip[title] ... ::: or :::warning ... :::).
    text = text.replace(
        /^[ \t]*:::([a-zA-Z]+)(?:\[([^\]]*)\]|[ \t]+([^\r\n]*))?[ \t]*\r?\n([\s\S]*?)^[ \t]*:::[ \t]*$/gm,
        (fullMatch: string, rawType: string, bracketTitle: string | undefined, spaceTitle: string | undefined, inner: string) => {
            const type = rawType.toLowerCase();
            if (!ADMONITION_TYPES.has(type)) return fullMatch;
            const title = (bracketTitle ?? spaceTitle ?? '').trim() || ADMONITION_LABELS[type];
            const bodyHtml = renderInnerMarkdown(inner);
            return stashBlock(
                `<aside class="mdx-admonition mdx-admonition-${type}"${editAttr('admonition')}><div class="mdx-admonition-title">${escapeHtml(title)}</div><div class="mdx-admonition-body">${bodyHtml}</div></aside>`,
            );
        },
    );

    // 9. Transform inline <Badge variant="...">text</Badge> (preserves table/list cells).
    text = text.replace(/<Badge\b([^>]*)>([\s\S]*?)<\/Badge>/g, (_, attrText: string, inner: string) => {
        const attrs = parseStringAttrs(attrText);
        const variant = BADGE_VARIANTS.has((attrs.variant || '').toLowerCase()) ? attrs.variant.toLowerCase() : 'default';
        return `<span class="mdx-badge mdx-badge-${variant}"${editAttr('badge')}>${escapeHtml(inner.trim())}</span>`;
    });

    // 10. Transform explicit Docusaurus heading anchors: "#### 标题 {#custom-id}".
    text = text.replace(/^(#{1,6})[ \t]+(.+?)[ \t]+\{#([A-Za-z0-9_\u0080-\uffff-]+)\}[ \t]*$/gm, (_, hashes: string, headingText: string, id: string) => {
        const level = hashes.length;
        const inlineHtml = marked.parseInline(restoreCode(headingText.trim()), { async: false }) as string;
        return stashBlock(`<h${level} id="${escapeHtml(id)}">${inlineHtml}</h${level}>`);
    });

    // 11. Restore code tokens, parse remaining Markdown, then inject stashed HTML blocks.
    text = restoreCode(text);
    let html = marked.parse(text, { async: false, gfm: true }) as string;
    html = html.replace(new RegExp(`(?:<p>\\s*)?${blockMarker}(\\d+)END(?:\\s*</p>)?`, 'g'), (_, idx) => htmlBlocks[Number(idx)] ?? '');
    return html;
}
