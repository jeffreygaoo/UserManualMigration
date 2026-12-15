import {
    type ReactNode,
    type ReactElement,
    type HTMLAttributes,
    type InputHTMLAttributes,
    cloneElement,
    createContext,
    isValidElement,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AlertCircle, Check, ChevronDown, Eye, EyeOff, FolderOpen, LoaderCircle, X } from 'lucide-react';

const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type ModalStackEntry = {
    id: symbol;
    getEl: () => HTMLElement | null;
};

const modalStack: ModalStackEntry[] = [];

function getTopVisibleModalId(): symbol | null {
    for (let i = modalStack.length - 1; i >= 0; i--) {
        const el = modalStack[i].getEl();
        if (el && !el.closest('[hidden]')) return modalStack[i].id;
    }
    return null;
}

export function Button({
    children,
    kind = '',
    ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    kind?: string;
}) {
    return (
        <button className={`button ${kind}`} {...props}>
            {children}
        </button>
    );
}

export function ErrorBox({
    error,
    onClose,
}: {
    error: string;
    onClose?: () => void;
}) {
    if (!error) return null;
    return (
        <div className="error-box" role="alert">
            <AlertCircle size={18} />
            <span>{error}</span>
            {onClose && (
                <button type="button" aria-label="关闭提示" onClick={onClose}>
                    <X size={16} />
                </button>
            )}
        </div>
    );
}

export function Busy({
    text = '加载中…',
}: {
    text?: string;
}) {
    return (
        <div className="busy" role="status">
            <LoaderCircle className="spin" size={19} />
            {text}
        </div>
    );
}

export function Empty({
    title,
    children,
    action,
}: {
    title: string;
    children?: ReactNode;
    action?: ReactNode;
}) {
    return (
        <div className="empty">
            <div className="empty-icon">
                <FolderOpen size={29} />
            </div>
            <h3>{title}</h3>
            <p>{children}</p>
            {action}
        </div>
    );
}

