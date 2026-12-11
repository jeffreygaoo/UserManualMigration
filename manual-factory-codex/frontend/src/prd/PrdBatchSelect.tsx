import { useState } from 'react';
import { Button } from '../ui';
import type { PrdRequirementSummary } from './types';

export default function PrdBatchSelect({ requirements, onAdd, disabled }: {
    requirements: PrdRequirementSummary[];
    onAdd: (ids: string[]) => void;
    disabled: boolean;
}) {
    const [selected, setSelected] = useState('');
    const groups = new Map<string, { label: string; ids: string[] }>();
    for (const requirement of requirements) {
        const module = [requirement.product_line_id, requirement.module_name];
        const label = requirement.product_line_name + ' / ' + requirement.module_name;
        const paths = [{ key: JSON.stringify(module), label }];
        if (requirement.submodule_name) {
            paths.push({ key: JSON.stringify([...module, requirement.submodule_name]), label: label + ' / ' + requirement.submodule_name });
        }
        for (const path of paths) {
            const group = groups.get(path.key) ?? { label: path.label, ids: [] };
            group.ids.push(requirement.id);
            groups.set(path.key, group);
        }
    }
    const group = groups.get(selected);
    return (
        <div className="prd-inline-actions">
            <select aria-label="批量选配模块或子模块" value={group ? selected : ''} onChange={(event) => setSelected(event.target.value)}>
                <option value="">选择模块或子模块</option>
                {Array.from(groups, ([key, value]) => (
                    <option key={key} value={key}>{value.label} ({value.ids.length})</option>
                ))}
            </select>
            <Button disabled={disabled || !group} onClick={() => group && onAdd(group.ids)}>全选此范围</Button>
        </div>
    );
}
