// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { safeHtml } from './content';
import { applyMdxComponentEdit, insertMdxSnippet, scanMdxComponents } from './mdxEdit';

describe('MDX component editing (Option A)', () => {
    it('scans DocHero and DocCard components with exact offsets matching preview edit IDs', () => {
        const raw = `---
title: 首页
slug: /
---

import { DocHero, DocCard, DocCardGroup } from '@site/src/components';

<DocHero
  badgeText="旧徽章"
  title="欢迎使用"
  highlightText="旧平台"
  subtitle="旧简介"
  primaryAction={{
    text: "快速开始",
    href: "/4001/4105",
  }}
/>

<DocCardGroup cols={3}>
  <DocCard
    title="卡片一"
    description="说明一"
    href="/1001"
    badge="最新"
    actionText="查看"
  />
  <DocCard
    title="卡片二"
    description="说明二"
    href="/2001"
  />
</DocCardGroup>
`;
        const matches = scanMdxComponents(raw);
        expect(matches.map(m => m.id)).toEqual(['hero-0', 'card-0', 'card-1']);

        // Verify preview emits the exact same data-mdx-edit-id values
        const html = safeHtml(raw, 'docs/00-intro.md', {}, '/', { interactiveEdit: true });
        expect(html).toContain('data-mdx-edit-id="hero-0"');
        expect(html).toContain('data-mdx-edit-id="card-0"');
        expect(html).toContain('data-mdx-edit-id="card-1"');

        // Edit card-0 without touching frontmatter, import, hero, or card-1
        const card0 = matches.find(m => m.id === 'card-0')!;
        expect(card0.data.kind).toBe('card');
        if (card0.data.kind === 'card') {
            const updated = applyMdxComponentEdit(raw, card0, {
                ...card0.data,
                title: '客户专属模块',
                href: '/custom/module',
            });
            expect(updated).toContain('title="客户专属模块"');
            expect(updated).toContain('href="/custom/module"');
            // Unchanged surrounding text stays byte-for-byte identical
            expect(updated).toContain('badgeText="旧徽章"');
            expect(updated).toContain('title="卡片二"');
            expect(updated.startsWith('---\ntitle: 首页\nslug: /\n---\n')).toBe(true);
        }
    });

    it('edits StepItem, TabItem, Admonition, and Badge cleanly while ignoring fenced code blocks', () => {
        const raw = `---
title: FAQ
---

:::tip[前置检查]
原始提示内容。
:::

<Steps>
  <StepItem title="步骤一">
    步骤说明。
  </StepItem>
</Steps>

<Tabs>
  <TabItem value="py" label="Python" default>
    \`\`\`python
    # <Badge variant="danger">不要扫描代码块里的组件</Badge>
    print(1)
    \`\`\`
  </TabItem>
</Tabs>

状态：<Badge variant="warning">旧状态</Badge>
`;
        const matches = scanMdxComponents(raw);
        expect(matches.map(m => m.id)).toEqual(['step-0', 'tab-0', 'admonition-0', 'badge-0']);

        const adm = matches.find(m => m.id === 'admonition-0')!;
        const afterAdm = applyMdxComponentEdit(raw, adm, {
            kind: 'admonition',
            type: 'warning',
            title: '重要提醒',
            body: '更新后的警告内容。',
        });
        expect(afterAdm).toContain(':::warning[重要提醒]\n更新后的警告内容。\n:::');
        expect(afterAdm).toContain('<Badge variant="warning">旧状态</Badge>');

        const badge = scanMdxComponents(afterAdm).find(m => m.id === 'badge-0')!;
        const afterBadge = applyMdxComponentEdit(afterAdm, badge, {
            kind: 'badge',
            variant: 'success',
            text: '已上线',
        });
        expect(afterBadge).toContain('<Badge variant="success">已上线</Badge>');
        expect(afterBadge).toContain('# <Badge variant="danger">不要扫描代码块里的组件</Badge>');
    });

    it('inserts Tabs snippet and automatically adds missing @theme/Tabs imports after frontmatter', () => {
        const raw = '---\ntitle: 示例\n---\n\n正文段落。';
        const { text } = insertMdxSnippet(raw, raw.length, raw.length, 'tabs');
        expect(text).toContain("import Tabs from '@theme/Tabs';");
        expect(text).toContain("import TabItem from '@theme/TabItem';");
        expect(text).toContain('<Tabs>');
        expect(text.startsWith('---\ntitle: 示例\n---\n')).toBe(true);

        // Inserting a second Tabs snippet must NOT duplicate imports
        const second = insertMdxSnippet(text, text.length, text.length, 'tabs');
        expect(second.text.match(/import Tabs from '@theme\/Tabs';/g)?.length).toBe(1);
    });

    it('does not emit data-mdx-edit-id in normal non-interactive preview mode', () => {
        const raw = ':::tip[提示]\n内容\n:::';
        const normalHtml = safeHtml(raw, 'docs/a.md', {});
        expect(normalHtml).not.toContain('data-mdx-edit-id');
    });
});
