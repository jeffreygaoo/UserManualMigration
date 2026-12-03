// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from './api';

describe('AI generation cancellation responsiveness', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('cancels an idle stream reader immediately on abort and throws AbortError', async () => {
        let cancelCalled = false;
        let resolvePendingRead: ((value: ReadableStreamReadResult<Uint8Array>) => void) | null = null;
        const fakeReader = {
            read: vi.fn(
                () =>
                    new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => {
                        resolvePendingRead = resolve;
                    }),
            ),
            cancel: vi.fn(async () => {
                cancelCalled = true;
                resolvePendingRead?.({ done: true, value: undefined });
            }),
        };
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                status: 200,
                body: { getReader: () => fakeReader },
            })),
        );

        const api = new Api();
        const controller = new AbortController();
        const pending = api.stream('/projects/p1/ai/stream', { prompt: 'test' }, () => {}, controller.signal);

        // Wait a microtask so reader.read() is awaiting
        await Promise.resolve();
        await Promise.resolve();
        controller.abort();

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(cancelCalled).toBe(true);
    });

    it('passes AbortSignal to non-streaming api.send calls', async () => {
        const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
            });
        });
        vi.stubGlobal('fetch', fetchMock);

        const api = new Api();
        const controller = new AbortController();
        const pending = api.send('/projects/p1/ai/generate', 'POST', { prompt: 'test' }, controller.signal);
        controller.abort();

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/v1/projects/p1/ai/generate',
            expect.objectContaining({ signal: controller.signal }),
        );
    });
});
