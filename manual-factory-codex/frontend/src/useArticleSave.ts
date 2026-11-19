import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type Api } from './api';
import type { Project } from './types';

export type SavePhase = 'loading' | 'synced' | 'waiting' | 'saving' | 'error' | 'conflict' | 'readonly';
export type SaveFeedback = {
    phase: SavePhase;
    lastSavedAt: string | null;
    hasPendingChanges: boolean;
    errorMessage?: string;
    retryable?: boolean;
};

const AUTOSAVE_DELAY_MS = 1800;
const SAVE_TIMEOUT_MS = 30000;
const AUTO_RETRY_DELAYS_MS = [2000, 5000];

function newMutationId(): string {
    if (typeof globalThis.crypto?.randomUUID === 'function')
        return 'mut_' + globalThis.crypto.randomUUID().replace(/-/g, '');
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return 'mut_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Unified article-save state machine. Owns local content, the confirmed snapshot,
 * the in-flight request and revision bookkeeping so every save path (autosave,
 * manual save, flush on navigation) shares one truth. Stale responses from a
 * previous article are ignored via a load epoch.
 */
export function useArticleSave({ api, projectId, getRevision, getWritable, onProjectSaved, afterSave }: {
    api: Api;
    projectId: string;
    getRevision: () => number;
    getWritable: () => boolean;
    onProjectSaved: (project: Project) => void;
    afterSave?: (docId: string) => Promise<void>;
}) {
    const [localValue, setLocalValue] = useState('');
    const [confirmedValue, setConfirmedValue] = useState('');
    const [phase, setPhase] = useState<SavePhase>('loading');
    const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
    const [errorMessage, setErrorMessage] = useState<string | undefined>();
    const [retryable, setRetryable] = useState<boolean | undefined>(undefined);

    const localRef = useRef(''), confirmedRef = useRef(''), docIdRef = useRef<string | null>(null);
    const inFlightRef = useRef<Promise<boolean> | null>(null);
    const epochRef = useRef(0);
    const aliveRef = useRef(true);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const composingRef = useRef(false);
    const phaseRef = useRef<SavePhase>('loading');
    const retryableRef = useRef<boolean | undefined>(undefined);
    const autoRetryCountRef = useRef(0);
    const failedRef = useRef<{ docId: string; snapshot: string; mutationId: string } | null>(null);

    useEffect(() => {
        aliveRef.current = true;
        return () => {
            aliveRef.current = false;
            epochRef.current++; // Invalidate any in-flight response for this component.
            if (timerRef.current) clearTimeout(timerRef.current);
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        };
    }, []);

    const applyPhase = useCallback((next: SavePhase) => {
        phaseRef.current = next;
        setPhase(next);
    }, []);

    const clearTimers = () => {
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
    };

    const saveRef = useRef<() => Promise<boolean>>(async () => true);
    const scheduleAutosave = useCallback(() => {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = null;
        if (composingRef.current || inFlightRef.current || !getWritable())
            return;
        if (localRef.current === confirmedRef.current)
            return;
        const current = phaseRef.current;
        const autosaveAllowed = current === 'waiting' || current === 'synced'
            || (current === 'error' && retryableRef.current && autoRetryCountRef.current < AUTO_RETRY_DELAYS_MS.length);
        if (!autosaveAllowed)
            return;
        timerRef.current = setTimeout(() => { timerRef.current = null; void saveRef.current(); }, AUTOSAVE_DELAY_MS);
    }, [getWritable]);

    /** Records local edits; resets the autosave countdown. */
    const setLocal = useCallback((value: string) => {
        localRef.current = value;
        setLocalValue(value);
        if (failedRef.current && value !== failedRef.current.snapshot)
            autoRetryCountRef.current = 0; // New content starts a fresh retry episode.
        const current = phaseRef.current;
        if (value === confirmedRef.current) {
            if (current === 'waiting' || current === 'saving')
                applyPhase(getWritable() ? 'synced' : 'readonly');
        } else if (current === 'synced' || current === 'waiting') {
            applyPhase('waiting');
        }
        scheduleAutosave();
    }, [applyPhase, getWritable, scheduleAutosave]);

    /** Called when a document load starts; isolates the previous article's in-flight work. */
    const beginLoad = useCallback((docId: string) => {
        epochRef.current++;
        clearTimers();
        failedRef.current = null;
        autoRetryCountRef.current = 0;
        docIdRef.current = docId;
        applyPhase('loading');
        setLastSavedAt(null);
        setErrorMessage(undefined);
        setRetryable(undefined);
        retryableRef.current = undefined;
    }, [applyPhase]);

    /** Called with the freshly loaded server content; marks the article as synced. */
    const loaded = useCallback((docId: string, text: string | null, savedAt: string | null) => {
        if (docIdRef.current !== docId)
            return;
        const value = text ?? '';
        localRef.current = value;
        confirmedRef.current = value;
        setLocalValue(value);
        setConfirmedValue(value);
        failedRef.current = null;
        autoRetryCountRef.current = 0;
        applyPhase(getWritable() ? 'synced' : 'readonly');
        setErrorMessage(undefined);
        setRetryable(undefined);
        retryableRef.current = undefined;
        setLastSavedAt(savedAt);
    }, [applyPhase, getWritable]);

    /** IME guard: no autosave while a composition session is active. */
    const setComposing = useCallback((composing: boolean) => {
        composingRef.current = composing;
        if (composing) {
            if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        } else scheduleAutosave();
    }, [scheduleAutosave]);

    const handleFailure = useCallback((e: unknown, docId: string, snapshot: string, mutationId: string): boolean => {
        const problem = e instanceof ApiError ? e : null;
        const aborted = e instanceof DOMException && e.name === 'AbortError';
        let next: SavePhase = 'error', message: string, canRetry: boolean;
        if (problem?.code === 'REVISION_CONFLICT') {
            next = 'conflict'; message = problem.message; canRetry = false;
        } else if (problem?.code === 'PROJECT_ARCHIVED' || problem?.code === 'FORBIDDEN') {
            next = 'readonly'; message = problem.message; canRetry = false;
        } else if (problem?.code === 'UNAUTHORIZED') {
            message = '登录已失效，修改仍保留在本页，请重新登录。'; canRetry = false;
        } else if (problem?.code === 'SECRET_DETECTED' || problem?.code === 'INPUT_INVALID' || problem?.code === 'MUTATION_CONFLICT') {
            message = problem.message; canRetry = false;
        } else if (aborted) {
            message = '保存请求超时，结果待确认；将自动重试确认。'; canRetry = true;
        } else if (problem?.code === 'NETWORK_ERROR' || problem === null) {
            message = '网络连接异常，当前修改仍保留在本页。'; canRetry = true;
        } else {
            message = problem?.message || '保存失败，当前修改仍保留在本页。'; canRetry = true;
        }
        applyPhase(next);
        setErrorMessage(message);
        setRetryable(canRetry);
        retryableRef.current = canRetry;
        if (canRetry) {
            failedRef.current = { docId, snapshot, mutationId };
            if (autoRetryCountRef.current < AUTO_RETRY_DELAYS_MS.length) {
                const delay = AUTO_RETRY_DELAYS_MS[autoRetryCountRef.current];
                autoRetryCountRef.current++;
                if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
                retryTimerRef.current = setTimeout(() => {
                    retryTimerRef.current = null;
                    void saveRef.current();
                }, delay);
            }
        }
        return false;
    }, [applyPhase]);

    const save = useCallback(async (): Promise<boolean> => {
        if (inFlightRef.current)
            return inFlightRef.current; // One body-save request at a time; queued edits follow.
        if (!getWritable()) {
            applyPhase('readonly');
            return false;
        }
        const docId = docIdRef.current;
        if (!docId)
            return false;
        if (localRef.current === confirmedRef.current) {
            if (phaseRef.current === 'waiting')
                applyPhase('synced');
            return true;
        }
        const snapshot = localRef.current;
        // Reuse the failed request's identifier when retrying the exact same content:
        // if the server already persisted it, the idempotent replay confirms instead of conflicting.
        const failed = failedRef.current;
        const mutationId = failed && failed.docId === docId && failed.snapshot === snapshot
            ? failed.mutationId : newMutationId();
        failedRef.current = null;
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
        const requestEpoch = epochRef.current;
        applyPhase('saving');
        setErrorMessage(undefined);
        setRetryable(undefined);
        retryableRef.current = undefined;
        let task!: Promise<boolean>;
        task = (async () => {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
            try {
                const updated = await api.send<Project>(`/projects/${projectId}/docs/${docId}`, 'PUT',
                    { expected_revision: getRevision(), content: snapshot, mutation_id: mutationId }, controller.signal);
                if (!aliveRef.current || requestEpoch !== epochRef.current)
                    return true; // Stale response for a previous article: keep state untouched.
                if (typeof updated?.edit_version !== 'number' || updated.edit_version < 1)
                    throw new ApiError('SAVE_INVALID', 0, '保存响应缺少有效版本，无法确认结果。');
                const receipt = updated.save_receipt;
                if (receipt && receipt.doc_id !== docId)
                    throw new ApiError('SAVE_INVALID', 0, '保存响应与当前文章不一致，已忽略。');
                onProjectSaved(updated);
                confirmedRef.current = snapshot;
                setConfirmedValue(snapshot);
                if (receipt?.saved_at)
                    setLastSavedAt(receipt.saved_at);
                autoRetryCountRef.current = 0;
                applyPhase(localRef.current === snapshot ? (getWritable() ? 'synced' : 'readonly') : 'waiting');
                if (inFlightRef.current === task)
                    inFlightRef.current = null; // Release the slot before scheduling the follow-up save.
                if (afterSave) {
                    try { await afterSave(docId); } catch { /* Refresh failure does not negate the confirmed save. */ }
                }
                if (aliveRef.current && requestEpoch === epochRef.current && localRef.current !== confirmedRef.current)
                    scheduleAutosave();
                return true;
            } catch (e) {
                if (!aliveRef.current || requestEpoch !== epochRef.current)
                    return false;
                return handleFailure(e, docId, snapshot, mutationId);
            } finally {
                clearTimeout(timeout);
                if (inFlightRef.current === task)
                    inFlightRef.current = null;
                // Recheck after releasing the request slot, including edits queued
                // while the post-save refresh was in progress.
                if (aliveRef.current && requestEpoch === epochRef.current && phaseRef.current === 'waiting'
                    && localRef.current !== confirmedRef.current)
                    scheduleAutosave();
            }
        })();
        inFlightRef.current = task;
        return task;
    }, [api, projectId, getRevision, getWritable, onProjectSaved, afterSave, applyPhase, scheduleAutosave, handleFailure]);
    saveRef.current = save;

    /** Saves any remaining local edits; used before navigation and project mutations. */
    const flush = useCallback(async (): Promise<boolean> => {
        if (!await save())
            return false;
        if (localRef.current !== confirmedRef.current)
            return save();
        return true;
    }, [save]);

    /** Manual retry: resets the automatic retry budget for this episode. */
    const retry = useCallback(async (): Promise<boolean> => {
        autoRetryCountRef.current = 0;
        return save();
    }, [save]);

    // Browser leave protection whenever content is unsaved or a save is still in flight.
    useEffect(() => {
        const unsaved = localValue !== confirmedValue || phase === 'saving';
        if (!unsaved)
            return;
        const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
        window.onbeforeunload = handler;
        return () => { window.onbeforeunload = null; };
    }, [localValue, confirmedValue, phase]);

    const feedback: SaveFeedback = {
        phase,
        lastSavedAt,
        hasPendingChanges: localValue !== confirmedValue,
        errorMessage,
        retryable,
    };
    return { feedback, dirty: feedback.hasPendingChanges, setLocal, beginLoad, loaded, setComposing, save, flush, retry };
}

export type SaveController = ReturnType<typeof useArticleSave>;
