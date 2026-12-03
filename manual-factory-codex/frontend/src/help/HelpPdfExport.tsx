import { useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { FileText } from 'lucide-react';
import type { HelpArticle } from './helpTypes';
import type { Actor } from '../types';
import { HELP_CATEGORIES, helpLastUpdated, helpVisibleArticles } from './helpIndex';
import { HelpBlocks } from './helpRender';
import { Modal } from '../ui';

export type HelpPdfConfig = {
    scope: 'article' | 'manual';
    includeAdminTopics: boolean;
    cover: boolean;
    toc: boolean;
    headerFooter: boolean;
};

function todayStamp(): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
}

function sanitizeFileName(name: string): string {
    return name.replace(/[\\/:*?"<>|\s]+/g, '-');
}

function printArticleId(articleId: string): string {
    return `help-print-article-${articleId}`;
}

function HelpPrintDocument({ articles, config, currentTitle }: {
    articles: HelpArticle[];
    config: HelpPdfConfig;
    currentTitle: string;
}) {
    const categoryLabels = Object.fromEntries(HELP_CATEGORIES.map(c => [c.id, c.label]));
    const grouped = HELP_CATEGORIES.map(category => ({
        label: category.label,
        list: articles.filter(a => a.category === category.id),
    })).filter(group => group.list.length);
    return <div className="help-print-root" aria-hidden="true">
        {config.cover && <div className="help-print-cover">
            <p className="help-print-cover-sub">一册・手册编辑交付平台 · YICE MANUAL STUDIO</p>
            <h1>{config.scope === 'manual' ? '使用帮助手册' : currentTitle}</h1>
            <p className="help-print-cover-sub">{config.scope === 'manual' ? '平台内置帮助 · 完整版' : '平台内置帮助 · 单篇主题'}</p>
            <div className="help-print-cover-meta">
                <p>帮助内容更新至 {helpLastUpdated(articles)}</p>
                <p>导出日期：{new Date().toLocaleDateString('zh-CN')}</p>
            </div>
        </div>}
        {config.toc && <div className="help-print-toc" id="help-print-toc">
            <h2>目录</h2>
            {grouped.map(group => <div key={group.label}>
                <h3>{group.label}</h3>
                <ul>{group.list.map(article => <li key={article.id}><a href={`#${printArticleId(article.id)}`}>{article.title}</a></li>)}</ul>
            </div>)}
        </div>}
        {articles.map(article => <article key={article.id} id={printArticleId(article.id)} className="help-print-article">
            <h1>{article.title}</h1>
            <p style={{ color: '#5d6f61' }}>{categoryLabels[article.category]} · {article.summary}</p>
            <HelpBlocks blocks={article.content} print={true}/>
            {config.toc && <a className="help-print-back" href="#help-print-toc">返回目录</a>}
        </article>)}
        {config.headerFooter && <div className="help-print-footer">一册・手册编辑交付平台 · {currentTitle} · 导出于 {new Date().toLocaleDateString('zh-CN')}</div>}
    </div>;
}

async function waitForPrintAssets(container: HTMLElement): Promise<boolean> {
    const images = Array.from(container.querySelectorAll('img'));
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
        if (images.every(image => image.complete)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    try { await Promise.race([document.fonts?.ready, new Promise(resolve => setTimeout(resolve, 1500))]); } catch { /* fonts unavailable */ }
    return images.every(image => image.complete);
}

export default function HelpPdfExport({ actor, articles, currentArticle, onClose }: {
    actor: Actor;
    articles: HelpArticle[];
    currentArticle?: HelpArticle;
    onClose: () => void;
}) {
    const [config, setConfig] = useState<HelpPdfConfig>(() => ({
        scope: currentArticle ? 'article' : 'manual',
        includeAdminTopics: actor.role === 'admin',
        cover: !currentArticle,
        toc: !currentArticle,
        headerFooter: true,
    }));
    const [busy, setBusy] = useState(false);
    const [warning, setWarning] = useState('');
    const visible = useMemo(() => helpVisibleArticles(articles, config.includeAdminTopics), [articles, config.includeAdminTopics]);
    const selected = config.scope === 'article' && currentArticle ? [currentArticle] : visible;
    const fileName = config.scope === 'article' && currentArticle
        ? `一册・手册编辑交付平台-${sanitizeFileName(currentArticle.title)}-${todayStamp()}.pdf`
        : `一册・手册编辑交付平台-使用帮助-${todayStamp()}.pdf`;

    async function run() {
        if (!selected.length || busy) return;
        setBusy(true);
        setWarning('');
        const container = document.createElement('div');
        container.className = 'help-print-host';
        document.body.append(container);
        const root = createRoot(container);
        try {
            flushSync(() => root.render(<HelpPrintDocument articles={selected} config={config} currentTitle={config.scope === 'article' && currentArticle ? currentArticle.title : '使用帮助手册'}/>));
            if (!container.querySelector('.help-print-root')?.textContent?.trim())
                throw new Error('打印内容尚未完成渲染');
            const imagesReady = await waitForPrintAssets(container);
            if (!imagesReady) setWarning('部分图片未在等待时间内加载完成，打印内容可能缺少图片。可选择取消或继续。');
            let cleaned = false;
            const cleanup = () => {
                if (cleaned) return;
                cleaned = true;
                try { root.unmount(); } catch { /* already unmounted */ }
                container.remove();
            };
            window.addEventListener('afterprint', cleanup, { once: true });
            window.print();
            // Some embedded browsers return from print() before they finish reading
            // the print DOM. Keep the host available until afterprint; the timeout is
            // only a leak-prevention fallback for browsers that omit that event.
            setTimeout(cleanup, 60_000);
        } catch {
            setWarning('当前浏览器无法打开打印窗口，请使用浏览器菜单中的“打印—另存为 PDF”。');
            try { root.unmount(); } catch { /* ignore */ }
            container.remove();
        } finally {
            setBusy(false);
        }
    }

    return <Modal title="导出帮助 PDF" onClose={onClose}>
        <p className="muted">将在浏览器中生成打印版并打开打印窗口，请选择“另存为 PDF”。建议的保存文件名：<code className="break-code">{fileName}</code></p>
        <div className="field"><span>导出范围</span>
            <label className="check-line"><input type="radio" name="help-pdf-scope" checked={config.scope === 'article'} disabled={!currentArticle} onChange={() => setConfig(c => ({ ...c, scope: 'article', cover: false, toc: false }))}/>当前主题{currentArticle ? `：${currentArticle.title}` : '（需先打开一个主题）'}</label>
            <label className="check-line"><input type="radio" name="help-pdf-scope" checked={config.scope === 'manual'} onChange={() => setConfig(c => ({ ...c, scope: 'manual', cover: true, toc: true }))}/>完整帮助手册</label>
        </div>
        <div className="field"><span>内容范围</span>
            <label className="check-line"><input type="checkbox" checked={config.includeAdminTopics} disabled={actor.role !== 'admin'} onChange={event => setConfig(c => ({ ...c, includeAdminTopics: event.target.checked }))}/>包含管理员主题{actor.role !== 'admin' ? '（需要管理员权限）' : ''}</label>
        </div>
        <div className="field"><span>版式</span>
            <label className="check-line"><input type="checkbox" checked={config.cover} onChange={event => setConfig(c => ({ ...c, cover: event.target.checked }))}/>封面</label>
            <label className="check-line"><input type="checkbox" checked={config.toc} onChange={event => setConfig(c => ({ ...c, toc: event.target.checked }))}/>目录</label>
            <label className="check-line"><input type="checkbox" checked={config.headerFooter} onChange={event => setConfig(c => ({ ...c, headerFooter: event.target.checked }))}/>页眉页脚（页码由浏览器打印设置提供）</label>
        </div>
        <p className="muted">导出内容仅包含平台内置帮助，不包含业务数据、项目正文或账户凭据。共 {selected.length} 篇主题。</p>
        {warning && <div className="help-warning" style={{ fontSize: 12 }}><FileText size={15}/><span>{warning}</span></div>}
        <div className="form-footer">
            <button className="button" onClick={onClose} disabled={busy}>取消</button>
            <button className="button primary" onClick={() => void run()} disabled={busy || !selected.length}>{busy ? '正在准备打印…' : '生成打印版'}</button>
        </div>
    </Modal>;
}
