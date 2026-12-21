import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileDown, GitCompare, RefreshCw, ShieldCheck } from 'lucide-react';
import { Api } from '../api';
import { Badge, Button, Busy, ErrorBox, Field } from '../ui';
import type {
    PrdDelivery,
    PrdDeliveryDiff,
    PrdReview,
    PrdTemplateOption,
    PrdValidationIssue,
    PrdValidationResult,
} from './types';

const DELIVERY_STATE_LABELS: Record<string, string> = {
    queued: '排队中',
    running: '生成中',
    succeeded: '已完成',
    failed: '生成失败',
};

function formatDateTime(iso?: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function PrdDeliveryPanel({
    api,
    projectId,
    canEdit,
    defaultTemplateId,
    onJumpToIssue,
    onRefreshWorkspace,
}: {
    api: Api;
    projectId: string;
    canEdit: boolean;
    defaultTemplateId: string;
    onJumpToIssue: (issue: PrdValidationIssue) => void;
    onRefreshWorkspace: () => void;
}) {
    const [validation, setValidation] = useState<PrdValidationResult | null>(null);
    const [reviews, setReviews] = useState<PrdReview[]>([]);
    const [deliveries, setDeliveries] = useState<PrdDelivery[]>([]);
    const [templates, setTemplates] = useState<PrdTemplateOption[]>([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Review form
    const [reviewComment, setReviewComment] = useState('');
    // Delivery form
    const [deliveryKind, setDeliveryKind] = useState<'draft' | 'formal'>('draft');
    const [templateId, setTemplateId] = useState(defaultTemplateId || 'prd-zh-v1');
    const [versionLabel, setVersionLabel] = useState('V1.0');
    const [releaseDate, setReleaseDate] = useState(() => new Date().toISOString().slice(0, 10));
    // Version diff
    const [baseId, setBaseId] = useState('');
    const [targetId, setTargetId] = useState('');
    const [diff, setDiff] = useState<PrdDeliveryDiff | null>(null);

    const reload = async () => {
        try {
            const [val, revs, dels, tpls] = await Promise.all([
                api.get<PrdValidationResult>(`/prd/projects/${projectId}/validation`),
                api.get<PrdReview[]>(`/prd/projects/${projectId}/reviews`),
                api.get<PrdDelivery[]>(`/prd/projects/${projectId}/deliveries`),
                api.get<PrdTemplateOption[]>('/prd/templates'),
            ]);
            setValidation(val);
            setReviews(revs);
            setDeliveries(dels);
            setTemplates(tpls);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void reload();
    }, [api, projectId]);

    useEffect(() => {
        if (!deliveries.some((d) => d.state === 'queued' || d.state === 'running')) return;
        const timer = window.setInterval(() => void reload(), 2500);
        return () => window.clearInterval(timer);
    }, [deliveries]);

    async function submitReview(status: 'approved' | 'rejected') {
        if (!validation) return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/projects/${projectId}/reviews`, 'POST', {
                expected_revision: validation.draft_revision,
                status,
                comment: reviewComment,
            });
            setReviewComment('');
            setNotice(
                status === 'approved'
                    ? `已通过第 ${validation.draft_revision} 次修订的评审。`
                    : `已退回第 ${validation.draft_revision} 次修订。`,
            );
            await reload();
            onRefreshWorkspace();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function enqueueDelivery() {
        if (!validation) return;
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/projects/${projectId}/deliveries`, 'POST', {
                delivery_kind: deliveryKind,
                expected_revision: validation.draft_revision,
                word_template_id: templateId,
                version_label: versionLabel,
                release_date: releaseDate,
            });
            setNotice(`已提交${deliveryKind === 'formal' ? '正式版' : '草稿版'} Word 冻结生成任务。`);
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function retryDelivery(id: string) {
        setBusy(true);
        setError('');
        try {
            await api.send(`/prd/projects/${projectId}/deliveries/${id}/retry`, 'POST', {});
            setNotice('已使用同一冻结快照重新排队生成。');
            await reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function runCompare() {
        if (!baseId || !targetId || baseId === targetId) return;
        setBusy(true);
        setError('');
        try {
            const res = await api.get<PrdDeliveryDiff>(
                `/prd/projects/${projectId}/deliveries/compare?base=${encodeURIComponent(baseId)}&target=${encodeURIComponent(targetId)}`,
            );
            setDiff(res);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    if (loading) return <Busy />;

    return (
        <div className="prd-grid-2" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="prd-card">
                    <h3>交付前校验（当前草稿：第 {validation?.draft_revision ?? '-'} 次修订）</h3>
                    <ErrorBox error={error} onClose={() => setError('')} />
                    {notice && <p role="status">{notice}</p>}
                    <div className="prd-inline-actions" style={{ marginBottom: 10 }}>
                        <Badge tone={validation?.valid_for_draft ? 'green' : 'neutral'}>
                            草稿导出：{validation?.valid_for_draft ? '可导出' : '受阻'}
                        </Badge>
                        <Badge tone={validation?.valid_for_formal ? 'green' : 'neutral'}>
                            正式交付：{validation?.valid_for_formal ? '校验通过' : '存在阻断项'}
                        </Badge>
                        <Button onClick={() => void reload()} disabled={busy}><RefreshCw size={14} />重新校验</Button>
                    </div>
                    {!validation?.issues.length ? (
                        <p style={{ color: '#15803d', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <CheckCircle2 size={16} />全部校验项均已通过，可发起正式版 Word 交付。
                        </p>
                    ) : (
                        <div className="prd-list">
                            {validation.issues.map((issue, idx) => (
                                <button
                                    key={idx}
                                    type="button"
                                    className={`prd-issue-btn ${issue.severity === 'WARNING' ? 'warning' : ''}`}
                                    onClick={() => onJumpToIssue(issue)}
                                >
                                    <b><AlertTriangle size={13} /> [{issue.code}] {issue.severity === 'BLOCKER' ? '阻断' : '提示'}</b>
                                    <span>{issue.message}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                <div className="prd-card">
                    <h3><ShieldCheck size={15} /> 当前草稿评审</h3>
                    <p className="muted" style={{ fontSize: 12 }}>
                        当前状态：{validation?.review_matches_revision
                            ? `当前草稿（第 ${validation.draft_revision} 次修订）已通过评审`
                            : '当前草稿尚未通过评审（修改内容后需重新确认）'}
                    </p>
                    {canEdit && (
                        <>
                            <Field label="评审意见">
                                <input value={reviewComment} onChange={(e) => setReviewComment(e.target.value)} placeholder="如：已核对全部参数表与约束条件" />
                            </Field>
                            <div className="prd-inline-actions">
                                <Button kind="primary" disabled={busy} onClick={() => void submitReview('approved')}>
                                    确认通过（第 {validation?.draft_revision ?? '-'} 次修订）
                                </Button>
                                <Button disabled={busy} onClick={() => void submitReview('rejected')}>退回修改</Button>
                            </div>
                        </>
                    )}
                    {!!reviews.length && (
                        <div style={{ marginTop: 10, fontSize: 12 }}>
                            {reviews.slice(0, 5).map((r) => (
                                <div
                                    key={r.id}
                                    style={{
                                        padding: '6px 0',
                                        borderBottom: '1px solid #f1f5f9',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'baseline',
                                        gap: 12,
                                    }}
                                >
                                    <span>
                                        <b>第 {r.reviewed_revision} 次修订</b> · {r.status === 'approved' ? '通过' : '驳回'} · {r.reviewer_id} {r.comment ? `— ${r.comment}` : ''}
                                    </span>
                                    {r.created_at && (
                                        <span className="muted" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} title={r.created_at}>
                                            {formatDateTime(r.created_at)}
                                        </span>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {canEdit && (
                    <div className="prd-card">
                        <h3><FileDown size={15} /> 生成冻结 Word 文档</h3>
                        <div className="form-columns">
                            <Field label="交付类型">
                                <select value={deliveryKind} onChange={(e) => setDeliveryKind(e.target.value as 'draft' | 'formal')}>
                                    <option value="draft">草稿版（可含待确认项）</option>
                                    <option value="formal">正式版（须通过全部校验与评审）</option>
                                </select>
                            </Field>
                            <Field label="Word 模板">
                                <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                                    {templates.map((t) => (
                                        <option key={t.id} value={t.id}>{t.name} (v{t.version})</option>
                                    ))}
                                </select>
                            </Field>
                        </div>
                        <div className="form-columns">
                            <Field label="文档版本号"><input value={versionLabel} onChange={(e) => setVersionLabel(e.target.value)} placeholder="V1.0" /></Field>
                            <Field label="发布日期"><input value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} placeholder="YYYY-MM-DD" /></Field>
                        </div>
                        <Button
                            kind="primary"
                            disabled={busy || (deliveryKind === 'formal' && !validation?.valid_for_formal)}
                            onClick={() => void enqueueDelivery()}
                        >
                            提交冻结生成任务
                        </Button>
                    </div>
                )}

                <div className="prd-card">
                    <h3>历史交付记录 ({deliveries.length})</h3>
                    {!deliveries.length ? (
                        <p className="muted">尚无交付记录。</p>
                    ) : (
                        <div className="prd-list">
                            {deliveries.map((d) => (
                                <div key={d.id} className="prd-row">
                                    <div className="prd-row-main">
                                        <b>{d.version_label || `第 ${d.draft_revision} 次修订`} · {d.delivery_kind === 'formal' ? '正式版' : '草稿版'}</b>
                                        <div className="prd-row-meta">
                                            <Badge tone={d.state === 'succeeded' ? 'green' : d.state === 'failed' ? 'red' : 'neutral'}>
                                                {DELIVERY_STATE_LABELS[d.state] || d.state}
                                            </Badge>
                                            <span>基于第 {d.draft_revision} 次修订</span>
                                            {(d.finished_at || d.created_at) && (
                                                <span title={d.finished_at || d.created_at}>
                                                    {formatDateTime(d.finished_at || d.created_at)}
                                                </span>
                                            )}
                                            {d.artifact_sha256 && <span title={d.artifact_sha256}>SHA256: {d.artifact_sha256.slice(0, 12)}…</span>}
                                            {d.error_message && <span style={{ color: '#b91c1c' }}>{d.error_message}</span>}
                                        </div>
                                    </div>
                                    <div className="prd-inline-actions">
                                        {d.state === 'succeeded' && (
                                            <a className="button" href={`/api/v1/prd/projects/${projectId}/deliveries/${d.id}/download`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                <Download size={14} />下载
                                            </a>
                                        )}
                                        {canEdit && d.state === 'failed' && (
                                            <Button disabled={busy} onClick={() => void retryDelivery(d.id)}><RefreshCw size={14} />重试</Button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {deliveries.length >= 2 && (
                        <div style={{ marginTop: 14, borderTop: '1px solid #e2e8f0', paddingTop: 10 }}>
                            <h4><GitCompare size={14} /> 交付版本差异对比</h4>
                            <div className="prd-inline-actions">
                                <select value={baseId} onChange={(e) => setBaseId(e.target.value)} aria-label="基准版本">
                                    <option value="">选择旧版本</option>
                                    {deliveries.map((d) => (
                                        <option key={d.id} value={d.id}>
                                            {d.version_label || `第 ${d.draft_revision} 次修订`}（{d.delivery_kind === 'formal' ? '正式版' : '草稿版'}）
                                        </option>
                                    ))}
                                </select>
                                <span>→</span>
                                <select value={targetId} onChange={(e) => setTargetId(e.target.value)} aria-label="目标版本">
                                    <option value="">选择新版本</option>
                                    {deliveries.map((d) => (
                                        <option key={d.id} value={d.id}>
                                            {d.version_label || `第 ${d.draft_revision} 次修订`}（{d.delivery_kind === 'formal' ? '正式版' : '草稿版'}）
                                        </option>
                                    ))}
                                </select>
                                <Button disabled={busy || !baseId || !targetId || baseId === targetId} onClick={() => void runCompare()}>对比差异</Button>
                            </div>
                            {diff && (
                                <div className="prd-diff-box">
                                    <div><b>新增 ({diff.added.length})：</b>{diff.added.map((x) => x.title).join('、') || '无'}</div>
                                    <div><b>修改 ({diff.modified.length})：</b>{diff.modified.map((x) => `${x.title}[${x.changed_sections.join(',')}]`).join('、') || '无'}</div>
                                    <div><b>移除 ({diff.removed.length})：</b>{diff.removed.map((x) => x.title).join('、') || '无'}</div>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
