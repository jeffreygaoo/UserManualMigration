import { useMemo, useState } from 'react';
import { CheckCircle2, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Api } from '../api';
import { Badge, Busy, Button, ErrorBox, Field, Modal } from '../ui';
import PrdAiServicePicker from './PrdAiServicePicker';
import type {
    AiSplitApplyRequest,
    AiSplitApplyResponse,
    AiSplitApplySegment,
    AiSplitBlockPreview,
    AiSplitPreviewRequest,
    AiSplitPreviewResponse,
    AiSplitSegment,
    PrdAiSelection,
    PrdImportCandidate,
} from './types';

export function validateSplitSegments(segments: AiSplitApplySegment[], totalBlocks: number): string {
    if (totalBlocks < 2) {
        return '当前候选正文块数不足 2 块，无法拆分。';
    }
    if (segments.length < 2) {
        return '拆分方案至少需要包含 2 个分段。';
    }
    if (segments.length > 20) {
        return '拆分方案最多支持 20 个分段。';
    }
    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (!seg.title || !seg.title.trim()) {
            return `分段 #${i + 1} 的标题不能为空。`;
        }
        if (seg.title.trim().length > 200) {
            return `分段 #${i + 1} 的标题不能超过 200 字。`;
        }
        if (!Number.isInteger(seg.start_block) || !Number.isInteger(seg.end_block)) {
            return `分段 #${i + 1} 的起止块号必须为整数。`;
        }
        if (seg.start_block < 0 || seg.end_block < 0) {
            return `分段 #${i + 1} 的块号不能小于 0。`;
        }
        if (seg.start_block > seg.end_block) {
            return `分段 #${i + 1} 的起始块号（${seg.start_block}）不能大于结束块号（${seg.end_block}）。`;
        }
        if (seg.end_block >= totalBlocks) {
            return `分段 #${i + 1} 的结束块号（${seg.end_block}）超出范围（最大为 ${totalBlocks - 1}）。`;
        }
        if (i === 0 && seg.start_block !== 0) {
            return `分段 #1 必须从第 0 块开始（当前为 ${seg.start_block}）。`;
        }
        if (i > 0) {
            const prevEnd = segments[i - 1].end_block;
            if (seg.start_block !== prevEnd + 1) {
                return `分段 #${i}（结束于 ${prevEnd}）与分段 #${i + 1}（开始于 ${seg.start_block}）区间不连续或存在重叠，请确保覆盖 [0, ${totalBlocks - 1}]。`;
            }
        }
    }
    const lastEnd = segments[segments.length - 1].end_block;
    if (lastEnd !== totalBlocks - 1) {
        return `最后一个分段必须覆盖到最后一块 ${totalBlocks - 1}（当前结束于 ${lastEnd}）。`;
    }
    return '';
}

