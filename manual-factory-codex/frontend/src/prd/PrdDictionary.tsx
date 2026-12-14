import { useEffect, useMemo, useState } from 'react';
import { Copy, Edit3, Eye, Lock, Plus, Power, SlidersHorizontal, Trash2, Layers } from 'lucide-react';
import { Api } from '../api';
import { Badge, Button, Busy, Empty, ErrorBox, Field, Modal, useDialog } from '../ui';
import './prd.css';
import type { PrdImportRuleConfig, PrdImportRuleTemplate, PrdProductLine } from './types';
import { DEFAULT_IMPORT_RULE_CONFIG } from './types';

export function parseRuleTerms(raw: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of raw.split(/[\n,，、]+/)) {
        const trimmed = part.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out;
}

function formatRuleTerms(items: string[] | undefined): string {
    return (items || []).join('\n');
}

type RuleFormText = Record<keyof PrdImportRuleConfig, string>;

const RULE_FIELDS: Array<{
    key: keyof PrdImportRuleConfig;
    label: string;
    hint: string;
    required?: boolean;
}> = [
    {
        key: 'preconditions_headings',
        label: '前提条件同义词',
        hint: '必填（至少 1 项），每行或用逗号分隔，如：前提条件、前置条件',
        required: true,
    },
    {
        key: 'description_headings',
        label: '需求说明同义词',
        hint: '必填（至少 1 项），每行或用逗号分隔，如：需求说明、功能说明',
        required: true,
    },
    {
        key: 'constraints_headings',
        label: '约束及异常管理同义词',
        hint: '必填（至少 1 项），每行或用逗号分隔，如：约束及异常管理、异常处理',
        required: true,
    },
    {
        key: 'historical_description_headings',
        label: '历史章节归入需求说明标题',
        hint: '历史文档中自动归入「需求说明」的子标题，如：页面字段、操作说明',
    },
    {
        key: 'container_ignore_headings',
        label: '容器忽略标题',
        hint: '提取模块/子模块路径时自动跳过的容器级标题，如：功能需求、需求说明',
    },
    {
        key: 'not_developed_keywords',
        label: '未开发状态关键词',
        hint: '文件名或标题命中时自动标记为「未开发」',
    },
    {
        key: 'pending_confirmation_keywords',
        label: '待确认状态关键词',
        hint: '文件名或标题命中时自动标记为「待确认」',
    },
];

function configToText(cfg: PrdImportRuleConfig): RuleFormText {
    return {
        preconditions_headings: formatRuleTerms(cfg.preconditions_headings),
        description_headings: formatRuleTerms(cfg.description_headings),
        constraints_headings: formatRuleTerms(cfg.constraints_headings),
        historical_description_headings: formatRuleTerms(cfg.historical_description_headings),
        container_ignore_headings: formatRuleTerms(cfg.container_ignore_headings),
        not_developed_keywords: formatRuleTerms(cfg.not_developed_keywords),
        pending_confirmation_keywords: formatRuleTerms(cfg.pending_confirmation_keywords),
    };
}

function textToConfig(text: RuleFormText): PrdImportRuleConfig {
    return {
        preconditions_headings: parseRuleTerms(text.preconditions_headings),
        description_headings: parseRuleTerms(text.description_headings),
        constraints_headings: parseRuleTerms(text.constraints_headings),
        historical_description_headings: parseRuleTerms(text.historical_description_headings),
        container_ignore_headings: parseRuleTerms(text.container_ignore_headings),
        not_developed_keywords: parseRuleTerms(text.not_developed_keywords),
        pending_confirmation_keywords: parseRuleTerms(text.pending_confirmation_keywords),
    };
}

