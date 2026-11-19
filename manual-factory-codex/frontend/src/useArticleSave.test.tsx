﻿// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useArticleSave, type SaveController } from './useArticleSave';
import { ApiError, type Api } from './api';
import type { Project } from './types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeApi() {
    return { send: vi.fn() } as unknown as Api & { send: ReturnType<typeof vi.fn> };
}
function makeProject(edit_version: number, receipt?: Project['save_receipt']): Project {
    return { edit_version, save_receipt: receipt } as Project;
}
function receipt(docId: string, mutationId: string, savedAt = '2026-11-18T06:32:18.125Z') {
    return { doc_id: docId, mutation_id: mutationId, saved_at: savedAt };
}

let root: Root | null = null;
let container: HTMLElement | null = null;
let revision = 1;
let writable = true;
const savedProjects: Project[] = [];
let afterSaveCalls = 0;

async function mount(api: Api): Promise<{ current: SaveController }> {
    const handle: { current: SaveController } = { current: null as unknown as SaveController };
    function Probe() {
        const ctl = useArticleSave({
            api, projectId: 'p1',
            getRevision: () => revision,
            getWritable: () => writable,
            onProjectSaved: p => { savedProjects.push(p); revision = p.edit_version; },
            afterSave: async () => { afterSaveCalls++; },
        });
        handle.current = ctl;
        return null;
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    root.render(<Probe />);
    await act(async () => { }); // Flush the initial concurrent render.
    return handle;
}

beforeEach(() => {
    vi.useFakeTimers();
    revision = 1; writable = true;
    savedProjects.length = 0; afterSaveCalls = 0;
});
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    container?.remove();
    vi.useRealTimers();
});

