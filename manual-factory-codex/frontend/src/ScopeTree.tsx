import { useEffect, useRef } from 'react';
import { labelModule } from './content';

export type ScopeDocument = { id: string; title: string; file: string };
type Node = { key: string; label: string; ids: string[]; children: Node[] };
export function scopeNodes(documents: ScopeDocument[]): Node {
    const root: Node = { key: '', label: '全部章节', ids: [], children: [] };
    for (const document of documents) {
        let node = root; node.ids.push(document.id);
        const parts = document.file.replace(/^docs\//, '').split('/');
        parts.pop();
        let key = '';
        for (const part of parts) {
            key += '/' + part;
            let next = node.children.find(n => n.key === key);
            if (!next) { next = { key, label: labelModule(part), ids: [], children: [] }; node.children.push(next); }
            next.ids.push(document.id); node = next;
        }
        node.children.push({ key: document.id, label: document.title, ids: [document.id], children: [] });
    }
    return root;
}
function Check({ node, excluded, disabled, toggle }: { node: Node; excluded: Set<string>; disabled?: boolean; toggle: (ids: string[], include: boolean) => void }) {
    const ref = useRef<HTMLInputElement>(null);
    const included = node.ids.filter(id => !excluded.has(id)).length;
    useEffect(() => { if (ref.current) ref.current.indeterminate = included > 0 && included < node.ids.length; }, [included, node.ids.length]);
    return <label onClick={e => e.stopPropagation()}><input ref={ref} type="checkbox" disabled={disabled} aria-label={`包含 ${node.label}`} checked={included === node.ids.length && included > 0} onChange={e => toggle(node.ids, e.target.checked)} /><span>{node.label}</span>{node.children.length > 0 && <small>{included}/{node.ids.length}</small>}</label>;
}
export default function ScopeTree({ documents, excluded, onChange, disabled }: { documents: ScopeDocument[]; excluded: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
    const tree = scopeNodes(documents), selected = new Set(excluded);
    const toggle = (ids: string[], include: boolean) => { const next = new Set(excluded); ids.forEach(id => include ? next.delete(id) : next.add(id)); onChange([...next]); };
    const render = (node: Node) => node.children.length ? <details key={node.key} open={node.key === ''}><summary><Check node={node} excluded={selected} disabled={disabled} toggle={toggle} /></summary><div className="scope-children">{node.children.map(render)}</div></details> : <div className="scope-leaf" key={node.key}><Check node={node} excluded={selected} disabled={disabled} toggle={toggle} /></div>;
    return <div className="scope-tree">{render(tree)}</div>;
}
