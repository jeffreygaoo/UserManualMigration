export type UnsavedGuardFn = () => Promise<boolean>;

const activeGuards = new Map<string, UnsavedGuardFn>();

/**
 * Registers an active unsaved-changes leave guard under `id`.
 * Returns a cleanup function that unregisters the guard only if it is still the active handler for `id`.
 */
export function registerUnsavedGuard(id: string, guard: UnsavedGuardFn): () => void {
    activeGuards.set(id, guard);
    return () => {
        if (activeGuards.get(id) === guard) {
            activeGuards.delete(id);
        }
    };
}

/**
 * Returns true if at least one editor currently has an active unsaved-changes guard registered.
 */
export function hasActiveUnsavedGuard(): boolean {
    return activeGuards.size > 0;
}

/**
 * Runs all registered unsaved-changes guards sequentially.
 * Stops and returns `false` immediately if any guard rejects leaving.
 */
export async function confirmActiveUnsavedGuards(): Promise<boolean> {
    const guards = Array.from(activeGuards.values());
    for (const guard of guards) {
        const ok = await guard();
        if (!ok) return false;
    }
    return true;
}
