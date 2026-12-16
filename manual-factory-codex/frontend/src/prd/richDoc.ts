import type { RichDoc } from './types';

function hasSubstantiveNode(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    const obj = node as Record<string, unknown>;
    if (obj.type === 'image' || obj.type === 'table') return true;
    if (typeof obj.text === 'string' && obj.text.trim().length > 0) return true;
    return Array.isArray(obj.content) && obj.content.some(hasSubstantiveNode);
}

export function hasSubstantiveRichContent(doc?: RichDoc | null): boolean {
    return Array.isArray(doc?.content) && doc.content.some(hasSubstantiveNode);
}
