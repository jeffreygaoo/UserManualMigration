import DOMPurify from 'dompurify';
import { renderMdxPreviewHtml, type MdxPreviewOptions } from './mdxPreview';
export function splitContent(text: string) { const m = text.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/); return { header: m?.[0] || '', body: m ? text.slice(m[0].length) : text }; }
export function isComplex(text: string) { const body = splitContent(text).body.replace(/```[\s\S]*?```|`[^`\n]*`/g, '').replace(/\{\{[A-Za-z_][A-Za-z0-9_]*\}\}/g, ''); return /^(?:import|export)\s|<[A-Za-z][\w.]*\b|^\s*:::|\{[^\n]*\}|!\[[^\]]*\]\[|^\s*\[[^\]]+\]:/m.test(body); }
export function resourceFor(file: string, url: string, base = '/') {
    if (/^(?:[a-z]+:|\/\/)/i.test(url))
        return null;
    let value: string;
    try {
        value = decodeURIComponent(url.split(/[?#]/)[0]);
    }
    catch {
        return null;
    }
    if (base !== '/' && value.startsWith(base.replace(/\/$/, '') + '/'))
        value = value.slice(base.replace(/\/$/, '').length);
    if (value.startsWith('@site/'))
        return value.slice(6);
    if (value.startsWith('/'))
        return 'static/' + value.slice(1);
    const parts = file.split('/').slice(0, -1);
    for (const part of value.split('/')) {
        if (part === '..')
            parts.pop();
        else if (part !== '.' && part)
            parts.push(part);
    }
    return parts.join('/');
}
export function safeHtml(text: string, file: string, images: Record<string, string>, base = '/', options?: MdxPreviewOptions) {
    const html = renderMdxPreviewHtml(splitContent(text).body, options);
    const purifier = DOMPurify(window);
    purifier.addHook('afterSanitizeAttributes', node => {
        if (node.tagName === 'IMG') {
            const original = node.getAttribute('src') || '';
            const key = resourceFor(file, original, base);
            const src = key ? images[key] : null;
            if(key)node.setAttribute('data-image-resource',key);
            node.removeAttribute('srcset');
            if (src?.startsWith('blob:'))
                node.setAttribute('src', src);
            else {
                node.removeAttribute('src');
                node.setAttribute('alt', (node.getAttribute('alt') || '图片') + '（未加载或不在项目资源中）');
            }
        }
        if (node.tagName === 'A') {
            const href = node.getAttribute('href') || '';
            if (!/^(https?:|mailto:)/i.test(href)) {
                node.removeAttribute('href');
                if (href && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\\)/i.test(href)) { node.setAttribute('data-manual-href',href);node.setAttribute('role','button');node.setAttribute('tabindex','0'); }
            }
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener noreferrer');
        }
    });
    return purifier.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'video', 'audio', 'source'], FORBID_ATTR: ['style', 'srcset'] });
}
export function labelModule(name: string) { return name === '__root__' ? '概览' : name.replace(/^\d+-/, ''); }
export const stateNames: Record<string, string> = { inherited: '沿用标准', overridden: '已定制', added: '新增', removed: '已移除', queued: '排队中', running: '生成中', succeeded: '已完成', partial_success: '部分成功', failed: '生成失败', deleted: '已删除', expired: '已过期' };