export function Modal({
    title,
    onClose,
    closeDisabled = false,
    active = true,
    className,
    children,
}: {
    title: string;
    onClose: () => void;
    closeDisabled?: boolean;
    active?: boolean;
    className?: string;
    children: ReactNode;
}) {
    const dialogRef = useRef<HTMLElement | null>(null);
    const onCloseRef = useRef(onClose);
    const closeDisabledRef = useRef(closeDisabled);
    onCloseRef.current = onClose;
    closeDisabledRef.current = closeDisabled;

    useEffect(() => {
        if (!active) return;
        const id = Symbol('modal');
        modalStack.push({ id, getEl: () => dialogRef.current });

        const previousFocus =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;

        const dialogEl = dialogRef.current;
        if (dialogEl && !dialogEl.closest('[hidden]') && !dialogEl.contains(document.activeElement)) {
            const focusables = Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
            const headerEl = dialogEl.querySelector('header');
            const bodyFocusable = focusables.find((el) => !headerEl || !headerEl.contains(el));
            const target = bodyFocusable || focusables[0] || dialogEl;
            target.focus();
        }

        const handleKeyDown = (e: KeyboardEvent) => {
            if (getTopVisibleModalId() !== id) return;
            const container = dialogRef.current;
            if (!container || container.closest('[hidden]')) return;
            if (e.key === 'Escape') {
                if (closeDisabledRef.current) return;
                e.preventDefault();
                e.stopPropagation();
                onCloseRef.current();
                return;
            }
            if (e.key === 'Tab') {
                const focusables = Array.from(
                    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
                );
                if (!focusables.length) {
                    e.preventDefault();
                    container.focus();
                    return;
                }
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                const activeEl = document.activeElement as HTMLElement | null;
                if (!activeEl || !container.contains(activeEl)) {
                    e.preventDefault();
                    (e.shiftKey ? last : first).focus();
                    return;
                }
                if (e.shiftKey && activeEl === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && activeEl === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };

        document.addEventListener('keydown', handleKeyDown, true);
        return () => {
            document.removeEventListener('keydown', handleKeyDown, true);
            const idx = modalStack.findIndex((entry) => entry.id === id);
            if (idx >= 0) modalStack.splice(idx, 1);
            if (previousFocus && document.contains(previousFocus)) {
                previousFocus.focus();
            }
        };
    }, [active]);

    return (
        <div
            className="modal-backdrop"
            onMouseDown={(e) => {
                if (!closeDisabled && e.target === e.currentTarget) onClose();
            }}
        >
            <section
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                tabIndex={-1}
                className={className ? `modal ${className}` : 'modal'}
            >
                <header>
                    <h2>{title}</h2>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={closeDisabled}
                        aria-label="关闭对话框"
                    >
                        <X size={20} />
                    </button>
                </header>
                {children}
            </section>
        </div>
    );
}

export function PasswordInput({
    disabled,
    ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
    const [visible, setVisible] = useState(false);
    return (
        <div className="password-input-wrap">
            <input {...props} disabled={disabled} type={visible ? 'text' : 'password'} />
            <button
                type="button"
                className="password-toggle"
                aria-label={visible ? '隐藏密码' : '显示密码'}
                aria-pressed={visible}
                disabled={disabled}
                onClick={(e) => {
                    e.preventDefault();
                    setVisible((v) => !v);
                }}
            >
                {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
        </div>
    );
}

export function Field({
    label,
    children,
    hint,
}: {
    label: string;
    children: ReactNode;
    hint?: string;
}) {
    const child = children as ReactElement<Record<string, unknown>>;
    const isNativeControl =
        isValidElement(child) &&
        typeof child.type === 'string' &&
        ['input', 'select', 'textarea'].includes(child.type);
    const isPasswordInput = isValidElement(child) && child.type === PasswordInput;
    const isRequired = isValidElement(child) && Boolean(child.props?.required);
    const control =
        isNativeControl || isPasswordInput
            ? cloneElement(child, { 'aria-label': child.props['aria-label'] || label })
            : children;
    return (
        <label className="field">
            <span>
                {label}
                {isRequired && (
                    <span className="required-mark" aria-hidden="true">
                        *
                    </span>
                )}
            </span>
            {control}
            {hint && <small>{hint}</small>}
        </label>
    );
}

export function Badge({
    children,
    tone = 'neutral',
    className = '',
    ...props
}: HTMLAttributes<HTMLSpanElement> & {
    children: ReactNode;
    tone?: string;
}) {
    return (
        <span {...props} className={`badge ${tone} ${className}`.trim()}>
            {children}
        </span>
    );
}

export type ConfirmOptions = {
    title?: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    tone?: 'default' | 'danger';
};

export function ConfirmDialog({
    open = true,
    title = '请确认',
    message,
    confirmText = '确定',
    cancelText = '取消',
    tone = 'default',
    onConfirm,
    onCancel,
}: {
    open?: boolean;
    title?: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    tone?: 'default' | 'danger';
    onConfirm: () => void;
    onCancel: () => void;
}) {
    if (!open) return null;
    return (
        <Modal title={title} onClose={onCancel}>
            <p className="dialog-message">{message}</p>
            <div className="form-footer">
                <Button type="button" onClick={onCancel}>
                    {cancelText}
                </Button>
                <Button
                    type="button"
                    kind={tone === 'danger' ? 'danger-quiet' : 'primary'}
                    onClick={onConfirm}
                >
                    {confirmText}
                </Button>
            </div>
        </Modal>
    );
}

export type PromptOptions = {
    title?: string;
    message?: string;
    label?: string;
    defaultValue?: string;
    placeholder?: string;
    confirmText?: string;
    cancelText?: string;
    validate?: (value: string) => string;
};

export function PromptDialog({
    open = true,
    title = '请输入',
    message,
    label,
    defaultValue = '',
    placeholder,
    confirmText = '确定',
    cancelText = '取消',
    validate,
    onSubmit,
    onCancel,
}: {
    open?: boolean;
    title?: string;
    message?: string;
    label?: string;
    defaultValue?: string;
    placeholder?: string;
    confirmText?: string;
    cancelText?: string;
    validate?: (value: string) => string;
    onSubmit: (value: string) => void;
    onCancel: () => void;
}) {
    const [value, setValue] = useState(defaultValue);
    const [touched, setTouched] = useState(false);

    useEffect(() => {
        if (open) {
            setValue(defaultValue);
            setTouched(false);
        }
    }, [open, defaultValue]);

    if (!open) return null;

    const validationError = validate ? validate(value) : '';
    const showError = Boolean(
        validationError && (touched || value !== defaultValue || value.length > 0),
    );

    return (
        <Modal title={title} onClose={onCancel}>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    setTouched(true);
                    if (validationError) return;
                    onSubmit(value);
                }}
            >
                {message && <p className="dialog-message">{message}</p>}
                <Field label={label || title}>
                    <input
                        autoFocus
                        value={value}
                        placeholder={placeholder}
                        aria-invalid={showError ? 'true' : undefined}
                        onChange={(e) => {
                            setValue(e.target.value);
                            setTouched(true);
                        }}
                    />
                </Field>
                {showError && (
                    <p className="field-error" role="alert">
                        {validationError}
                    </p>
                )}
                <div className="form-footer">
                    <Button type="button" onClick={onCancel}>
                        {cancelText}
                    </Button>
                    <Button type="submit" kind="primary" disabled={Boolean(validationError)}>
                        {confirmText}
                    </Button>
                </div>
            </form>
        </Modal>
    );
}

type DialogRequest =
    | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
    | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

type DialogContextValue = {
    confirm: (options: string | ConfirmOptions) => Promise<boolean>;
    prompt: (options: string | PromptOptions) => Promise<string | null>;
};

const DialogContext = createContext<DialogContextValue | null>(null);

function normalizeConfirmOptions(options: string | ConfirmOptions): ConfirmOptions {
    return typeof options === 'string' ? { message: options } : options;
}

function normalizePromptOptions(options: string | PromptOptions): PromptOptions {
    return typeof options === 'string' ? { message: options, label: options } : options;
}

let fallbackHost: HTMLDivElement | null = null;
let fallbackRoot: Root | null = null;
const fallbackQueue: DialogRequest[] = [];

function renderFallbackQueue() {
    if (typeof document === 'undefined') return;
    const current = fallbackQueue[0];
    if (!current) {
        if (fallbackRoot) {
            fallbackRoot.render(null);
        }
        return;
    }
    if (!fallbackHost || !document.body.contains(fallbackHost)) {
        fallbackHost = document.createElement('div');
        fallbackHost.setAttribute('data-dialog-fallback-root', 'true');
        document.body.appendChild(fallbackHost);
        fallbackRoot = createRoot(fallbackHost);
    }
    const finish = (result: boolean | string | null) => {
        fallbackQueue.shift();
        if (current.kind === 'confirm') {
            current.resolve(Boolean(result));
        } else {
            current.resolve(typeof result === 'string' ? result : null);
        }
        renderFallbackQueue();
    };
    fallbackRoot!.render(
        current.kind === 'confirm' ? (
            <ConfirmDialog
                open
                {...current.options}
                onConfirm={() => finish(true)}
                onCancel={() => finish(false)}
            />
        ) : (
            <PromptDialog
                open
                {...current.options}
                onSubmit={(val) => finish(val)}
                onCancel={() => finish(null)}
            />
        ),
    );
}

function fallbackConfirm(options: string | ConfirmOptions): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        fallbackQueue.push({
            kind: 'confirm',
            options: normalizeConfirmOptions(options),
            resolve,
        });
        if (fallbackQueue.length === 1) renderFallbackQueue();
    });
}

