import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export type PrdAuthoringLayoutMeta = {
    projectId?: string;
    projectName?: string;
    hideGlobalChrome?: boolean;
};

type PrdLayoutRegistration = {
    id: symbol;
    meta: PrdAuthoringLayoutMeta;
};

export type PrdLayoutContextValue = {
    isAuthoringActive: boolean;
    meta: PrdAuthoringLayoutMeta | null;
    register: (id: symbol, meta: PrdAuthoringLayoutMeta) => void;
    unregister: (id: symbol) => void;
};

const PrdLayoutContext = createContext<PrdLayoutContextValue>({
    isAuthoringActive: false,
    meta: null,
    register: () => {},
    unregister: () => {},
});

export function PrdLayoutProvider({ children }: { children: ReactNode }) {
    const [stack, setStack] = useState<PrdLayoutRegistration[]>([]);

    const register = useCallback((id: symbol, meta: PrdAuthoringLayoutMeta) => {
        setStack((prev) => {
            const idx = prev.findIndex((item) => item.id === id);
            if (idx >= 0) {
                const next = [...prev];
                next[idx] = { id, meta };
                return next;
            }
            return [...prev, { id, meta }];
        });
    }, []);

    const unregister = useCallback((id: symbol) => {
        setStack((prev) => {
            if (!prev.some((item) => item.id === id)) return prev;
            return prev.filter((item) => item.id !== id);
        });
    }, []);

    const activeEntry = stack.length > 0 ? stack[stack.length - 1] : null;

    const value = useMemo<PrdLayoutContextValue>(
        () => ({
            isAuthoringActive: Boolean(activeEntry),
            meta: activeEntry ? activeEntry.meta : null,
            register,
            unregister,
        }),
        [activeEntry, register, unregister],
    );

    return <PrdLayoutContext.Provider value={value}>{children}</PrdLayoutContext.Provider>;
}

/**
 * Read current PRD authoring layout state (used by App.tsx / ProjectHub.tsx to
 * collapse global navigation & duplicate headers only while PRD authoring is active).
 */
export function usePrdLayoutState(): {
    isAuthoringActive: boolean;
    meta: PrdAuthoringLayoutMeta | null;
} {
    const { isAuthoringActive, meta } = useContext(PrdLayoutContext);
    return { isAuthoringActive, meta };
}

/**
 * Register the active PRD authoring layout shell and guarantee cleanup on unmount
 * or when `active` becomes false.
 */
export function usePrdAuthoringLayout(active: boolean, meta?: PrdAuthoringLayoutMeta) {
    const { register, unregister } = useContext(PrdLayoutContext);
    const idRef = useRef<symbol | null>(null);
    if (!idRef.current) {
        idRef.current = Symbol('prd-authoring-layout');
    }

    const projectId = meta?.projectId;
    const projectName = meta?.projectName;
    const hideGlobalChrome = meta?.hideGlobalChrome ?? true;

    useEffect(() => {
        const id = idRef.current!;
        if (!active) {
            unregister(id);
            return;
        }
        register(id, { projectId, projectName, hideGlobalChrome });
        return () => {
            unregister(id);
        };
    }, [active, projectId, projectName, hideGlobalChrome, register, unregister]);
}
