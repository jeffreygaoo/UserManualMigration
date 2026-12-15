import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Sparkles, Trash2, X } from 'lucide-react';
import { Api } from '../api';
import { Badge, Busy, Button, ErrorBox, Field } from '../ui';
import PrdAiServicePicker from './PrdAiServicePicker';
import type {
    AiCompleteDraftOverrides,
    AiCompleteRequest,
    AiCompleteResponse,
    PrdAiCompleteMode,
    PrdAiGenerationSummary,
    PrdAiScopeKind,
    PrdAiSectionKey,
    PrdAiSelection,
    RichDoc,
} from './types';
import { AI_COMPLETE_MODE_LABELS, AI_SECTION_LABELS } from './types';

const ALL_SECTIONS: PrdAiSectionKey[] = ['preconditions', 'description', 'constraints'];

export type PrdAiAdoptPayload = {
    generationId: string;
    sections: Partial<Record<PrdAiSectionKey, RichDoc>>;
    pendingItems: string[];
};

export function mergePendingLines(existingText: string, incoming: string[]): string {
    const existing = existingText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
    const seen = new Set(existing);
    for (const item of incoming) {
        const trimmed = item.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            existing.push(trimmed);
        }
    }
    return existing.join('\n');
}

export default function PrdAiCompleteDrawer({
    api,
    scopeKind,
    scopeId,
    batchId,
    requirementId,
    projectId,
    targetTitle,
    draftOverrides,
    onClose,
    onAdopt,
}: {
    api: Api;
    scopeKind: PrdAiScopeKind;
    scopeId: string;
    batchId?: string;
    requirementId?: string;
    projectId?: string;
    targetTitle?: string;
    draftOverrides?: AiCompleteDraftOverrides;
    onClose: () => void;
    onAdopt: (payload: PrdAiAdoptPayload) => void;
}) {
    const [selection, setSelection] = useState<PrdAiSelection>({ connection_id: '', model: '' });
    const [mode, setMode] = useState<PrdAiCompleteMode>('fill_missing');
    const [targetSections, setTargetSections] = useState<PrdAiSectionKey[]>([
        'preconditions',
        'description',
        'constraints',
    ]);
    const [instruction, setInstruction] = useState('');
    const [generating, setGenerating] = useState(false);
    const [submittingFeedback, setSubmittingFeedback] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<AiCompleteResponse | null>(null);
    const [pickedSections, setPickedSections] = useState<PrdAiSectionKey[]>([]);
    const [adoptPending, setAdoptPending] = useState(true);

    const busy = generating || submittingFeedback;

    function toggleTargetSection(sec: PrdAiSectionKey) {
        setTargetSections((prev) =>
            prev.includes(sec) ? prev.filter((item) => item !== sec) : [...prev, sec],
        );
    }

    function togglePickedSection(sec: PrdAiSectionKey) {
        setPickedSections((prev) =>
            prev.includes(sec) ? prev.filter((item) => item !== sec) : [...prev, sec],
        );
    }

    async function handleGenerate() {
        if (!selection.connection_id || !selection.model) {
            setError('请先选择可用的共享 AI 服务和模型。');
            return;
        }
        if (!targetSections.length) {
            setError('请至少选择一个需要补写的目标小节。');
            return;
        }
        setGenerating(true);
        setError('');
        try {
            const payload: AiCompleteRequest = {
                scope_kind: scopeKind,
                scope_id: scopeId,
                connection_id: selection.connection_id,
                model: selection.model,
                mode,
                target_sections: targetSections,
                instruction: instruction.trim(),
            };
            if (scopeKind === 'candidate' && batchId) payload.batch_id = batchId;
            if (scopeKind === 'standard_draft' && requirementId) payload.requirement_id = requirementId;
            if (scopeKind === 'project_item' && projectId) payload.project_id = projectId;
            if (draftOverrides) payload.draft_overrides = draftOverrides;

            const res = await api.send<AiCompleteResponse>('/prd/ai/complete', 'POST', payload);
            setResult(res);
            const available = ALL_SECTIONS.filter((sec) => Boolean(res.sections[sec]));
            setPickedSections(available);
            setAdoptPending((res.pending_items || []).length > 0);
        } catch (e) {
            setError((e as Error).message || 'AI 补写生成失败');
        } finally {
            setGenerating(false);
        }
    }

    async function sendFeedback(generationId: string, status: 'applied' | 'discarded') {
        try {
            await api.send<PrdAiGenerationSummary>(
                `/prd/ai/generations/${generationId}/feedback`,
                'POST',
                { status },
            );
        } catch {
            // Feedback telemetry failure should not block user workflow.
        }
    }

    async function handleAdopt() {
        if (!result) return;
        const selectedDocs: Partial<Record<PrdAiSectionKey, RichDoc>> = {};
        for (const sec of pickedSections) {
            const doc = result.sections[sec];
            if (doc) selectedDocs[sec] = doc;
        }
        const pendingToAdopt = adoptPending ? result.pending_items || [] : [];
        if (!Object.keys(selectedDocs).length && !pendingToAdopt.length) {
            setError('请至少勾选一个小节或待确认事项后再采纳。');
            return;
        }
        setSubmittingFeedback(true);
        setError('');
        try {
            onAdopt({
                generationId: result.generation_id,
                sections: selectedDocs,
                pendingItems: pendingToAdopt,
            });
            await sendFeedback(result.generation_id, 'applied');
            onClose();
        } finally {
            setSubmittingFeedback(false);
        }
    }

    async function handleDiscard() {
        if (!result) {
            onClose();
            return;
        }
        setSubmittingFeedback(true);
        setError('');
        try {
            await sendFeedback(result.generation_id, 'discarded');
            setResult(null);
            setPickedSections([]);
            onClose();
        } finally {
            setSubmittingFeedback(false);
        }
    }

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || busy) return;
            e.preventDefault();
            e.stopPropagation();
            onClose();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [busy, onClose]);

    const returnedSections = result
        ? ALL_SECTIONS.filter((sec) => Boolean(result.sections[sec]))
        : [];
    const canAdopt =
        Boolean(result) &&
        (pickedSections.length > 0 || (adoptPending && (result?.pending_items?.length ?? 0) > 0));

    return (
        <div
            className="prd-ai-drawer-backdrop"
            onMouseDown={(e) => {
                if (!busy && e.target === e.currentTarget) onClose();
            }}
        >
            <section
                role="dialog"
                aria-modal="true"
                aria-label={targetTitle ? `AI 补写 · ${targetTitle}` : 'AI 补写'}
                className="prd-ai-drawer"
            >
                <header className="prd-ai-drawer-header">
                    <h2>
                        <Sparkles size={17} />
                        AI 补写{targetTitle ? ` · ${targetTitle}` : ''}
                    </h2>
                    <button type="button" aria-label="关闭抽屉" disabled={busy} onClick={onClose}>
                        <X size={20} />
                    </button>
                </header>

                <div className="prd-ai-drawer-body">
                    <PrdAiServicePicker
                        api={api}
                        value={selection}
                        onChange={setSelection}
                        disabled={busy}
                    />

                    <div className="form-columns">
                        <Field label="补写模式">
                            <select
                                aria-label="补写模式"
                                value={mode}
                                disabled={busy}
                                onChange={(e) => setMode(e.target.value as PrdAiCompleteMode)}
                            >
                                {(Object.keys(AI_COMPLETE_MODE_LABELS) as PrdAiCompleteMode[]).map(
                                    (key) => (
                                        <option key={key} value={key}>
                                            {AI_COMPLETE_MODE_LABELS[key]}
                                        </option>
                                    ),
                                )}
                            </select>
                        </Field>
                        <div className="field">
                            <span>目标小节（至少选 1 项）</span>
                            <div className="prd-ai-checks">
                                {ALL_SECTIONS.map((sec) => (
                                    <label key={sec} className="prd-ai-check-item">
                                        <input
                                            type="checkbox"
                                            checked={targetSections.includes(sec)}
                                            disabled={busy}
                                            onChange={() => toggleTargetSection(sec)}
                                        />
                                        <span>{AI_SECTION_LABELS[sec]}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    </div>

                    <Field
                        label="自定义补充指令（可选）"
                        hint="可说明具体业务背景、需强调的异常处理或改写口径；AI 不会自动覆盖原数据。"
                    >
                        <textarea
                            rows={2}
                            maxLength={2000}
                            placeholder="例如：补充权限校验失败、超时重试与配额不足时的异常提示"
                            value={instruction}
                            disabled={busy}
                            onChange={(e) => setInstruction(e.target.value)}
                        />
                    </Field>

                    <div className="prd-inline-actions" style={{ justifyContent: 'flex-end' }}>
                        <Button
                            type="button"
                            kind="primary"
                            disabled={
                                busy ||
                                !selection.connection_id ||
                                !selection.model ||
                                !targetSections.length
                            }
                            onClick={() => void handleGenerate()}
                        >
                            <Sparkles size={14} />
                            {generating ? '正在生成补写建议…' : result ? '重新生成建议' : '生成 AI 补写建议'}
                        </Button>
                    </div>

                    {generating && <Busy text="AI 正在分析需求上下文并生成结构化补写建议…" />}
                    <ErrorBox error={error} onClose={() => setError('')} />

                    {result && (
                        <>
                            <div className="prd-ai-usage">
                                <Badge tone="neutral">{AI_COMPLETE_MODE_LABELS[result.mode]}</Badge>
                                <span>服务：{result.usage.service_name} / {result.usage.model}</span>
                                <span>耗时：{result.usage.duration_ms}ms</span>
                                {result.usage.input_tokens != null && (
                                    <span>输入 {result.usage.input_tokens} tokens</span>
                                )}
                                {result.usage.output_tokens != null && (
                                    <span>输出 {result.usage.output_tokens} tokens</span>
                                )}
                            </div>

                            {!!result.warnings?.length && (
                                <div className="prd-ai-warning-list" role="status">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <AlertTriangle size={14} />
                                        <b>AI 补写提示与注意事项</b>
                                    </div>
                                    <ul>
                                        {result.warnings.map((w, i) => (
                                            <li key={i}>{w}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}

                            {returnedSections.map((sec) => (
                                <div key={sec} className="prd-ai-compare-card" data-testid={`ai-complete-section-${sec}`}>
                                    <div className="prd-ai-compare-head">
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                                            <input
                                                type="checkbox"
                                                aria-label={`采纳${AI_SECTION_LABELS[sec]}`}
                                                checked={pickedSections.includes(sec)}
                                                disabled={busy}
                                                onChange={() => togglePickedSection(sec)}
                                            />
                                            <span>{AI_SECTION_LABELS[sec]}</span>
                                        </label>
                                        <Badge tone={pickedSections.includes(sec) ? 'green' : 'neutral'}>
                                            {pickedSections.includes(sec) ? '将采纳' : '暂不采纳'}
                                        </Badge>
                                    </div>
                                    <div className="prd-ai-compare-grid">
                                        <div className="prd-ai-compare-col">
                                            <div className="prd-ai-compare-col-title">原内容</div>
                                            <div>{result.original_plain[sec]?.trim() || '（空）'}</div>
                                        </div>
                                        <div className="prd-ai-compare-col suggested">
                                            <div className="prd-ai-compare-col-title">AI 建议</div>
                                            <div>{result.plain_preview[sec]?.trim() || '（空）'}</div>
                                        </div>
                                    </div>
                                </div>
                            ))}

                            {!!result.pending_items?.length && (
                                <div className="prd-ai-pending-box">
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                                        <input
                                            type="checkbox"
                                            aria-label="追加 AI 建议的待确认事项"
                                            checked={adoptPending}
                                            disabled={busy}
                                            onChange={(e) => setAdoptPending(e.target.checked)}
                                        />
                                        <span>AI 识别的待确认事项（{result.pending_items.length} 条）</span>
                                    </label>
                                    <ul>
                                        {result.pending_items.map((item, idx) => (
                                            <li key={idx}>{item}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </>
                    )}
                </div>

                <footer className="prd-ai-drawer-footer">
                    <span className="muted" style={{ fontSize: 12 }}>
                        采纳后仅写入当前编辑器草稿，仍需点击原页面保存按钮落库。
                    </span>
                    <div className="prd-inline-actions">
                        {result ? (
                            <>
                                <Button type="button" disabled={busy} onClick={() => void handleDiscard()}>
                                    <Trash2 size={14} />丢弃
                                </Button>
                                <Button
                                    type="button"
                                    kind="primary"
                                    disabled={busy || !canAdopt}
                                    onClick={() => void handleAdopt()}
                                >
                                    <CheckCircle2 size={14} />采纳到编辑器
                                </Button>
                            </>
                        ) : (
                            <Button type="button" disabled={busy} onClick={onClose}>
                                关闭
                            </Button>
                        )}
                    </div>
                </footer>
            </section>
        </div>
    );
}