export default function PrdDictionary({ api }: { api: Api }) {
    const dialog = useDialog();
    const [tab, setTab] = useState<'lines' | 'rules'>('lines');
    const [lines, setLines] = useState<PrdProductLine[]>([]);
    const [rules, setRules] = useState<PrdImportRuleTemplate[]>([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Product line modal state
    const [lineModalMode, setLineModalMode] = useState<'create' | 'edit' | null>(null);
    const [editingLine, setEditingLine] = useState<PrdProductLine | null>(null);
    const [plName, setPlName] = useState('');
    const [plPrefix, setPlPrefix] = useState('');
    const [plPosition, setPlPosition] = useState('');
    const [plEnabled, setPlEnabled] = useState(true);

    // Import rule modal state
    const [ruleModalMode, setRuleModalMode] = useState<'create' | 'edit' | 'view' | null>(null);
    const [editingRule, setEditingRule] = useState<PrdImportRuleTemplate | null>(null);
    const [ruleName, setRuleName] = useState('');
    const [ruleDesc, setRuleDesc] = useState('');
    const [ruleEnabled, setRuleEnabled] = useState(true);
    const [ruleText, setRuleText] = useState<RuleFormText>(() => configToText(DEFAULT_IMPORT_RULE_CONFIG));
    const [showJsonPreview, setShowJsonPreview] = useState(true);

    const reloadAll = async () => {
        try {
            const [plList, ruleList] = await Promise.all([
                api.get<PrdProductLine[]>('/prd/product-lines?include_disabled=true'),
                api.get<PrdImportRuleTemplate[]>('/prd/import-rules?include_disabled=true'),
            ]);
            setLines(plList);
            setRules(ruleList);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void reloadAll();
    }, [api]);

    const parsedRuleConfig = useMemo(() => textToConfig(ruleText), [ruleText]);

    function openCreateLine() {
        setEditingLine(null);
        setPlName('');
        setPlPrefix('');
        const nextPos = lines.length ? Math.max(...lines.map((l) => l.position)) + 1 : 0;
        setPlPosition(String(nextPos));
        setPlEnabled(true);
        setError('');
        setLineModalMode('create');
    }

    function openEditLine(line: PrdProductLine) {
        setEditingLine(line);
        setPlName(line.name);
        setPlPrefix(line.code_prefix);
        setPlPosition(String(line.position));
        setPlEnabled(line.enabled !== false);
        setError('');
        setLineModalMode('edit');
    }

    async function saveProductLine(e: React.FormEvent) {
        e.preventDefault();
        const trimmedName = plName.trim();
        if (!trimmedName) return;
        const posNum = plPosition.trim() === '' ? null : Number(plPosition);
        if (posNum !== null && (!Number.isInteger(posNum) || posNum < 0)) {
            setError('排序值须为非负整数。');
            return;
        }
        setBusy(true);
        setError('');
        setNotice('');
        try {
            if (lineModalMode === 'create') {
                const prefix = plPrefix.trim().toUpperCase();
                if (!/^[A-Z][A-Z0-9]{1,11}$/.test(prefix)) {
                    setError('编号前缀须以大写字母开头，由 2–12 位大写字母或数字组成（如 AI、HPC、AGENT）。');
                    setBusy(false);
                    return;
                }
                const created = await api.send<PrdProductLine>('/prd/product-lines', 'POST', {
                    name: trimmedName,
                    code_prefix: prefix,
                    position: posNum,
                    enabled: plEnabled,
                });
                setNotice(`已新增产品线「${created.name}」（前缀 ${created.code_prefix} 已锁定）。`);
            } else if (lineModalMode === 'edit' && editingLine) {
                const updated = await api.send<PrdProductLine>(`/prd/product-lines/${editingLine.id}`, 'PUT', {
                    name: trimmedName,
                    position: posNum,
                    enabled: plEnabled,
                });
                setNotice(`已更新产品线「${updated.name}」。`);
            }
            setLineModalMode(null);
            await reloadAll();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function toggleLineEnabled(line: PrdProductLine) {
        const nextEnabled = line.enabled === false;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send<PrdProductLine>(`/prd/product-lines/${line.id}`, 'PUT', { enabled: nextEnabled });
            setNotice(`产品线「${line.name}」已${nextEnabled ? '启用' : '停用'}。`);
            await reloadAll();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function deleteLine(line: PrdProductLine) {
        const canDel = line.can_delete ?? (line.requirement_count === 0 && (line.batch_count ?? 0) === 0);
        if (!canDel) return;
        if (!(await dialog.confirm({ title: '删除产品线', message: `确认删除产品线「${line.name}」（前缀 ${line.code_prefix}）？删除后不可恢复。`, tone: 'danger' }))) return;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send(`/prd/product-lines/${line.id}`, 'DELETE', {});
            setNotice(`已删除产品线「${line.name}」。`);
            await reloadAll();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function openCreateRule(source?: PrdImportRuleTemplate) {
        setEditingRule(null);
        setRuleName(source ? `${source.name}（副本）` : '');
        setRuleDesc(source ? source.description : '');
        setRuleEnabled(true);
        setRuleText(configToText(source ? source.rules : DEFAULT_IMPORT_RULE_CONFIG));
        setShowJsonPreview(true);
        setError('');
        setRuleModalMode('create');
    }

    function openEditRule(tpl: PrdImportRuleTemplate) {
        setEditingRule(tpl);
        setRuleName(tpl.name);
        setRuleDesc(tpl.description);
        setRuleEnabled(tpl.enabled);
        setRuleText(configToText(tpl.rules));
        setShowJsonPreview(true);
        setError('');
        setRuleModalMode(tpl.is_builtin ? 'view' : 'edit');
    }

    function openViewRule(tpl: PrdImportRuleTemplate) {
        setEditingRule(tpl);
        setRuleName(tpl.name);
        setRuleDesc(tpl.description);
        setRuleEnabled(tpl.enabled);
        setRuleText(configToText(tpl.rules));
        setShowJsonPreview(true);
        setError('');
        setRuleModalMode('view');
    }

    async function saveRuleTemplate(e: React.FormEvent) {
        e.preventDefault();
        if (ruleModalMode === 'view') {
            setRuleModalMode(null);
            return;
        }
        const trimmedName = ruleName.trim();
        if (!trimmedName) return;
        const cfg = textToConfig(ruleText);
        if (!cfg.preconditions_headings.length || !cfg.description_headings.length || !cfg.constraints_headings.length) {
            setError('前提条件、需求说明、约束及异常管理同义词均至少填写 1 个词条。');
            return;
        }
        setBusy(true);
        setError('');
        setNotice('');
        try {
            if (ruleModalMode === 'create') {
                const created = await api.send<PrdImportRuleTemplate>('/prd/import-rules', 'POST', {
                    name: trimmedName,
                    description: ruleDesc.trim(),
                    rules: cfg,
                    enabled: ruleEnabled,
                });
                setNotice(`已新建导入规则模板「${created.name}」。`);
            } else if (ruleModalMode === 'edit' && editingRule) {
                const updated = await api.send<PrdImportRuleTemplate>(`/prd/import-rules/${editingRule.id}`, 'PUT', {
                    name: trimmedName,
                    description: ruleDesc.trim(),
                    rules: cfg,
                    enabled: ruleEnabled,
                });
                setNotice(`已更新导入规则模板「${updated.name}」。`);
            }
            setRuleModalMode(null);
            await reloadAll();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function toggleRuleEnabled(tpl: PrdImportRuleTemplate) {
        if (tpl.is_builtin) return;
        const nextEnabled = !tpl.enabled;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send<PrdImportRuleTemplate>(`/prd/import-rules/${tpl.id}`, 'PUT', { enabled: nextEnabled });
            setNotice(`导入规则模板「${tpl.name}」已${nextEnabled ? '启用' : '停用'}。`);
            await reloadAll();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function deleteRule(tpl: PrdImportRuleTemplate) {
        if (tpl.is_builtin || !tpl.can_delete) return;
        if (!(await dialog.confirm({ title: '删除导入规则模板', message: `确认删除导入规则模板「${tpl.name}」？`, tone: 'danger' }))) return;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await api.send(`/prd/import-rules/${tpl.id}`, 'DELETE', {});
            setNotice(`已删除导入规则模板「${tpl.name}」。`);
            await reloadAll();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="page">
            <div className="page-heading">
                <div>
                    <span className="eyebrow">PRD ADMIN DICTIONARY</span>
                    <h1>字典管理</h1>
                    <p>集中维护标准需求库的产品线目录与 Word 需求导入规则模板，变更即时生效且兼容历史数据追溯。</p>
                </div>
                <div className="prd-inline-actions">
                    {tab === 'lines' ? (
                        <Button kind="primary" disabled={busy} onClick={openCreateLine}>
                            <Plus size={15} />新增产品线
                        </Button>
                    ) : (
                        <Button kind="primary" disabled={busy} onClick={() => openCreateRule()}>
                            <Plus size={15} />新建规则模板
                        </Button>
                    )}
                </div>
            </div>

            <div className="prd-tabs" role="tablist" aria-label="字典管理页签">
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'lines'}
                    className={tab === 'lines' ? 'active' : ''}
                    onClick={() => setTab('lines')}
                >
                    <Layers size={14} /> 产品线管理 ({lines.length})
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'rules'}
                    className={tab === 'rules' ? 'active' : ''}
                    onClick={() => setTab('rules')}
                >
                    <SlidersHorizontal size={14} /> 导入规则模板 ({rules.length})
                </button>
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <p role="status">{notice}</p>}

            {loading ? (
                <Busy />
            ) : tab === 'lines' ? (
                <div className="prd-card">
                    <h3>产品线列表</h3>
                    {!lines.length ? (
                        <Empty title="暂无产品线">点击右上角「新增产品线」配置标准需求库的产品线目录。</Empty>
                    ) : (
                        <div className="prd-list">
                            {lines.map((line) => {
                                const enabled = line.enabled !== false;
                                const canDel = line.can_delete ?? (line.requirement_count === 0 && (line.batch_count ?? 0) === 0);
                                return (
                                    <div key={line.id} className="prd-row">
                                        <div className="prd-row-main">
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                <b>{line.name}</b>
                                                <Badge tone="neutral">
                                                    <Lock size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
                                                    前缀 {line.code_prefix}
                                                </Badge>
                                                <Badge tone={enabled ? 'green' : 'neutral'}>{enabled ? '已启用' : '已停用'}</Badge>
                                            </div>
                                            <div className="prd-row-meta">
                                                <span>排序：{line.position}</span>
                                                <span>关联标准需求：{line.requirement_count} 条</span>
                                                <span>关联导入批次：{line.batch_count ?? 0} 个</span>
                                                {!canDel && <span style={{ color: '#92400e' }}>已有引用记录，建议停用而非删除</span>}
                                            </div>
                                        </div>
                                        <div className="prd-inline-actions">
                                            <Button type="button" disabled={busy} onClick={() => openEditLine(line)}>
                                                <Edit3 size={14} />编辑
                                            </Button>
                                            <Button type="button" disabled={busy} onClick={() => void toggleLineEnabled(line)}>
                                                <Power size={14} />{enabled ? '停用' : '启用'}
                                            </Button>
                                            <Button
                                                type="button"
                                                disabled={busy || !canDel}
                                                title={canDel ? '删除空产品线' : '已被需求或导入批次引用，不可删除，请改用停用'}
                                                onClick={() => void deleteLine(line)}
                                            >
                                                <Trash2 size={14} />删除
                                            </Button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            ) : (
                <div className="prd-card">
                    <h3>Word 导入规则模板</h3>
                    {!rules.length ? (
                        <Empty title="暂无导入规则模板">可新建自定义规则模板以适配不同客户的 Word 需规标题风格。</Empty>
                    ) : (
                        <div className="prd-list">
                            {rules.map((tpl) => (
                                <div key={tpl.id} className="prd-row">
                                    <div className="prd-row-main">
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                            <b>{tpl.name}</b>
                                            <Badge tone={tpl.is_builtin ? 'amber' : 'neutral'}>{tpl.is_builtin ? '内置模板' : '自定义'}</Badge>
                                            <Badge tone={tpl.enabled ? 'green' : 'neutral'}>{tpl.enabled ? '已启用' : '已停用'}</Badge>
                                        </div>
                                        <div className="prd-row-meta">
                                            <span>{tpl.description || '无说明'}</span>
                                            <span>已用批次：{tpl.batch_count}</span>
                                            <span>
                                                三节同义词：{tpl.rules.preconditions_headings.length} / {tpl.rules.description_headings.length} / {tpl.rules.constraints_headings.length}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="prd-inline-actions">
                                        {tpl.is_builtin ? (
                                            <>
                                                <Button type="button" disabled={busy} onClick={() => openViewRule(tpl)}>
                                                    <Eye size={14} />查看规则
                                                </Button>
                                                <Button type="button" disabled={busy} onClick={() => openCreateRule(tpl)}>
                                                    <Copy size={14} />复制为自定义
                                                </Button>
                                            </>
                                        ) : (
                                            <>
                                                <Button type="button" disabled={busy} onClick={() => openEditRule(tpl)}>
                                                    <Edit3 size={14} />编辑
                                                </Button>
                                                <Button type="button" disabled={busy} onClick={() => openCreateRule(tpl)}>
                                                    <Copy size={14} />复制
                                                </Button>
                                                <Button type="button" disabled={busy} onClick={() => void toggleRuleEnabled(tpl)}>
                                                    <Power size={14} />{tpl.enabled ? '停用' : '启用'}
                                                </Button>
                                                <Button
                                                    type="button"
                                                    disabled={busy || !tpl.can_delete}
                                                    title={tpl.can_delete ? '删除自定义规则模板' : '已被导入批次引用，不可删除，请改用停用'}
                                                    onClick={() => void deleteRule(tpl)}
                                                >
                                                    <Trash2 size={14} />删除
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {lineModalMode && (
                <Modal
                    title={lineModalMode === 'create' ? '新增产品线' : `编辑产品线：${editingLine?.name || ''}`}
                    closeDisabled={busy}
                    onClose={() => setLineModalMode(null)}
                >
                    <form onSubmit={saveProductLine}>
                        <Field label="产品线名称">
                            <input
                                required
                                maxLength={60}
                                value={plName}
                                onChange={(e) => setPlName(e.target.value)}
                                placeholder="例如：数据治理平台"
                            />
                        </Field>
                        <Field
                            label="编号前缀"
                            hint={
                                lineModalMode === 'edit'
                                    ? '编号前缀创建后已锁定，不可修改。'
                                    : '2–12 位大写字母/数字（首字符为大写字母），如 AI、HPC、DATA，创建后锁定不可改。'
                            }
                        >
                            <input
                                required
                                maxLength={12}
                                value={plPrefix}
                                readOnly={lineModalMode === 'edit'}
                                disabled={lineModalMode === 'edit'}
                                onChange={(e) => setPlPrefix(e.target.value.toUpperCase())}
                                placeholder="如：DATA"
                            />
                        </Field>
                        <div className="form-columns">
                            <Field label="排序序号" hint="数值越小排在越前面">
                                <input
                                    type="number"
                                    min={0}
                                    value={plPosition}
                                    onChange={(e) => setPlPosition(e.target.value)}
                                />
                            </Field>
                            <Field label="启用状态">
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                                    <input
                                        type="checkbox"
                                        checked={plEnabled}
                                        onChange={(e) => setPlEnabled(e.target.checked)}
                                    />
                                    <span>{plEnabled ? '启用（在标准需求库与导入中可选）' : '停用（仅保留历史追溯）'}</span>
                                </label>
                            </Field>
                        </div>
                        <div className="form-footer" style={{ marginTop: 12 }}>
                            <Button type="button" disabled={busy} onClick={() => setLineModalMode(null)}>取消</Button>
                            <Button type="submit" kind="primary" disabled={busy}>
                                {busy ? '保存中…' : lineModalMode === 'create' ? '确认新增' : '保存修改'}
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}

            {ruleModalMode && (
                <Modal
                    title={
                        ruleModalMode === 'view'
                            ? `查看内置规则模板：${editingRule?.name || ''}`
                            : ruleModalMode === 'edit'
                              ? `编辑导入规则模板：${editingRule?.name || ''}`
                              : '新建导入规则模板'
                    }
                    closeDisabled={busy}
                    onClose={() => setRuleModalMode(null)}
                >
                    <form onSubmit={saveRuleTemplate}>
                        <Field label="模板名称">
                            <input
                                required
                                maxLength={80}
                                value={ruleName}
                                disabled={ruleModalMode === 'view'}
                                onChange={(e) => setRuleName(e.target.value)}
                                placeholder="例如：某金融客户历史 Word 解析规则"
                            />
                        </Field>
                        <Field label="模板说明">
                            <input
                                maxLength={300}
                                value={ruleDesc}
                                disabled={ruleModalMode === 'view'}
                                onChange={(e) => setRuleDesc(e.target.value)}
                                placeholder="说明适用的文档标题风格或客户范围（选填）"
                            />
                        </Field>
                        {ruleModalMode !== 'view' && (
                            <Field label="启用状态">
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <input
                                        type="checkbox"
                                        checked={ruleEnabled}
                                        onChange={(e) => setRuleEnabled(e.target.checked)}
                                    />
                                    <span>{ruleEnabled ? '启用（上传 Word 时可选）' : '停用'}</span>
                                </label>
                            </Field>
                        )}
                        <div className="prd-dict-rule-grid">
                            {RULE_FIELDS.map((rf) => (
                                <Field key={rf.key} label={rf.label} hint={rf.hint}>
                                    <textarea
                                        rows={2}
                                        disabled={ruleModalMode === 'view'}
                                        value={ruleText[rf.key]}
                                        onChange={(e) =>
                                            setRuleText((prev) => ({
                                                ...prev,
                                                [rf.key]: e.target.value,
                                            }))
                                        }
                                    />
                                </Field>
                            ))}
                        </div>
                        <div style={{ marginTop: 10 }}>
                            <div className="prd-inline-actions" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                                <strong style={{ fontSize: 12 }}>规则 JSON 预览</strong>
                                <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => setShowJsonPreview((v) => !v)}
                                >
                                    {showJsonPreview ? '收起预览' : '展开预览'}
                                </button>
                            </div>
                            {showJsonPreview && (
                                <pre className="prd-diff-box" style={{ maxHeight: 180, overflowY: 'auto', margin: 0 }}>
                                    {JSON.stringify(parsedRuleConfig, null, 2)}
                                </pre>
                            )}
                        </div>
                        <div className="form-footer" style={{ marginTop: 12 }}>
                            {ruleModalMode === 'view' && editingRule ? (
                                <>
                                    <Button type="button" onClick={() => setRuleModalMode(null)}>关闭</Button>
                                    <Button type="button" kind="primary" onClick={() => openCreateRule(editingRule)}>
                                        <Copy size={14} />复制为自定义模板
                                    </Button>
                                </>
                            ) : (
                                <>
                                    <Button type="button" disabled={busy} onClick={() => setRuleModalMode(null)}>取消</Button>
                                    <Button type="submit" kind="primary" disabled={busy}>
                                        {busy ? '保存中…' : ruleModalMode === 'create' ? '创建规则模板' : '保存修改'}
                                    </Button>
                                </>
                            )}
                        </div>
                    </form>
                </Modal>
            )}
        </div>
    );
}
