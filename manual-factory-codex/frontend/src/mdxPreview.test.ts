// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { safeHtml } from './content';

describe('MDX static preview rendering', () => {
    it('strips top-level imports and JSX comments but preserves code block imports', () => {
        const md = [
            'import Tabs from \'@theme/Tabs\';',
            'import { DocHero, DocCard } from "@site/src/components";',
            '{/* internal editor note */}',
            '',
            '正文内容。',
            '',
            '```python',
            'import os',
            'from openai import OpenAI',
            '```',
        ].join('\n');
        const html = safeHtml(md, 'docs/a.md', {});
        expect(html).not.toContain('@theme/Tabs');
        expect(html).not.toContain('@site/src/components');
        expect(html).not.toContain('internal editor note');
        expect(html).toContain('正文内容');
        expect(html).toContain('import os');
        expect(html).toContain('from openai import OpenAI');
    });

    it('renders DocHero with static content and controlled internal action links', () => {
        const md = `
<DocHero
  badgeText="BitaHub 帮助中心"
  title="欢迎使用"
  highlightText="BitaHub 文档中心"
  subtitle="GPU 算力租赁与 AI 开发者服务平台"
  primaryAction={{
    text: "开发机快速入门",
    href: "/4001/4105",
  }}
  secondaryAction={{
    text: "外部主页",
    href: "https://example.com/docs",
  }}
/>`;
        const html = safeHtml(md, 'docs/00-intro.md', {});
        expect(html).toContain('mdx-hero');
        expect(html).toContain('BitaHub 帮助中心');
        expect(html).toContain('欢迎使用');
        expect(html).toContain('BitaHub 文档中心');
        expect(html).toContain('GPU 算力租赁与 AI 开发者服务平台');
        expect(html).toContain('data-manual-href="/4001/4105"');
        expect(html).toContain('开发机快速入门');
        expect(html).toContain('href="https://example.com/docs"');
        expect(html).toContain('target="_blank"');
    });

    it('renders DocCardGroup and DocCard items with column count and navigable links', () => {
        const md = `
<DocCardGroup cols={3}>
  <DocCard
    title="产品动态"
    description="了解最新版本特性"
    href="/1001"
    icon="rocket"
    badge="最新发布"
    actionText="查看更新"
  />
  <DocCard
    title="充值与计费"
    description="套餐定价与计费说明"
    href="/2001/2103"
  />
</DocCardGroup>`;
        const html = safeHtml(md, 'docs/00-intro.md', {});
        expect(html).toContain('data-cols="3"');
        expect(html).toContain('产品动态');
        expect(html).toContain('最新发布');
        expect(html).toContain('了解最新版本特性');
        expect(html).toContain('data-manual-href="/1001"');
        expect(html).toContain('查看更新');
        expect(html).toContain('data-manual-href="/2001/2103"');
        expect(html).toContain('查看详情');
    });

    it('renders Steps and StepItem with step numbers and inner markdown code blocks', () => {
        const md = `
<Steps>
  <StepItem title="步骤一：安装工具">
    执行以下命令：

\`\`\`python
with open(src) as f:
    data = f.read()
\`\`\`
  </StepItem>
  <StepItem title="步骤二：验证状态">
    检查 **GPU 状态**。
  </StepItem>
</Steps>`;
        const html = safeHtml(md, 'docs/faq.md', {});
        expect(html).toContain('mdx-steps');
        expect(html).toContain('>1<');
        expect(html).toContain('步骤一：安装工具');
        expect(html).toContain('<p>执行以下命令：</p>');
        expect(html).toContain('    data = f.read()');
        expect(html).toContain('>2<');
        expect(html).toContain('步骤二：验证状态');
        expect(html).toContain('<strong>GPU 状态</strong>');
    });

    it('renders Tabs and TabItem as stacked labeled panels and keeps code imports intact', () => {
        const md = `
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

<Tabs>
  <TabItem value="python" label="Python (OpenAI SDK)" default>
    \`\`\`python
    import os
    print(os.name)
    \`\`\`
  </TabItem>
  <TabItem value="windows" label="Windows (PowerShell)">
    运行 \`Get-Date\`。
  </TabItem>
</Tabs>`;
        const html = safeHtml(md, 'docs/api.md', {});
        expect(html).toContain('mdx-tabs');
        expect(html).toContain('Python (OpenAI SDK)');
        expect(html).toContain('默认');
        expect(html).toContain('import os');
        expect(html).toContain('Windows (PowerShell)');
        expect(html).toContain('<code>Get-Date</code>');
        expect(html).not.toContain('@theme/Tabs');
    });

    it('renders Docusaurus admonitions with custom and default titles, skipping fenced code', () => {
        const md = `
:::tip[前置检查]
请先确认 **GPU 驱动** 已安装。
:::

:::warning
操作不可撤销。
:::

\`\`\`md
:::info[示例]
不应被转换
:::
\`\`\`
`;
        const html = safeHtml(md, 'docs/faq.md', {});
        expect(html).toContain('mdx-admonition-tip');
        expect(html).toContain('前置检查');
        expect(html).toContain('<strong>GPU 驱动</strong>');
        expect(html).toContain('mdx-admonition-warning');
        expect(html).toContain('警告');
        expect(html).toContain('操作不可撤销');
        expect(html).toContain(':::info[示例]');
    });

    it('renders inline Badge inside tables and lists, plus DocFeedback placeholder', () => {
        const md = `
| 功能 | 状态 |
| --- | --- |
| 文件上传 | <Badge variant="success">已支持</Badge> |
| 文件下载 | <Badge variant="warning">不支持</Badge> |

- <Badge variant="danger">重要</Badge> 保留说明

<DocFeedback docId="/6001/6122" />
`;
        const html = safeHtml(md, 'docs/faq.md', {});
        expect(html).toContain('<table>');
        expect(html).toContain('mdx-badge-success');
        expect(html).toContain('已支持');
        expect(html).toContain('mdx-badge-warning');
        expect(html).toContain('不支持');
        expect(html).toContain('mdx-badge-danger');
        expect(html).toContain('页面反馈组件');
    });

    it('preserves explicit Docusaurus heading anchors without leaking {#id} text', () => {
        const md = '#### 镜像来源为个人空间镜像 {#jingxiangcangku}\n\n正文段落。';
        const html = safeHtml(md, 'docs/image.md', {});
        expect(html).toContain('<h4 id="jingxiangcangku">镜像来源为个人空间镜像</h4>');
        expect(html).not.toContain('{#jingxiangcangku}');
    });

    it('sanitizes malicious attributes and javascript URLs inside MDX components', () => {
        const md = `
<DocHero
  title="<img src=x onerror=alert(1)>"
  primaryAction={{ text: "点我", href: "javascript:alert(1)" }}
/>
<DocCard
  title="恶意卡片"
  description="说明"
  href="javascript:alert(2)"
/>
:::tip[<script>alert(3)</script>]
内容 <script>alert(4)</script>
:::
`;
        const html = safeHtml(md, 'docs/xss.md', {});
        const container = document.createElement('div');
        container.innerHTML = html;
        expect(container.querySelectorAll('script, img, [onerror]').length).toBe(0);
        expect(html).not.toContain('<script');
        expect(html).not.toContain('<img');
        expect(html).not.toContain('javascript:');
        expect(html).not.toContain('data-manual-href="javascript:');
    });
});
