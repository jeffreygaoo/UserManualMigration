import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Button, Modal } from '../ui';
import type { RichDoc } from './types';
import { EMPTY_RICH_DOC } from './types';

export type PrdEditorSessionStatus = 'clean' | 'dirty' | 'saving' | 'error' | 'conflict';

export type PrdSaveContext<T> = {
    entityKey: string;
    requestSeq: number;
    changeSeq: number;
    snapshot: T;
    revision: number;
};

export type PrdSaveOutcome<T, R = void> = {
    baseline?: T;
    revision?: number;
    result?: R;
};

export type PrdRunSaveResult<R = void> =
    | { ok: true; result?: R; stillDirty: boolean }
    | { ok: false; skipped?: boolean; stale?: boolean; conflict?: boolean; error?: unknown };

export type PrdLeaveChoice = 'save' | 'discard' | 'cancel';

export type PrdLeaveDialogLike = {
    confirm: (options: string | { title?: string; message: string; confirmText?: string; cancelText?: string; tone?: 'default' | 'danger' }) => Promise<boolean>;
    chooseLeave?: (options: { title: string; message: string; saveLabel?: string; discardLabel?: string; cancelLabel?: string }) => Promise<PrdLeaveChoice>;
};

export type PrdLeaveOptions = {
    title?: string;
    message?: string;
    saveLabel?: string;
    discardLabel?: string;
    cancelLabel?: string;
};

/**
 * Normalize a RichDoc so that all representations of an empty Tiptap document
 * compare identically (null, undefined, {type:'doc'}, {type:'doc', content:[]},
 * {type:'doc', content:[{type:'paragraph'}]}, {type:'doc', content:[{type:'paragraph', content:[]}]}).
 */
export function normalizeRichDoc(doc: RichDoc | null | undefined): RichDoc {
    if (!doc || typeof doc !== 'object' || doc.type !== 'doc') {
        return EMPTY_RICH_DOC;
    }
    const content = Array.isArray(doc.content) ? doc.content : [];
    if (content.length === 0) {
        return EMPTY_RICH_DOC;
    }
    if (content.length === 1) {
        const first = content[0];
        if (
            first &&
            typeof first === 'object' &&
            first.type === 'paragraph' &&
            (!Array.isArray(first.content) || first.content.length === 0)
        ) {
            return EMPTY_RICH_DOC;
        }
    }
    return doc;
}

function isRichDocCandidate(val: unknown): val is RichDoc {
    return Boolean(val && typeof val === 'object' && (val as Record<string, unknown>).type === 'doc');
}

function normalizeForCompare(value: unknown): unknown {
    if (value === null || value === undefined) return null;
    if (isRichDocCandidate(value)) {
        const normalized = normalizeRichDoc(value);
        return normalizeObjectKeys(normalized);
    }
    if (Array.isArray(value)) {
        return value.map(normalizeForCompare);
    }
    if (typeof value === 'object') {
        return normalizeObjectKeys(value as Record<string, unknown>);
    }
    return value;
}

function normalizeObjectKeys(obj: Record<string, unknown>): Record<string, unknown> {
    const keys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const k of keys) {
        const v = obj[k];
        if (v === undefined) continue;
        out[k] = normalizeForCompare(v);
    }
    return out;
}

export function canonicalSerialize(value: unknown): string {
    return JSON.stringify(normalizeForCompare(value));
}

export function isConflictError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { status?: number; code?: string };
    return (
        e.status === 409 ||
        e.code === 'REVISION_CONFLICT' ||
        e.code === 'PRD_VERSION_CONFLICT' ||
        e.code === 'PRD_REVISION_CONFLICT' ||
        e.code === 'CONFLICT'
    );
}

let leaveModalHost: HTMLDivElement | null = null;
let leaveModalRoot: Root | null = null;