describe('useArticleSave state machine', () => {
    it('isolates save timestamps when switching between saved and untouched articles',async()=>{
        const handle=await mount(makeApi());
        const timestamp='2026-11-18T06:32:18.125Z';
        await act(async()=>{handle.current.beginLoad('doc_a');});
        await act(async()=>{handle.current.loaded('doc_a','saved A',timestamp);});
        expect(handle.current.feedback.lastSavedAt).toBe(timestamp);
        await act(async()=>{handle.current.beginLoad('doc_b');});
        expect(handle.current.feedback.lastSavedAt).toBeNull();
        await act(async()=>{handle.current.loaded('doc_b','untouched B',null);});
        expect(handle.current.feedback.lastSavedAt).toBeNull();
        await act(async()=>{handle.current.beginLoad('doc_a');handle.current.loaded('doc_a','saved A',timestamp);});
        expect(handle.current.feedback.lastSavedAt).toBe(timestamp);
    });
    it('shows waiting after input and autosaves after 1.8s, then reports saved time', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        expect(ctl().feedback.phase).toBe('synced');
        expect(ctl().feedback.hasPendingChanges).toBe(false);

        await act(async () => { ctl().setLocal('edited'); });
        expect(ctl().feedback.phase).toBe('waiting');
        expect(ctl().dirty).toBe(true);

        api.send.mockResolvedValue(makeProject(2, receipt('doc_a', 'mut_x', '2026-11-18T06:32:18.125Z')));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(api.send).toHaveBeenCalledTimes(1);
        expect(api.send.mock.calls[0][2]).toMatchObject({ expected_revision: 1, content: 'edited' });
        expect(api.send.mock.calls[0][2].mutation_id).toMatch(/^mut_[0-9a-f]{32}$/);
        expect(ctl().feedback.phase).toBe('synced');
        expect(ctl().feedback.hasPendingChanges).toBe(false);
        expect(ctl().feedback.lastSavedAt).toBe('2026-11-18T06:32:18.125Z');
        expect(savedProjects.map(p => p.edit_version)).toEqual([2]);
        expect(afterSaveCalls).toBe(1);
    });

    it('keeps a second wave pending when the user types during a save', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('first'); });

        let resolveFirst!: (value: Project) => void;
        api.send.mockReturnValue(new Promise<Project>(resolve => { resolveFirst = resolve; }));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(ctl().feedback.phase).toBe('saving');

        await act(async () => { ctl().setLocal('first+more'); });
        expect(ctl().feedback.phase).toBe('saving');
        expect(ctl().feedback.hasPendingChanges).toBe(true);

        await act(async () => { resolveFirst(makeProject(2, receipt('doc_a', 'mut_1'))); });
        expect(ctl().feedback.phase).toBe('waiting');
        expect(ctl().dirty).toBe(true);

        api.send.mockResolvedValue(makeProject(3, receipt('doc_a', 'mut_2')));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(api.send).toHaveBeenCalledTimes(2);
        expect(api.send.mock.calls[1][2].content).toBe('first+more');
        expect(ctl().feedback.phase).toBe('synced');
    });

    it('never issues a request when content matches the confirmed snapshot', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('base'); });
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(api.send).not.toHaveBeenCalled();
        expect(ctl().feedback.hasPendingChanges).toBe(false);
    });

    it('enters conflict without auto retry on REVISION_CONFLICT', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('edited'); });
        api.send.mockRejectedValue(new ApiError('REVISION_CONFLICT', 409, 'conflict'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(ctl().feedback.phase).toBe('conflict');
        expect(ctl().dirty).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
        expect(api.send).toHaveBeenCalledTimes(1);
    });

    it('auto-retries network failures twice with the same mutation id, then stops', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('edited'); });
        api.send.mockRejectedValue(new ApiError('NETWORK_ERROR', 0, 'down'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(ctl().feedback.phase).toBe('error');
        expect(ctl().feedback.retryable).toBe(true);

        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(api.send).toHaveBeenCalledTimes(2);
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(api.send).toHaveBeenCalledTimes(3);
        // Retry reuses the idempotency identifier for the same content.
        const ids = api.send.mock.calls.map(c => c[2].mutation_id);
        expect(new Set(ids).size).toBe(1);

        await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
        expect(api.send).toHaveBeenCalledTimes(3); // No infinite loops.

        api.send.mockResolvedValue(makeProject(2, receipt('doc_a', ids[0])));
        await act(async () => { await ctl().retry(); });
        expect(ctl().feedback.phase).toBe('synced');
    });

    it('ignores stale responses after switching articles', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('edited-a'); });
        let resolveFirst!: (value: Project) => void;
        api.send.mockReturnValue(new Promise<Project>(resolve => { resolveFirst = resolve; }));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });

        await act(async () => { ctl().beginLoad('doc_b'); });
        await act(async () => { resolveFirst(makeProject(2, receipt('doc_a', 'mut_1'))); });
        // The old article's response must not touch the new article's state.
        expect(ctl().feedback.phase).toBe('loading');
        expect(savedProjects).toHaveLength(0);
        expect(ctl().feedback.lastSavedAt).toBeNull();
    });

    it('does not autosave while an IME composition session is active', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setComposing(true); });
        await act(async () => { ctl().setLocal('组词中'); });
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(api.send).not.toHaveBeenCalled();
        await act(async () => { ctl().setComposing(false); });
        api.send.mockResolvedValue(makeProject(2, receipt('doc_a', 'mut_1')));
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(api.send).toHaveBeenCalledTimes(1);
    });

    it('rejects malformed save responses instead of marking content saved', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('edited'); });
        api.send.mockResolvedValue({ edit_version: 0 });
        await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
        expect(ctl().feedback.phase).toBe('error');
        expect(ctl().dirty).toBe(true);
        expect(savedProjects).toHaveLength(0);
    });

    it('flush saves queued edits serially and reports failure', async () => {
        const api = makeApi(), handle = await mount(api), ctl = () => handle.current;
        await act(async () => { ctl().beginLoad('doc_a'); });
        await act(async () => { ctl().loaded('doc_a', 'base', null); });
        await act(async () => { ctl().setLocal('edited'); });
        api.send.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'down'))
            .mockResolvedValueOnce(makeProject(2, receipt('doc_a', 'mut_2')));
        let ok = true;
        await act(async () => { ok = await ctl().flush(); });
        expect(ok).toBe(false);
        expect(ctl().feedback.phase).toBe('error');
        // Manual retry succeeds and completes the flush.
        api.send.mockResolvedValue(makeProject(2, receipt('doc_a', 'mut_2')));
        await act(async () => { ok = await ctl().retry(); });
        expect(ok).toBe(true);
        expect(ctl().feedback.phase).toBe('synced');
    });
});
