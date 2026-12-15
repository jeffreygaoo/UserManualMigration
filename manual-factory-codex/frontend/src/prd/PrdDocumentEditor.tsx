import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import PrdRichEditor from './PrdRichEditor';
import PrdSharedToolbar from './PrdSharedToolbar';
import type { PrdUploadScope } from './prdAssets';
import type { RichDoc } from './types';

export type PrdDocumentSection = 'preconditions' | 'description' | 'constraints';
export type PrdSectionValues = Record<PrdDocumentSection, RichDoc | null | undefined>;

export const PRD_DOCUMENT_SECTIONS: ReadonlyArray<{
    key: PrdDocumentSection;
    heading: string;
    label: string;
    placeholder: string;
}> = [
    {
        key: 'preconditions',
        heading: '一、前提条件',
        label: '前提条件',
        placeholder: '输入前提条件，无明确要求时填写「无」',
    },
    {
        key: 'description',
        heading: '二、需求说明',
        label: '需求说明',
        placeholder: '输入功能行为、操作流程或插入参数表……',
    },
    {
        key: 'constraints',
        heading: '三、约束及异常管理',
        label: '约束及异常管理',
        placeholder: '输入边界条件、异常提示及降级策略……',
    },
];

export interface PrdDocumentEditorProps {
    entityKey: string;
    values: PrdSectionValues;
    editable: boolean;
    uploadScope?: PrdUploadScope;
    issues?: Partial<Record<PrdDocumentSection, string[]>>;
    disabled?: boolean;
    wide?: boolean;
    showToolbar?: boolean;
    toolbarRightSlot?: ReactNode;
    onSectionChange: (section: PrdDocumentSection, value: RichDoc) => void;
    onActiveSectionChange?: (section: PrdDocumentSection) => void;
    onActiveEditorChange?: (editor: Editor | null, sectionLabel: string) => void;
    onUploadingChange?: (uploading: boolean) => void;
    flowTestId?: string;
}

export default function PrdDocumentEditor({
    entityKey,
    values,
    editable,
    uploadScope,
    issues,
    disabled = false,
    wide = false,
    showToolbar = true,
    toolbarRightSlot,
    onSectionChange,
    onActiveSectionChange,
    onActiveEditorChange,
    onUploadingChange,
    flowTestId = 'prd-doc-flow',
}: PrdDocumentEditorProps) {
    const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
    const [activeSection, setActiveSection] = useState<PrdDocumentSection | null>(null);
    const [focusedSection, setFocusedSection] = useState<PrdDocumentSection | null>(null);

    const activeSectionMeta = PRD_DOCUMENT_SECTIONS.find((s) => s.key === activeSection);
    const activeSectionLabel = activeSectionMeta?.label || '';

    // Clear stale editor references when switching entityKey or leaving editable mode
    useEffect(() => {
        setActiveEditor(null);
        setActiveSection(null);
        setFocusedSection(null);
        onActiveEditorChange?.(null, '');
    }, [entityKey, editable]);

    const handleFocusEditor = useCallback(
        (section: PrdDocumentSection, label: string, ed: Editor) => {
            if (ed.isDestroyed || !ed.isEditable) return;
            setActiveEditor(ed);
            setActiveSection(section);
            setFocusedSection(section);
            onActiveSectionChange?.(section);
            onActiveEditorChange?.(ed, label);
        },
        [onActiveSectionChange, onActiveEditorChange],
    );

    const handleDestroyEditor = useCallback(
        (ed: Editor) => {
            setActiveEditor((prev) => {
                if (prev === ed) {
                    onActiveEditorChange?.(null, '');
                    return null;
                }
                return prev;
            });
        },
        [onActiveEditorChange],
    );

    return (
        <div
            className={`prd-doc-editor-root ${wide ? 'prd-doc-wide' : ''} ${editable ? 'is-editable' : 'is-readonly'}`}
            data-testid="prd-document-editor"
            data-entity-key={entityKey}
            data-editable={editable ? 'true' : 'false'}
        >
            {editable && showToolbar && (
                <PrdSharedToolbar
                    editor={activeEditor}
                    entityKey={entityKey}
                    uploadScope={uploadScope}
                    activeSectionLabel={activeSectionLabel}
                    disabled={disabled}
                    onUploadingChange={onUploadingChange}
                    rightSlot={toolbarRightSlot}
                />
            )}

            <div className="prd-doc-flow" data-testid={flowTestId}>
                {PRD_DOCUMENT_SECTIONS.map((sec) => {
                    const sectionIssues = issues?.[sec.key] || [];
                    const isFocused = editable && focusedSection === sec.key;
                    return (
                        <section
                            key={sec.key}
                            className={`prd-doc-section ${isFocused ? 'is-focused' : ''}`}
                            data-section={sec.key}
                        >
                            <h4 className="prd-doc-section-title" contentEditable={false}>
                                {sec.heading}
                            </h4>
                            {sectionIssues.length > 0 && (
                                <div className="prd-doc-section-issues" role="alert">
                                    {sectionIssues.map((msg, idx) => (
                                        <span key={idx} className="prd-doc-section-issue-item">
                                            {msg}
                                        </span>
                                    ))}
                                </div>
                            )}
                            <PrdRichEditor
                                identity={`${entityKey}-${sec.key}`}
                                entityKey={entityKey}
                                value={values[sec.key]}
                                onChange={(doc) => onSectionChange(sec.key, doc)}
                                editable={editable && !disabled}
                                uploadScope={uploadScope}
                                label={sec.label}
                                placeholder={editable ? sec.placeholder : undefined}
                                hideToolbar
                                autoGrow
                                onFocusEditor={(ed) => handleFocusEditor(sec.key, sec.label, ed)}
                                onBlurEditor={() => {
                                    setFocusedSection((cur) => (cur === sec.key ? null : cur));
                                }}
                                onDestroyEditor={handleDestroyEditor}
                                onUploadingChange={onUploadingChange}
                            />
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