function openThreeChoiceLeaveModal(options: {
    title: string;
    message: string;
    saveLabel: string;
    discardLabel: string;
    cancelLabel: string;
}): Promise<PrdLeaveChoice> {
    if (typeof document === 'undefined') {
        return Promise.resolve('cancel');
    }
    return new Promise<PrdLeaveChoice>((resolve) => {
        if (!leaveModalHost || !document.body.contains(leaveModalHost)) {
            leaveModalHost = document.createElement('div');
            leaveModalHost.setAttribute('data-prd-leave-modal-root', 'true');
            document.body.appendChild(leaveModalHost);
            leaveModalRoot = createRoot(leaveModalHost);
        }
        const finish = (choice: PrdLeaveChoice) => {
            if (leaveModalRoot) {
                leaveModalRoot.render(null);
            }
            resolve(choice);
        };
        leaveModalRoot!.render(
            createElement(
                Modal,
                {
                    title: options.title,
                    onClose: () => finish('cancel'),
                    children: createElement(
                        'div',
                        { 'data-testid': 'prd-unsaved-leave-dialog' },
                        createElement('p', { className: 'dialog-message' }, options.message),
                        createElement(
                            'div',
                            { className: 'form-footer' },
                            createElement(
                                Button,
                                { type: 'button', onClick: () => finish('cancel') },
                                options.cancelLabel,
                            ),
                            createElement(
                                Button,
                                { type: 'button', kind: 'danger-quiet', onClick: () => finish('discard') },
                                options.discardLabel,
                            ),
                            createElement(
                                Button,
                                { type: 'button', kind: 'primary', onClick: () => finish('save') },
                                options.saveLabel,
                            ),
                        ),
                    ),
                },
            ),
        );
    });
}

/**
 * Global Ctrl/Cmd + S shortcut hook.
 * Only triggers save/draft; never triggers publish or formal delivery.
 * Ignored while IME composition is active (isComposing / keyCode 229).
 */
export function useCtrlSaveShortcut(enabled: boolean, handler: () => void | Promise<void>) {
    const handlerRef = useRef(handler);
    handlerRef.current = handler;

    useEffect(() => {
        if (!enabled) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.isComposing || e.keyCode === 229) return;
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                void handlerRef.current();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [enabled]);
}

export type UsePrdEditorSessionOptions<T> = {
    entityKey: string;
    initialValue: T;
    initialRevision?: number;
    enableBeforeUnload?: boolean;
};