function fallbackPrompt(options: string | PromptOptions): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
        fallbackQueue.push({
            kind: 'prompt',
            options: normalizePromptOptions(options),
            resolve,
        });
        if (fallbackQueue.length === 1) renderFallbackQueue();
    });
}

const FALLBACK_DIALOG: DialogContextValue = {
    confirm: fallbackConfirm,
    prompt: fallbackPrompt,
};

export function DialogProvider({ children }: { children: ReactNode }) {
    const [queue, setQueue] = useState<DialogRequest[]>([]);

    const confirm = useCallback((options: string | ConfirmOptions) => {
        return new Promise<boolean>((resolve) => {
            setQueue((prev) => [
                ...prev,
                { kind: 'confirm', options: normalizeConfirmOptions(options), resolve },
            ]);
        });
    }, []);

    const prompt = useCallback((options: string | PromptOptions) => {
        return new Promise<string | null>((resolve) => {
            setQueue((prev) => [
                ...prev,
                { kind: 'prompt', options: normalizePromptOptions(options), resolve },
            ]);
        });
    }, []);

    const current = queue[0];

    const finishCurrent = useCallback((result: boolean | string | null) => {
        setQueue((prev) => {
            const [head, ...rest] = prev;
            if (head) {
                if (head.kind === 'confirm') head.resolve(Boolean(result));
                else head.resolve(typeof result === 'string' ? result : null);
            }
            return rest;
        });
    }, []);

    const value = useMemo(() => ({ confirm, prompt }), [confirm, prompt]);

    return (
        <DialogContext.Provider value={value}>
            {children}
            {current?.kind === 'confirm' && (
                <ConfirmDialog
                    open
                    {...current.options}
                    onConfirm={() => finishCurrent(true)}
                    onCancel={() => finishCurrent(false)}
                />
            )}
            {current?.kind === 'prompt' && (
                <PromptDialog
                    open
                    {...current.options}
                    onSubmit={(val) => finishCurrent(val)}
                    onCancel={() => finishCurrent(null)}
                />
            )}
        </DialogContext.Provider>
    );
}

