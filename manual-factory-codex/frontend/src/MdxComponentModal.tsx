import { useState } from 'react';
import { Button, Field, Modal } from './ui';
import type { MdxComponentData, MdxComponentMatch } from './mdxEdit';

interface ChapterRoute {
    slug: string;
    title: string;
}

const TITLES: Record<MdxComponentMatch['kind'], string> = {
    hero: '编辑首页横幅（DocHero）',
    card: '编辑导航卡片（DocCard）',
    step: '编辑步骤项（StepItem）',
    tab: '编辑选项卡（TabItem）',
    admonition: '编辑提示块（Admonition）',
    badge: '编辑状态徽章（Badge）',
};

export default function MdxComponentModal({
    match,
    chapters,
    readOnly,
    onApply,
    onLocate,
    onClose,
}: {
    match: MdxComponentMatch;
    chapters: ChapterRoute[];
    readOnly: boolean;
    onApply: (updated: MdxComponentData) => void;
    onLocate: () => void;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState<MdxComponentData>(() => ({ ...match.data }));

    function submit(e: React.FormEvent) {
        e.preventDefault();
        if (readOnly) return;
        onApply(draft);
    }

    return (
        <Modal title={TITLES[match.kind]} onClose={onClose}>
            {readOnly && (
                <p className="notice">
                    当前源码处于保护或只读状态。请先勾选“启用受限源码编辑”后再应用修改，或点击“定位到源码”查看原文。
                </p>
            )}
            <datalist id="mdx-chapter-routes">
                {chapters.map(c => (
                    <option key={c.slug} value={c.slug}>
                        {c.title}
                    </option>
                ))}
            </datalist>
            <form className="mdx-edit-form" onSubmit={submit}>
                {draft.kind === 'hero' && (
                    <>
                        <Field label="顶部徽章（badgeText）">
                            <input
                                disabled={readOnly}
                                value={draft.badgeText}
                                onChange={e => setDraft({ ...draft, badgeText: e.target.value })}
                            />
                        </Field>
                        <div className="mdx-edit-row">
                            <Field label="主标题（title）">
                                <input
                                    disabled={readOnly}
                                    value={draft.title}
                                    onChange={e => setDraft({ ...draft, title: e.target.value })}
                                />
                            </Field>
                            <Field label="高亮标题（highlightText）">
                                <input
                                    disabled={readOnly}
                                    value={draft.highlightText}
                                    onChange={e => setDraft({ ...draft, highlightText: e.target.value })}
                                />
                            </Field>
                        </div>
                        <Field label="副标题（subtitle）">
                            <textarea
                                rows={3}
                                disabled={readOnly}
                                value={draft.subtitle}
                                onChange={e => setDraft({ ...draft, subtitle: e.target.value })}
                            />
                        </Field>
                        <div className="mdx-edit-row">
                            <Field label="主按钮文字">
                                <input
                                    disabled={readOnly}
                                    value={draft.primaryText}
                                    onChange={e => setDraft({ ...draft, primaryText: e.target.value })}
                                />
                            </Field>
                            <Field label="主按钮链接（可选择章节地址）">
                                <input
                                    list="mdx-chapter-routes"
                                    disabled={readOnly}
                                    value={draft.primaryHref}
                                    onChange={e => setDraft({ ...draft, primaryHref: e.target.value })}
                                />
                            </Field>
                        </div>
                        <div className="mdx-edit-row">
                            <Field label="次按钮文字">
                                <input
                                    disabled={readOnly}
                                    value={draft.secondaryText}
                                    onChange={e => setDraft({ ...draft, secondaryText: e.target.value })}
                                />
                            </Field>
                            <Field label="次按钮链接（可选择章节地址）">
                                <input
                                    list="mdx-chapter-routes"
                                    disabled={readOnly}
                                    value={draft.secondaryHref}
                                    onChange={e => setDraft({ ...draft, secondaryHref: e.target.value })}
                                />
                            </Field>
                        </div>
                    </>
                )}

                {draft.kind === 'card' && (
                    <>
                        <div className="mdx-edit-row">
                            <Field label="卡片标题（title）">
                                <input
                                    required
                                    disabled={readOnly}
                                    value={draft.title}
                                    onChange={e => setDraft({ ...draft, title: e.target.value })}
                                />
                            </Field>
                            <Field label="角标徽章（badge，选填）">
                                <input
                                    disabled={readOnly}
                                    value={draft.badge}
                                    onChange={e => setDraft({ ...draft, badge: e.target.value })}
                                />
                            </Field>
                        </div>
                        <Field label="卡片说明（description）">
                            <textarea
                                rows={3}
                                disabled={readOnly}
                                value={draft.description}
                                onChange={e => setDraft({ ...draft, description: e.target.value })}
                            />
                        </Field>
                        <div className="mdx-edit-row">
                            <Field label="跳转地址（href）">
                                <input
                                    list="mdx-chapter-routes"
                                    disabled={readOnly}
                                    value={draft.href}
                                    onChange={e => setDraft({ ...draft, href: e.target.value })}
                                />
                            </Field>
                            <Field label="链接文案（actionText）">
                                <input
                                    disabled={readOnly}
                                    value={draft.actionText}
                                    onChange={e => setDraft({ ...draft, actionText: e.target.value })}
                                />
                            </Field>
                        </div>
                        <Field label="图标标识（icon，选填）">
                            <input
                                disabled={readOnly}
                                value={draft.icon}
                                onChange={e => setDraft({ ...draft, icon: e.target.value })}
                            />
                        </Field>
                    </>
                )}

                {draft.kind === 'step' && (
                    <>
                        <Field label="步骤标题（title）">
                            <input
                                required
                                disabled={readOnly}
                                value={draft.title}
                                onChange={e => setDraft({ ...draft, title: e.target.value })}
                            />
                        </Field>
                        <Field label="步骤内容（支持 Markdown 与代码块）">
                            <textarea
                                rows={8}
                                spellCheck={false}
                                disabled={readOnly}
                                value={draft.body}
                                onChange={e => setDraft({ ...draft, body: e.target.value })}
                            />
                        </Field>
                    </>
                )}

                {draft.kind === 'tab' && (
                    <>
                        <div className="mdx-edit-row">
                            <Field label="显示名称（label）">
                                <input
                                    required
                                    disabled={readOnly}
                                    value={draft.label}
                                    onChange={e => setDraft({ ...draft, label: e.target.value })}
                                />
                            </Field>
                            <Field label="标识值（value）">
                                <input
                                    required
                                    disabled={readOnly}
                                    value={draft.value}
                                    onChange={e => setDraft({ ...draft, value: e.target.value })}
                                />
                            </Field>
                        </div>
                        <label className="check-line">
                            <input
                                type="checkbox"
                                disabled={readOnly}
                                checked={draft.isDefault}
                                onChange={e => setDraft({ ...draft, isDefault: e.target.checked })}
                            />
                            设为默认选项卡（default）
                        </label>
                        <Field label="选项卡内容（支持 Markdown 与代码块）">
                            <textarea
                                rows={8}
                                spellCheck={false}
                                disabled={readOnly}
                                value={draft.body}
                                onChange={e => setDraft({ ...draft, body: e.target.value })}
                            />
                        </Field>
                    </>
                )}

                {draft.kind === 'admonition' && (
                    <>
                        <div className="mdx-edit-row">
                            <Field label="提示类型">
                                <select
                                    disabled={readOnly}
                                    value={draft.type}
                                    onChange={e =>
                                        setDraft({ ...draft, type: e.target.value as typeof draft.type })
                                    }
                                >
                                    <option value="tip">tip（提示）</option>
                                    <option value="info">info（说明）</option>
                                    <option value="note">note（备注）</option>
                                    <option value="warning">warning（警告）</option>
                                    <option value="caution">caution（注意）</option>
                                    <option value="danger">danger（危险）</option>
                                </select>
                            </Field>
                            <Field label="自定义标题（留空使用默认标题）">
                                <input
                                    disabled={readOnly}
                                    value={draft.title}
                                    onChange={e => setDraft({ ...draft, title: e.target.value })}
                                />
                            </Field>
                        </div>
                        <Field label="提示内容（支持 Markdown）">
                            <textarea
                                rows={5}
                                spellCheck={false}
                                disabled={readOnly}
                                value={draft.body}
                                onChange={e => setDraft({ ...draft, body: e.target.value })}
                            />
                        </Field>
                    </>
                )}

                {draft.kind === 'badge' && (
                    <div className="mdx-edit-row">
                        <Field label="徽章文字">
                            <input
                                required
                                disabled={readOnly}
                                value={draft.text}
                                onChange={e => setDraft({ ...draft, text: e.target.value })}
                            />
                        </Field>
                        <Field label="样式风格（variant）">
                            <select
                                disabled={readOnly}
                                value={draft.variant}
                                onChange={e =>
                                    setDraft({ ...draft, variant: e.target.value as typeof draft.variant })
                                }
                            >
                                <option value="default">default（默认）</option>
                                <option value="info">info（信息蓝）</option>
                                <option value="primary">primary（主色）</option>
                                <option value="success">success（成功绿）</option>
                                <option value="warning">warning（警告黄）</option>
                                <option value="danger">danger（危险红）</option>
                            </select>
                        </Field>
                    </div>
                )}

                <div className="form-footer">
                    <Button type="button" onClick={onLocate}>
                        定位到源码
                    </Button>
                    <Button type="submit" kind="primary" disabled={readOnly}>
                        应用到源码
                    </Button>
                </div>
            </form>
        </Modal>
    );
}