export function usePrdEditorSession<T>({
    entityKey,
    initialValue,
    initialRevision = 0,
    enableBeforeUnload = true,
}: UsePrdEditorSessionOptions<T>) {
    const [value, setValue] = useState<T>(initialValue);
    const [baseline, setBaseline] = useState<T>(initialValue);
    const [revision, setRevision] = useState<number>(initialRevision);
    const [changeSeq, setChangeSeq] = useState<number>(0);
    const [requestSeq, setRequestSeq] = useState<number>(0);
    const [status, setStatus] = useState<PrdEditorSessionStatus>('clean');
    const [errorMessage, setErrorMessage] = useState<string>('');
    const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

    const entityKeyRef = useRef(entityKey);
    const valueRef = useRef<T>(initialValue);
    const baselineRef = useRef<T>(initialValue);
    const baselineSerializedRef = useRef<string>(canonicalSerialize(initialValue));
    const revisionRef = useRef<number>(initialRevision);
    const changeSeqRef = useRef<number>(0);
    const requestSeqRef = useRef<number>(0);
    const inFlightEntityRef = useRef<string | null>(null);
    const statusRef = useRef<PrdEditorSessionStatus>('clean');

    valueRef.current = value;
    baselineRef.current = baseline;
    revisionRef.current = revision;
    statusRef.current = status;

    const isDirty = useMemo(
        () => canonicalSerialize(value) !== canonicalSerialize(baseline),
        [value, baseline],
    );
    const isDirtyRef = useRef(isDirty);
    isDirtyRef.current = isDirty;

    // Reset session when entityKey changes
    const prevEntityKeyRef = useRef(entityKey);
    useEffect(() => {
        if (prevEntityKeyRef.current === entityKey) return;
        prevEntityKeyRef.current = entityKey;
        entityKeyRef.current = entityKey;
        inFlightEntityRef.current = null;
        changeSeqRef.current = 0;
        requestSeqRef.current += 1; // invalidate any in-flight save from previous entity
        const serialized = canonicalSerialize(initialValue);
        baselineSerializedRef.current = serialized;
        valueRef.current = initialValue;
        baselineRef.current = initialValue;
        revisionRef.current = initialRevision;
        statusRef.current = 'clean';

        setValue(initialValue);
        setBaseline(initialValue);
        setRevision(initialRevision);
        setChangeSeq(0);
        setRequestSeq(requestSeqRef.current);
        setStatus('clean');
        setErrorMessage('');
        setLastSavedAt(null);
    }, [entityKey]);

    // Native beforeunload protection while dirty/saving/error/conflict
    useEffect(() => {
        if (!enableBeforeUnload) return;
        const shouldWarn = isDirty || status === 'saving';
        if (!shouldWarn) return;
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [enableBeforeUnload, isDirty, status]);

    const updateValue = useCallback((updater: T | ((prev: T) => T)) => {
        const nextVal =
            typeof updater === 'function' ? (updater as (prev: T) => T)(valueRef.current) : updater;
        valueRef.current = nextVal;
        changeSeqRef.current += 1;
        setValue(nextVal);
        setChangeSeq(changeSeqRef.current);

        const nextDirty = canonicalSerialize(nextVal) !== baselineSerializedRef.current;
        if (inFlightEntityRef.current !== entityKeyRef.current) {
            const nextStatus: PrdEditorSessionStatus = nextDirty ? 'dirty' : 'clean';
            statusRef.current = nextStatus;
            setStatus(nextStatus);
        }
    }, []);

    const resetBaseline = useCallback(
        (
            nextBaseline: T,
            options?: { revision?: number; keepCurrentIfDirty?: boolean; clearLastSaved?: boolean },
        ) => {
            const nextSer = canonicalSerialize(nextBaseline);
            baselineRef.current = nextBaseline;
            baselineSerializedRef.current = nextSer;
            setBaseline(nextBaseline);

            if (typeof options?.revision === 'number') {
                revisionRef.current = options.revision;
                setRevision(options.revision);
            }

            if (options?.clearLastSaved) {
                setLastSavedAt(null);
            }

            const currentSer = canonicalSerialize(valueRef.current);
            if (options?.keepCurrentIfDirty && currentSer !== nextSer) {
                if (inFlightEntityRef.current !== entityKeyRef.current) {
                    statusRef.current = 'dirty';
                    setStatus('dirty');
                }
            } else {
                valueRef.current = nextBaseline;
                setValue(nextBaseline);
                if (inFlightEntityRef.current !== entityKeyRef.current) {
                    statusRef.current = 'clean';
                    setStatus('clean');
                    setErrorMessage('');
                }
            }
        },
        [],
    );

    const setRevisionValue = useCallback((nextRevision: number) => {
        revisionRef.current = nextRevision;
        setRevision(nextRevision);
    }, []);

    const clearError = useCallback(() => {
        setErrorMessage('');
        if (inFlightEntityRef.current !== entityKeyRef.current) {
            const nextDirty = canonicalSerialize(valueRef.current) !== baselineSerializedRef.current;
            const nextStatus: PrdEditorSessionStatus = nextDirty ? 'dirty' : 'clean';
            statusRef.current = nextStatus;
            setStatus(nextStatus);
        }
    }, []);

    const runSave = useCallback(
        async <R = void>(
            executor: (ctx: PrdSaveContext<T>) => Promise<PrdSaveOutcome<T, R> | void>,
        ): Promise<PrdRunSaveResult<R>> => {
            const capturedEntity = entityKeyRef.current;
            if (inFlightEntityRef.current === capturedEntity) {
                return { ok: false, skipped: true };
            }

            const capturedRequestSeq = requestSeqRef.current + 1;
            requestSeqRef.current = capturedRequestSeq;
            setRequestSeq(capturedRequestSeq);

            const capturedChangeSeq = changeSeqRef.current;
            const capturedSnapshot = valueRef.current;
            const capturedRevision = revisionRef.current;

            inFlightEntityRef.current = capturedEntity;
            statusRef.current = 'saving';
            setStatus('saving');
            setErrorMessage('');

            try {
                const outcome = await executor({
                    entityKey: capturedEntity,
                    requestSeq: capturedRequestSeq,
                    changeSeq: capturedChangeSeq,
                    snapshot: capturedSnapshot,
                    revision: capturedRevision,
                });

                // Ignore stale responses if entity switched or superseded
                if (
                    entityKeyRef.current !== capturedEntity ||
                    requestSeqRef.current !== capturedRequestSeq
                ) {
                    return { ok: false, stale: true };
                }

                inFlightEntityRef.current = null;

                const nextBaseline = outcome && outcome.baseline !== undefined ? outcome.baseline : capturedSnapshot;
                const nextBaselineSer = canonicalSerialize(nextBaseline);
                baselineRef.current = nextBaseline;
                baselineSerializedRef.current = nextBaselineSer;
                setBaseline(nextBaseline);

                if (outcome && typeof outcome.revision === 'number') {
                    revisionRef.current = outcome.revision;
                    setRevision(outcome.revision);
                }

                setLastSavedAt(Date.now());

                const userEditedDuringSave = changeSeqRef.current > capturedChangeSeq;
                if (userEditedDuringSave) {
                    const stillDirty = canonicalSerialize(valueRef.current) !== nextBaselineSer;
                    const nextStatus: PrdEditorSessionStatus = stillDirty ? 'dirty' : 'clean';
                    statusRef.current = nextStatus;
                    setStatus(nextStatus);
                    return { ok: true, result: outcome?.result, stillDirty };
                }

                valueRef.current = nextBaseline;
                setValue(nextBaseline);
                statusRef.current = 'clean';
                setStatus('clean');
                return { ok: true, result: outcome?.result, stillDirty: false };
            } catch (err) {
                if (
                    entityKeyRef.current !== capturedEntity ||
                    requestSeqRef.current !== capturedRequestSeq
                ) {
                    return { ok: false, stale: true };
                }

                inFlightEntityRef.current = null;
                const conflict = isConflictError(err);
                const msg = err instanceof Error ? err.message : '保存失败';
                const nextStatus: PrdEditorSessionStatus = conflict ? 'conflict' : 'error';
                statusRef.current = nextStatus;
                setStatus(nextStatus);
                setErrorMessage(msg);
                return { ok: false, conflict, error: err };
            }
        },
        [],
    );

    const confirmLeaveIfDirty = useCallback(
        async (
            dialog: PrdLeaveDialogLike | null | undefined,
            onSave?: () => Promise<boolean>,
            options?: PrdLeaveOptions,
        ): Promise<boolean> => {
            if (statusRef.current === 'saving') {
                return false;
            }
            const dirtyNow = canonicalSerialize(valueRef.current) !== baselineSerializedRef.current;
            if (!dirtyNow) {
                return true;
            }

            const title = options?.title || '存在未保存修改';
            const message =
                options?.message || '当前内容有尚未保存的修改，是否保存后再继续？';
            const saveLabel = options?.saveLabel || '保存后继续';
            const discardLabel = options?.discardLabel || '放弃修改';
            const cancelLabel = options?.cancelLabel || '取消';

            if (!onSave) {
                if (dialog?.confirm) {
                    return dialog.confirm({
                        title,
                        message,
                        confirmText: discardLabel,
                        cancelText: cancelLabel,
                        tone: 'danger',
                    });
                }
                return false;
            }

            const choice: PrdLeaveChoice = dialog?.chooseLeave
                ? await dialog.chooseLeave({ title, message, saveLabel, discardLabel, cancelLabel })
                : await openThreeChoiceLeaveModal({ title, message, saveLabel, discardLabel, cancelLabel });

            if (choice === 'cancel') return false;
            if (choice === 'discard') return true;

            const saved = await onSave();
            if (!saved) return false;
            // Stay on current entity if user typed more edits while save was in flight
            const stillDirtyAfterSave =
                canonicalSerialize(valueRef.current) !== baselineSerializedRef.current;
            return !stillDirtyAfterSave;
        },
        [],
    );

    return {
        entityKey,
        value,
        baseline,
        revision,
        changeSeq,
        requestSeq,
        status,
        errorMessage,
        lastSavedAt,
        isDirty,
        isSaving: status === 'saving',
        updateValue,
        resetBaseline,
        setRevision: setRevisionValue,
        clearError,
        runSave,
        confirmLeaveIfDirty,
    };
}
