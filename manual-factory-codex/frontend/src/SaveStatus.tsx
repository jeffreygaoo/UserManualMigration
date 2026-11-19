import { AlertTriangle, Check, CircleDashed, Loader2, PencilLine } from 'lucide-react';
import type { SaveFeedback } from './useArticleSave';
import { Button } from './ui';
import { Copy, RotateCcw } from 'lucide-react';

/** Formats an ISO timestamp as local HH:MM:SS for save-time display. */
export function formatSaveTime(iso: string | null): string {
    if (!iso)
        return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime()))
        return '';
    return date.toLocaleTimeString([], { hour12: false });
}

const PHASE_CLASS: Record<SaveFeedback['phase'], string> = {
    loading: 'loading', synced: 'saved', waiting: 'unsaved', saving: 'saving',
    error: 'failed', conflict: 'conflict', readonly: 'readonly',
};

/** Compact save status for the article header; text always accompanies color and icon. */
export function SaveStatusTop({ feedback, note }: { feedback: SaveFeedback; note?: string }) {
    const { phase, lastSavedAt, hasPendingChanges, errorMessage } = feedback;
    const savedAt = formatSaveTime(lastSavedAt);
    let icon = <Check size={13} />, text: string;
    if (phase === 'loading') {
        icon = <CircleDashed size={13} />; text = '正在读取文章…';
    } else if (phase === 'synced') {
        text = note || (savedAt ? `已保存 · ${savedAt}` : '已与服务端同步');
    } else if (phase === 'waiting') {
        icon = <span className="status-dot" />; text = '有未保存修改 · 将自动保存';
    } else if (phase === 'saving') {
        icon = <Loader2 size={13} className="spin" />; text = hasPendingChanges ? '正在保存，另有新修改待保存' : '正在保存…';
    } else if (phase === 'error') {
        icon = <AlertTriangle size={13} />; text = '保存失败 · 修改仍保留';
    } else if (phase === 'conflict') {
        icon = <AlertTriangle size={13} />; text = '保存冲突 · 修改仍保留';
    } else {
        icon = <PencilLine size={13} />; text = '只读 · 修改不可保存';
    }
    return <span className={`save-status ${PHASE_CLASS[phase]}`} role="status"
        title={phase === 'error' || phase === 'conflict' ? errorMessage : undefined}>
        {icon}{text}
    </span>;
}

/** Persistent failure banner shown until the user retries or a later save succeeds. */
export function SaveFailureBanner({ feedback, onRetry, onCopy, disabled }: {
    feedback: SaveFeedback; onRetry: () => void; onCopy: () => void; disabled?: boolean;
}) {
    if (feedback.phase !== 'error')
        return null;
    return <div className="save-failure" role="alert">
        <AlertTriangle size={16} />
        <span>{feedback.errorMessage || '保存失败，当前修改仍保留在本页。'}</span>
        {feedback.retryable && <Button disabled={disabled} onClick={onRetry}><RotateCcw size={14} />重试保存</Button>}
        <Button onClick={onCopy}><Copy size={14} />复制内容</Button>
    </div>;
}

/** Conflict recovery panel; local draft stays intact until the user chooses an action. */
export function SaveConflictPanel({ onCompare, onCopy, onLoadLatest }: {
    onCompare: () => void; onCopy: () => void; onLoadLatest: () => void;
}) {
    return <div className="save-conflict" role="alert">
        <AlertTriangle size={16} />
        <span>其他操作已更新项目，当前修改尚未保存。你的编辑仍保留，请比较最新版本后继续。</span>
        <Button onClick={onCompare}>比较版本</Button>
        <Button onClick={onCopy}><Copy size={14} />复制本地内容</Button>
        <Button onClick={onLoadLatest}>加载最新版本</Button>
    </div>;
}