export function useDialog(): DialogContextValue {
    const ctx = useContext(DialogContext);
    return ctx || FALLBACK_DIALOG;
}

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export type ToastItem = {
    id: string;
    message: string;
    tone: ToastTone;
};

export function Toast({
    message,
    tone = 'info',
    onClose,
}: {
    message: string;
    tone?: ToastTone;
    onClose?: () => void;
}) {
    return (
        <div className={`toast toast-${tone}`} role="status" aria-live="polite">
            <span>{message}</span>
            {onClose && (
                <button
                    type="button"
                    className="toast-close"
                    aria-label="关闭通知"
                    onClick={onClose}
                >
                    <X size={14} />
                </button>
            )}
        </div>
    );
}

type ToastContextValue = {
    toast: (message: string, tone?: ToastTone, durationMs?: number) => string;
    dismiss: (id: string) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

const FALLBACK_TOAST: ToastContextValue = {
    toast: () => '',
    dismiss: () => {},
};

let toastSeq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
    const [items, setItems] = useState<ToastItem[]>([]);
    const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

    const dismiss = useCallback((id: string) => {
        const timer = timersRef.current.get(id);
        if (timer) {
            clearTimeout(timer);
            timersRef.current.delete(id);
        }
        setItems((prev) => prev.filter((item) => item.id !== id));
    }, []);

    const toast = useCallback(
        (message: string, tone: ToastTone = 'info', durationMs = 4000) => {
            const id = `toast-${++toastSeq}`;
            setItems((prev) => [...prev, { id, message, tone }]);
            if (durationMs > 0) {
                const timer = setTimeout(() => {
                    timersRef.current.delete(id);
                    setItems((prev) => prev.filter((item) => item.id !== id));
                }, durationMs);
                timersRef.current.set(id, timer);
            }
            return id;
        },
        [],
    );

    useEffect(() => {
        return () => {
            timersRef.current.forEach((timer) => clearTimeout(timer));
            timersRef.current.clear();
        };
    }, []);

    const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

    return (
        <ToastContext.Provider value={value}>
            {children}
            {items.length > 0 && (
                <div className="toast-stack" aria-label="系统通知">
                    {items.map((item) => (
                        <Toast
                            key={item.id}
                            message={item.message}
                            tone={item.tone}
                            onClose={() => dismiss(item.id)}
                        />
                    ))}
                </div>
            )}
        </ToastContext.Provider>
    );
}

