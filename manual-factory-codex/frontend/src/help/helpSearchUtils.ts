import type { HelpArticle, HelpRole, HelpBlock } from './helpTypes';

export type HelpSearchResult = {
    article: HelpArticle;
    score: number;
    snippet: string;
};

export function normalizeHelpText(text: string): string {
    return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function blockText(blocks: HelpBlock[]): string {
    return blocks.map(block => {
        switch (block.type) {
            case 'heading': return block.text;
            case 'paragraph': return block.text;
            case 'steps':
            case 'list': return block.items.join(' ');
            case 'note':
            case 'warning': return [block.title, block.text].filter(Boolean).join(' ');
        }
    }).join(' ');
}

function countOccurrences(haystack: string, needle: string): number {
    if (!needle) return 0;
    let count = 0, at = haystack.indexOf(needle);
    while (at !== -1) {
        count += 1;
        at = haystack.indexOf(needle, at + needle.length);
    }
    return count;
}

function buildSnippet(article: HelpArticle, tokens: string[]): string {
    const text = [article.summary, blockText(article.content)].join(' ');
    const normalized = normalizeHelpText(text);
    for (const token of tokens) {
        const at = normalized.indexOf(token);
        if (at !== -1) {
            const start = Math.max(0, at - 30);
            const end = Math.min(text.length, at + token.length + 50);
            return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
        }
    }
    return article.summary;
}

const CJK = /[\u4e00-\u9fff]/;

function bigrams(token: string): string[] {
    const grams: string[] = [];
    for (let i = 0; i < token.length - 1; i++) grams.push(token.slice(i, i + 2));
    return grams;
}

export function searchHelp(articles: HelpArticle[], query: string, role?: HelpRole): HelpSearchResult[] {
    const normalizedQuery = normalizeHelpText(query);
    if (!normalizedQuery) return [];
    const tokens = normalizedQuery.split(' ').filter(Boolean);
    const results: HelpSearchResult[] = [];
    for (const article of articles) {
        const title = normalizeHelpText(article.title);
        const keywords = normalizeHelpText(article.keywords.join(' '));
        const summary = normalizeHelpText(article.summary);
        const body = normalizeHelpText(blockText(article.content));
        const combined = `${title} ${keywords} ${summary} ${body}`;
        let score = 0, matched = true;
        for (const token of tokens) {
            const inTitle = countOccurrences(title, token);
            const inKeywords = countOccurrences(keywords, token);
            const inSummary = countOccurrences(summary, token);
            const inBody = countOccurrences(body, token);
            if (inTitle || inKeywords || inSummary || inBody) {
                score += inTitle * 8 + inKeywords * 5 + inSummary * 3 + inBody * 1;
                continue;
            }
            if (CJK.test(token) && token.length >= 2) {
                const grams = bigrams(token);
                const hits = grams.filter(gram => combined.includes(gram)).length;
                if (hits / grams.length >= 0.5) {
                    score += (hits / grams.length) * 6;
                    continue;
                }
            }
            matched = false;
            break;
        }
        if (!matched) continue;
        if (normalizedQuery.length > 1 && title.includes(normalizedQuery)) score += 4;
        if (normalizedQuery.length > 1 && body.includes(normalizedQuery)) score += 2;
        if (role && article.roles.includes(role)) score += 1;
        results.push({ article, score, snippet: buildSnippet(article, tokens) });
    }
    return results.sort((a, b) => b.score - a.score
        || (role && b.article.roles.includes(role) ? 1 : 0) - (role && a.article.roles.includes(role) ? 1 : 0)
        || b.article.updatedAt.localeCompare(a.article.updatedAt)
        || a.article.title.localeCompare(b.article.title, 'zh-Hans-CN'));
}
