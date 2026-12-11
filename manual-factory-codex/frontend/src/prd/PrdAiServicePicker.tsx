import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Api } from '../api';
import { Busy, Button, ErrorBox, Field } from '../ui';
import type { PrdAiSelection, PrdAiServiceItem, PrdAiServicesResponse } from './types';

export const PRD_AI_SELECTION_STORAGE_KEY = 'mf_prd_ai_selection';

export function loadSavedPrdAiSelection(): PrdAiSelection | null {
    try {
        const raw = window.localStorage.getItem(PRD_AI_SELECTION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PrdAiSelection>;
        if (typeof parsed?.connection_id === 'string' && typeof parsed?.model === 'string') {
            return { connection_id: parsed.connection_id, model: parsed.model };
        }
    } catch {
        // Ignore storage read or parse errors.
    }
    return null;
}

export function savePrdAiSelection(selection: PrdAiSelection): void {
    try {
        if (!selection.connection_id || !selection.model) return;
        window.localStorage.setItem(PRD_AI_SELECTION_STORAGE_KEY, JSON.stringify(selection));
    } catch {
        // Ignore storage write errors.
    }
}

function resolveSelection(
    services: PrdAiServiceItem[],
    preferred: PrdAiSelection | null,
): PrdAiSelection {
    if (!services.length) return { connection_id: '', model: '' };
    const matched = preferred?.connection_id
        ? services.find((s) => s.id === preferred.connection_id)
        : undefined;
    const svc = matched || services[0];
    const models = svc.models.length ? svc.models : svc.default_model ? [svc.default_model] : [];
    const model =
        preferred?.model && matched && models.includes(preferred.model)
            ? preferred.model
            : svc.default_model && models.includes(svc.default_model)
              ? svc.default_model
              : models[0] || svc.default_model || '';
    return { connection_id: svc.id, model };
}

export default function PrdAiServicePicker({
    api,
    value,
    onChange,
    disabled = false,
}: {
    api: Api;
    value: PrdAiSelection;
    onChange: (selection: PrdAiSelection) => void;
    disabled?: boolean;
}) {
    const [services, setServices] = useState<PrdAiServiceItem[]>([]);
    const [configured, setConfigured] = useState<boolean>(true);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string>('');
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const valueRef = useRef(value);
    valueRef.current = value;

    const loadServices = async () => {
        setLoading(true);
        setError('');
        try {
            const res = await api.get<PrdAiServicesResponse>('/prd/ai/services');
            const list = Array.isArray(res.services) ? res.services : [];
            setConfigured(Boolean(res.configured) && list.length > 0);
            setServices(list);
            const preferred = valueRef.current.connection_id
                ? valueRef.current
                : loadSavedPrdAiSelection();
            const next = resolveSelection(list, preferred);
            onChangeRef.current(next);
            if (next.connection_id && next.model) {
                savePrdAiSelection(next);
            }
        } catch (e) {
            setError((e as Error).message || '加载共享 AI 服务列表失败');
            setConfigured(false);
            setServices([]);
            onChangeRef.current({ connection_id: '', model: '' });
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadServices();
    }, [api]);

    if (loading) {
        return <Busy text="正在加载可用共享 AI 服务…" />;
    }

    if (error) {
        return (
            <div>
                <ErrorBox error={error} onClose={() => setError('')} />
                <Button type="button" onClick={() => void loadServices()} disabled={disabled}>
                    <RefreshCw size={14} />重新加载 AI 服务
                </Button>
            </div>
        );
    }

    if (!configured || !services.length) {
        return (
            <div className="prd-ai-empty-tip" role="status">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                    <b>暂无可用的共享 AI 服务</b>
                    <div>请联系管理员前往「AI 服务设置」启用并配置共享 AI 服务与可用模型后重试。</div>
                </div>
            </div>
        );
    }

    const activeService = services.find((s) => s.id === value.connection_id) || services[0];
    const modelOptions = activeService.models.length
        ? activeService.models
        : activeService.default_model
          ? [activeService.default_model]
          : [];

    function handleServiceChange(nextId: string) {
        const svc = services.find((s) => s.id === nextId);
        if (!svc) return;
        const models = svc.models.length ? svc.models : svc.default_model ? [svc.default_model] : [];
        const nextModel =
            svc.default_model && models.includes(svc.default_model)
                ? svc.default_model
                : models[0] || svc.default_model || '';
        const next = { connection_id: svc.id, model: nextModel };
        savePrdAiSelection(next);
        onChange(next);
    }

    function handleModelChange(nextModel: string) {
        const next = { connection_id: activeService.id, model: nextModel };
        savePrdAiSelection(next);
        onChange(next);
    }

    return (
        <div className="prd-ai-picker">
            <Field label="共享 AI 服务">
                <select
                    aria-label="共享 AI 服务"
                    value={activeService.id}
                    disabled={disabled}
                    onChange={(e) => handleServiceChange(e.target.value)}
                >
                    {services.map((s) => (
                        <option key={s.id} value={s.id}>
                            {s.name} ({s.provider})
                        </option>
                    ))}
                </select>
            </Field>
            <Field label="模型">
                <select
                    aria-label="模型"
                    value={value.model || modelOptions[0] || ''}
                    disabled={disabled || !modelOptions.length}
                    onChange={(e) => handleModelChange(e.target.value)}
                >
                    {modelOptions.map((m) => (
                        <option key={m} value={m}>
                            {m}
                        </option>
                    ))}
                </select>
            </Field>
        </div>
    );
}
