import { useId } from 'react';
import { ArrowDown, ArrowUp, Link2, Plus, X } from 'lucide-react';
import { Button } from '../ui';

type PathSource = { submodule_path?: string[] | null; submodule_name?: string | null };

export function getSubmodulePath(source: PathSource): string[] {
    const legacyName = source.submodule_name?.trim();
    return source.submodule_path ?? (legacyName ? [legacyName] : []);
}

export function getPathError(path: string[] | null): string {
    const invalidIndex = path?.findIndex((segment) =>
        !segment.trim() || Array.from(segment.trim()).length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(segment),
    ) ?? -1;
    return invalidIndex < 0 ? '' : `第 ${invalidIndex + 1} 级子模块须填写 1–120 字，且不能包含控制字符。`;
}

export function submodulePayload(source: PathSource) {
    const path = source.submodule_path?.map((segment) => segment.trim()) ?? null;
    return { submodule_path: path, submodule_name: path ? path.join(' / ') : source.submodule_name ?? '' };
}

export function PrdPathPreview({ path }: { path: string[] }) {
    return (
        <span className="prd-path-preview">
            {path.map((segment, index) => (
                <span key={index}>
                    {index > 0 && <span className="prd-lib-meta-sep"> / </span>}
                    {segment}
                </span>
            ))}
        </span>
    );
}

export default function PrdPathEditor({
    path,
    onChange,
    existingPaths = [],
}: {
    path: string[];
    onChange: (path: string[]) => void;
    existingPaths?: string[][];
}) {
    const id = useId();
    const error = getPathError(path);

    function move(index: number, offset: number) {
        const next = [...path];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        onChange(next);
    }

    return (
        <div className="prd-path-editor" role="group" aria-label="子模块路径">
            {path.map((segment, index) => {
                const options = [...new Set(existingPaths
                    .filter((candidate) => candidate.length > index &&
                        path.slice(0, index).every((part, i) => part.trim() === candidate[i]))
                    .map((candidate) => candidate[index]))];
                const optionId = `${id}-${index}`;
                return (
                    <div className="prd-path-editor-row" key={index}>
                        <input
                            className="prd-lib-meta-input"
                            aria-label={index === 0 ? '子模块' : `第 ${index + 1} 级子模块`}
                            aria-invalid={Boolean(getPathError([segment]))}
                            aria-describedby={error ? `${id}-error` : undefined}
                            placeholder={`第 ${index + 1} 级子模块`}
                            title={segment}
                            value={segment}
                            list={options.length ? optionId : undefined}
                            onChange={(event) => onChange(path.map((part, i) => i === index ? event.target.value : part))}
                        />
                        {options.length > 0 && (
                            <datalist id={optionId}>
                                {options.map((option) => <option key={option} value={option} />)}
                            </datalist>
                        )}
                        <button type="button" className="prd-icon-btn" title="上移" aria-label={`上移第 ${index + 1} 级`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
                        <button type="button" className="prd-icon-btn" title="下移" aria-label={`下移第 ${index + 1} 级`} disabled={index === path.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
                        <button type="button" className="prd-icon-btn" title="删除" aria-label={`删除第 ${index + 1} 级`} onClick={() => onChange(path.filter((_, i) => i !== index))}><X size={14} /></button>
                        {index < path.length - 1 && (
                            <button type="button" className="prd-icon-btn" title="合并相邻段" aria-label={`合并第 ${index + 1} 级与下一级`}
                                disabled={!segment.trim() || !path[index + 1].trim()}
                                onClick={() => onChange([...path.slice(0, index), `${segment.trim()} / ${path[index + 1].trim()}`, ...path.slice(index + 2)])}
                            ><Link2 size={14} /></button>
                        )}
                    </div>
                );
            })}
            <Button type="button" onClick={() => onChange([...path, ''])}><Plus size={14} /> 新增子级</Button>
            {error && <small id={`${id}-error`} className="prd-path-error">{error}</small>}
        </div>
    );
}
