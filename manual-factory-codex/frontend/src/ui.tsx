import { type ReactNode, type ReactElement, cloneElement, isValidElement } from 'react';
import { AlertCircle, LoaderCircle, X, FolderOpen } from 'lucide-react';
export function Button({ children, kind = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    kind?: string;
}) { return <button className={`button ${kind}`} {...props}>{children}</button>; }
export function ErrorBox({ error, onClose }: {
    error: string;
    onClose?: () => void;
}) { if (!error)
    return null; return <div className="error-box" role="alert"><AlertCircle size={18}/><span>{error}</span>{onClose && <button aria-label="关闭提示" onClick={onClose}><X size={16}/></button>}</div>; }
export function Busy({ text = '加载中…' }: {
    text?: string;
}) { return <div className="busy" role="status"><LoaderCircle className="spin" size={19}/>{text}</div>; }
export function Empty({ title, children, action }: {
    title: string;
    children?: ReactNode;
    action?: ReactNode;
}) { return <div className="empty"><div className="empty-icon"><FolderOpen size={29}/></div><h3>{title}</h3><p>{children}</p>{action}</div>; }
export function Modal({ title, onClose, closeDisabled = false, children }: {
    title: string;
    onClose: () => void;
    closeDisabled?: boolean;
    children: ReactNode;
}) { return <div className="modal-backdrop" onMouseDown={e => { if (!closeDisabled && e.target === e.currentTarget)
    onClose(); }}><section role="dialog" aria-modal="true" aria-label={title} className="modal"><header><h2>{title}</h2><button onClick={onClose} disabled={closeDisabled} aria-label="关闭对话框"><X size={20}/></button></header>{children}</section></div>; }
export function Field({ label, children, hint }: {
    label: string;
    children: ReactNode;
    hint?: string;
}) { const child = children as ReactElement<Record<string, unknown>>; const control = isValidElement(child) && typeof child.type === 'string' && ['input', 'select', 'textarea'].includes(child.type) ? cloneElement(child, { 'aria-label': child.props['aria-label'] || label }) : children; return <label className="field"><span>{label}</span>{control}{hint && <small>{hint}</small>}</label>; }
export function Badge({ children, tone = 'neutral' }: {
    children: ReactNode;
    tone?: string;
}) { return <span className={`badge ${tone}`}>{children}</span>; }