export default function PrdAiSplitModal({
    api,
    batchId,
    candidate,
    onClose,
    onApplied,
}: {
    api: Api;
    batchId: string;
    candidate: PrdImportCandidate;
    onClose: () => void;
    onApplied: (result: AiSplitApplyResponse) => void;
}) {
    const [selection, setSelection] = useState<PrdAiSelection>({ connection_id: '', model: '' });
    const [instruction, setInstruction] = useState('');
    const [previewing, setPreviewing] = useState(false);
    const [applying, setApplying] = useState(false);
    const [error, setError] = useState('');
    const [preview, setPreview] = useState<AiSplitPreviewResponse | null>(null);
    const [segments, setSegments] = useState<AiSplitSegment[]>([]);

    const blockMap = useMemo(() => {
        const map = new Map<number, AiSplitBlockPreview>();
        if (!preview) return map;
        for (const seg of preview.segments) {
            for (const bp of seg.block_preview || []) {
                map.set(bp.index, bp);
            }
        }
        return map;
    }, [preview]);

    const validationError = useMemo(() => {
        if (!preview) return '';
        return validateSplitSegments(segments, preview.total_blocks);
    }, [preview, segments]);

    const busy = previewing || applying;

    async function handleGeneratePreview() {
        if (!selection.connection_id || !selection.model) {
            setError('请先选择可用的共享 AI 服务和模型。');
            return;
        }
        setPreviewing(true);
        setError('');
        try {
            const payload: AiSplitPreviewRequest = {
                connection_id: selection.connection_id,
                model: selection.model,
                instruction: instruction.trim(),
            };
            const res = await api.send<AiSplitPreviewResponse>(
                `/prd/imports/${batchId}/candidates/${candidate.id}/ai-split/preview`,
                'POST',
                payload,
            );
            setPreview(res);
            setSegments(
                res.segments.map((seg) => ({
                    title: seg.title,
                    module_name: seg.module_name || '',
                    submodule_name: seg.submodule_name || '',
                    start_block: seg.start_block,
                    end_block: seg.end_block,
                    reason: seg.reason || '',
                    block_preview: seg.block_preview || [],
                })),
            );
        } catch (e) {
            setError((e as Error).message || '生成 AI 拆分方案失败');
        } finally {
            setPreviewing(false);
        }
    }

    async function handleApply() {
        if (!preview) return;
        const err = validateSplitSegments(segments, preview.total_blocks);
        if (err) {
            setError(err);
            return;
        }
        setApplying(true);
        setError('');
        try {
            const payload: AiSplitApplyRequest = {
                generation_id: preview.generation_id,
                blocks_sha256: preview.blocks_sha256,
                segments: segments.map((seg) => ({
                    title: seg.title.trim(),
                    module_name: (seg.module_name || '').trim(),
                    submodule_name: (seg.submodule_name || '').trim(),
                    start_block: seg.start_block,
                    end_block: seg.end_block,
                })),
            };
            const res = await api.send<AiSplitApplyResponse>(
                `/prd/imports/${batchId}/candidates/${candidate.id}/ai-split/apply`,
                'POST',
                payload,
            );
            onApplied(res);
        } catch (e) {
            setError((e as Error).message || '应用 AI 拆分方案失败');
        } finally {
            setApplying(false);
        }
    }

    function updateSegment(index: number, patch: Partial<AiSplitSegment>) {
        setSegments((prev) => prev.map((seg, idx) => (idx === index ? { ...seg, ...patch } : seg)));
    }

    function removeSegment(index: number) {
        if (segments.length <= 2) return;
        setSegments((prev) => prev.filter((_, idx) => idx !== index));
    }

    function addSegment() {
        if (!preview || segments.length >= 20) return;
        const last = segments[segments.length - 1];
        const nextStart = Math.min(preview.total_blocks - 1, (last?.end_block ?? -1) + 1);
        setSegments((prev) => [
            ...prev,
            {
                title: `${candidate.title} - 分段 ${prev.length + 1}`,
                module_name: candidate.module_name || '',
                submodule_name: candidate.submodule_name || '',
                start_block: nextStart,
                end_block: preview.total_blocks - 1,
                reason: '',
                block_preview: [],
            },
        ]);
    }

    function getBlocksForSegment(seg: AiSplitSegment): AiSplitBlockPreview[] {
        if (
            !Number.isInteger(seg.start_block) ||
            !Number.isInteger(seg.end_block) ||
            seg.start_block > seg.end_block
        ) {
            return [];
        }
        const list: AiSplitBlockPreview[] = [];
        for (let idx = seg.start_block; idx <= seg.end_block; idx++) {
            const found = blockMap.get(idx);
            if (found) list.push(found);
        }
        return list;
    }

    return (
        <Modal title={`AI 智能拆分 · ${candidate.title}`} onClose={onClose} closeDisabled={busy}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <PrdAiServicePicker
                    api={api}
                    value={selection}
                    onChange={setSelection}
                    disabled={busy}
                />

                <Field label="拆分指导（可选）" hint="仅用于引导 AI 识别子功能边界，不会改写原正文、表格或图片。">
                    <textarea
                        rows={2}
                        maxLength={1000}
                        placeholder="例如：按操作按钮或独立子场景拆分为多个子功能"
                        value={instruction}
                        disabled={busy}
                        onChange={(e) => setInstruction(e.target.value)}
                    />
                </Field>

                <div className="prd-inline-actions" style={{ justifyContent: 'space-between' }}>
                    <span className="muted" style={{ fontSize: 12 }}>
                        当前候选正文块数：{(candidate.description.content || []).length}
                    </span>
                    <Button
                        type="button"
                        kind="primary"
                        disabled={busy || !selection.connection_id || !selection.model}
                        onClick={() => void handleGeneratePreview()}
                    >
                        <Sparkles size={14} />
                        {previewing ? '正在分析拆分方案…' : preview ? '重新生成拆分方案' : '生成拆分方案'}
                    </Button>
                </div>

                {previewing && <Busy text="AI 正在分析候选正文块结构，请稍候…" />}
                <ErrorBox error={error} onClose={() => setError('')} />

                {preview && (
                    <div>
                        <div className="prd-inline-actions" style={{ justifyContent: 'space-between' }}>
                            <div className="prd-ai-usage">
                                <span>共 {preview.total_blocks} 个正文块（索引 0 ~ {preview.total_blocks - 1}）</span>
                                <span>建议分段：{segments.length}</span>
                                <span>服务：{preview.usage.service_name} / {preview.usage.model}</span>
                                <span>耗时：{preview.usage.duration_ms}ms</span>
                            </div>
                            <Button
                                type="button"
                                disabled={busy || segments.length >= 20}
                                onClick={addSegment}
                            >
                                <Plus size={14} />新增分段
                            </Button>
                        </div>

                        {validationError && (
                            <div className="error-box" role="alert" style={{ marginTop: 6 }}>
                                <span>{validationError}</span>
                            </div>
                        )}

                        <div className="prd-ai-split-list">
                            {segments.map((seg, index) => {
                                const blocks = getBlocksForSegment(seg);
                                return (
                                    <div key={index} className="prd-ai-segment-card" data-testid={`ai-split-segment-${index}`}>
                                        <div className="prd-ai-segment-header">
                                            <div className="prd-inline-actions">
                                                <Badge tone="neutral">分段 #{index + 1}</Badge>
                                                <span className="muted" style={{ fontSize: 12 }}>
                                                    块 {seg.start_block} ~ {seg.end_block}
                                                    {Number.isInteger(seg.start_block) &&
                                                    Number.isInteger(seg.end_block) &&
                                                    seg.end_block >= seg.start_block
                                                        ? `（${seg.end_block - seg.start_block + 1} 块）`
                                                        : ''}
                                                </span>
                                            </div>
                                            <div className="prd-ai-segment-range">
                                                <label>
                                                    起始块
                                                    <input
                                                        type="number"
                                                        aria-label={`分段 ${index + 1} 起始块`}
                                                        min={0}
                                                        max={Math.max(0, preview.total_blocks - 1)}
                                                        value={Number.isNaN(seg.start_block) ? '' : seg.start_block}
                                                        disabled={busy}
                                                        onChange={(e) =>
                                                            updateSegment(index, {
                                                                start_block: e.target.value === '' ? NaN : Number(e.target.value),
                                                            })
                                                        }
                                                    />
                                                </label>
                                                <span>~</span>
                                                <label>
                                                    结束块
                                                    <input
                                                        type="number"
                                                        aria-label={`分段 ${index + 1} 结束块`}
                                                        min={0}
                                                        max={Math.max(0, preview.total_blocks - 1)}
                                                        value={Number.isNaN(seg.end_block) ? '' : seg.end_block}
                                                        disabled={busy}
                                                        onChange={(e) =>
                                                            updateSegment(index, {
                                                                end_block: e.target.value === '' ? NaN : Number(e.target.value),
                                                            })
                                                        }
                                                    />
                                                </label>
                                                {segments.length > 2 && (
                                                    <Button
                                                        type="button"
                                                        disabled={busy}
                                                        aria-label={`删除分段 ${index + 1}`}
                                                        onClick={() => removeSegment(index)}
                                                    >
                                                        <Trash2 size={13} />
                                                    </Button>
                                                )}
                                            </div>
                                        </div>

                                        <Field label={`分段 ${index + 1} 标题`}>
                                            <input
                                                aria-label={`分段 ${index + 1} 标题`}
                                                value={seg.title}
                                                maxLength={200}
                                                disabled={busy}
                                                onChange={(e) => updateSegment(index, { title: e.target.value })}
                                            />
                                        </Field>

                                        <div className="form-columns">
                                            <Field label={`分段 ${index + 1} 所属模块`}>
                                                <input
                                                    aria-label={`分段 ${index + 1} 所属模块`}
                                                    value={seg.module_name || ''}
                                                    maxLength={120}
                                                    placeholder="可选"
                                                    disabled={busy}
                                                    onChange={(e) => updateSegment(index, { module_name: e.target.value })}
                                                />
                                            </Field>
                                            <Field label={`分段 ${index + 1} 子模块`}>
                                                <input
                                                    aria-label={`分段 ${index + 1} 子模块`}
                                                    value={seg.submodule_name || ''}
                                                    maxLength={120}
                                                    placeholder="可选"
                                                    disabled={busy}
                                                    onChange={(e) => updateSegment(index, { submodule_name: e.target.value })}
                                                />
                                            </Field>
                                        </div>

                                        {seg.reason && (
                                            <div className="prd-ai-segment-reason">
                                                <b>拆分理由：</b>{seg.reason}
                                            </div>
                                        )}

                                        {!!blocks.length && (
                                            <ul className="prd-ai-block-list">
                                                {blocks.map((b) => (
                                                    <li key={b.index}>
                                                        <span className="prd-ai-block-idx">#{b.index}</span>
                                                        <Badge tone="neutral">{b.type}</Badge>
                                                        <span>{b.summary || '（空块）'}</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                <div className="form-footer" style={{ marginTop: 4 }}>
                    <Button type="button" disabled={busy} onClick={onClose}>
                        取消
                    </Button>
                    <Button
                        type="button"
                        kind="primary"
                        disabled={busy || !preview || Boolean(validationError)}
                        onClick={() => void handleApply()}
                    >
                        <CheckCircle2 size={14} />
                        {applying ? '正在应用拆分…' : '确认应用拆分'}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
