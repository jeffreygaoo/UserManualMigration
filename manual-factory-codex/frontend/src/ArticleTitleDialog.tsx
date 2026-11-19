import { useEffect, useState } from 'react';
import { Api, ApiError } from './api';
import { Button, ErrorBox, Field } from './ui';

export type ChapterTitleInput = { id: string; title: string; sidebar_label?: string | null };

/** 弹窗初始化规则：未设置目录名称或与标题相同 → 跟随；否则保留独立名称。 */
export function titleDialogState(chapter: ChapterTitleInput): { follow: boolean; label: string } {
    const label = chapter.sidebar_label || '';
    return { follow: !label || label === chapter.title, label: label || chapter.title };
}

export function titlePayload(title: string, follow: boolean, label: string): { title: string; sidebar_label: string | null } {
    return { title: title.trim(), sidebar_label: follow ? null : label.trim() };
}

export default function ArticleTitleDialog({ api, projectId, revision, chapter, onSaved, onRevisionLost, onBusyChange }: {
    api: Api;
    projectId: string;
    revision: number;
    chapter: ChapterTitleInput;
    onSaved: () => Promise<void>;
    onRevisionLost?: () => Promise<void>;
    onBusyChange?: (busy: boolean) => void;
}) {
    const initial = titleDialogState(chapter);
    const [title, setTitle] = useState(chapter.title), [follow, setFollow] = useState(initial.follow), [label, setLabel] = useState(initial.label), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const locked = busy;
    useEffect(() => { onBusyChange?.(locked); return () => onBusyChange?.(false); }, [locked, onBusyChange]);
    async function save() {
        if (locked) return;
        const payload = titlePayload(title, follow, label);
        if (!payload.title) { setError('请输入文章标题。'); return; }
        if (!follow && !payload.sidebar_label) { setError('取消跟随后，请输入独立目录名称。'); return; }
        setBusy(true); setError('');
        try {
            await api.send(`/projects/${projectId}/docs/${chapter.id}/title`, 'PUT', { expected_revision: revision, ...payload });
            await onSaved();
        } catch (e) {
            if ((e as ApiError).code === 'REVISION_CONFLICT') {
                try { await onRevisionLost?.(); setError('项目已在别处更新，已重新载入最新结构，请重试。'); }
                catch { setError((e as Error).message); }
            } else setError((e as Error).message);
        } finally { setBusy(false); }
    }
    return <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <Field label="文章标题"><input aria-label="文章标题" required maxLength={200} disabled={locked} value={title} onChange={e => setTitle(e.target.value)} /></Field>
        <label className="check-line"><input type="checkbox" checked={follow} disabled={locked} onChange={e => { setFollow(e.target.checked); if (!e.target.checked && !label.trim()) setLabel(title.trim()); }} />目录名称跟随文章标题</label>
        {!follow && <Field label="目录名称"><input aria-label="目录名称" required maxLength={200} disabled={locked} value={label} onChange={e => setLabel(e.target.value)} /></Field>}
        <p className="muted">修改标题不会改变文章地址。</p>
        <ErrorBox error={error} />
        <div className="form-footer"><Button kind="primary" disabled={locked}>保存</Button></div>
    </form>;
}