export function useToast(): ToastContextValue {
    const ctx = useContext(ToastContext);
    return ctx || FALLBACK_TOAST;
}

export type DropdownMenuItem = {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    title?: string;
    icon?: ReactNode;
    checked?: boolean;
};

export function DropdownMenu({
    label,
    icon,
    items,
    align = 'left',
}: {
    label: string;
    icon?: ReactNode;
    items: DropdownMenuItem[];
    align?: 'left' | 'right';
}) {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);

    const getEnabledItems = () =>
        Array.from(
            menuRef.current?.querySelectorAll<HTMLButtonElement>(
                'button[role="menuitem"]:not(:disabled), button[role="menuitemcheckbox"]:not(:disabled)',
            ) || [],
        );

    useEffect(() => {
        if (!open) return;

        const handlePointerDown = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };

        const handleFocusIn = (e: FocusEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                triggerRef.current?.focus();
                return;
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            if (!wrapRef.current?.contains(document.activeElement)) return;
            const enabled = getEnabledItems();
            if (!enabled.length) return;
            e.preventDefault();
            const currentIdx = enabled.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'Home') {
                enabled[0].focus();
            } else if (e.key === 'End') {
                enabled[enabled.length - 1].focus();
            } else if (e.key === 'ArrowDown') {
                enabled[(currentIdx + 1) % enabled.length].focus();
            } else if (e.key === 'ArrowUp') {
                enabled[(currentIdx - 1 + enabled.length) % enabled.length].focus();
            }
        };

        document.addEventListener('mousedown', handlePointerDown);
        document.addEventListener('focusin', handleFocusIn);
        document.addEventListener('keydown', handleKeyDown, true);
        return () => {
            document.removeEventListener('mousedown', handlePointerDown);
            document.removeEventListener('focusin', handleFocusIn);
            document.removeEventListener('keydown', handleKeyDown, true);
        };
    }, [open]);

    return (
        <div className="dropdown-menu" ref={wrapRef}>
            <button
                ref={triggerRef}
                type="button"
                className={`button dropdown-trigger${open ? ' open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
                onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' && !open) {
                        e.preventDefault();
                        setOpen(true);
                        requestAnimationFrame(() => {
                            const first = getEnabledItems()[0];
                            first?.focus();
                        });
                    }
                }}
            >
                {icon}
                <span>{label}</span>
                <ChevronDown
                    size={14}
                    className={`dropdown-chevron${open ? ' open' : ''}`}
                    aria-hidden="true"
                />
            </button>
            {open && (
                <div
                    ref={menuRef}
                    className={`dropdown-popover dropdown-align-${align}`}
                    role="menu"
                    aria-label={label}
                >
                    {items.map((item) => (
                        <button
                            key={item.label}
                            type="button"
                            role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                            aria-checked={item.checked}
                            className={`dropdown-item${item.checked ? ' checked' : ''}`}
                            disabled={item.disabled}
                            title={item.title}
                            onClick={() => {
                                if (item.disabled) return;
                                setOpen(false);
                                item.onClick();
                            }}
                        >
                            <span className="dropdown-item-icon" aria-hidden="true">
                                {item.checked !== undefined ? (
                                    item.checked ? (
                                        <Check size={14} />
                                    ) : null
                                ) : (
                                    item.icon || null
                                )}
                            </span>
                            <span className="dropdown-item-label">{item.label}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
