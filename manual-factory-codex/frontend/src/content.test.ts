// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { isComplex, resourceFor, safeHtml, splitContent } from './content';
describe('safe content handling', () => {
    it('marks internal references for controlled navigation without browser hrefs',()=>{
        const html=safeHtml('[内链](/pricing#detail) [bad](javascript:alert(1))','docs/a.md',{});
        expect(html).toContain('data-manual-href="/pricing#detail"');
        expect(html).not.toMatch(/\shref=/);expect(html).not.toContain('javascript:');
    });
    it('keeps nested frontmatter verbatim', () => { const text = '---\ntitle: Example\nlast_update:\n  date: 2026-11-05\n---\n## Body'; expect(splitContent(text).header + splitContent(text).body).toBe(text); });
    it('keeps plain Markdown editable', () => { expect(isComplex('# Text\n\n**Bold** {{PLATFORM}}\n\n```js\nconst x={};\n```')).toBe(false); });
    it('protects custom MDX and HTML', () => { for (const text of ['<DemoWidget/>', 'import X from "x";', ':::note\nInfo\n:::', '{someFunction()}', '<img src="x"/>'])
        expect(isComplex(text)).toBe(true); });
    it('protects reference-style images', () => { expect(isComplex('![Picture][ref]\n\n[ref]: ./screen.png')).toBe(true); });
    it('resolves project image routes', () => { expect(resourceFor('docs/a/b.md', '/help/img/screen.png', '/help/')).toBe('static/img/screen.png'); expect(resourceFor('docs/a/b.md', '../images/a.png')).toBe('docs/images/a.png'); });
    it('does not fetch remote resources', () => { expect(resourceFor('docs/a.md', 'https://example.invalid/a.png')).toBeNull(); const html = safeHtml('![External](https://example.invalid/a.png)', 'docs/a.md', {}); expect(html).not.toContain('src='); });
    it('removes active markup and javascript URLs', () => { const html = safeHtml('<script>window.x=1</script><iframe src="https://example.invalid"></iframe><a href="javascript:alert(1)" onclick="alert(1)">test</a>', 'docs/a.md', {}); expect(html).not.toContain('<script'); expect(html).not.toContain('iframe'); expect(html).not.toContain('javascript:'); expect(html).not.toContain('onclick'); });
    it('permits only authenticated blob image previews', () => { const html = safeHtml('![Screen](/img/s.png)', 'docs/a.md', { 'static/img/s.png': 'blob:trusted-preview' }); expect(html).toContain('src="blob:trusted-preview"'); });
    it('rejects untrusted cached image URLs', () => { expect(safeHtml('![Screen](/img/s.png)', 'docs/a.md', { 'static/img/s.png': 'https://example.invalid/tracker' })).not.toContain('src='); });
});
