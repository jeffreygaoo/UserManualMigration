import { useEffect, useState } from 'react';
import { Check, ClipboardCheck, Download, MapPin, Save } from 'lucide-react';
import ReleaseHistory from './ReleaseHistory';
import { Api } from './api';
import type { Project } from './types';
import { Badge, Button, Busy, ErrorBox, Field, useToast } from './ui';

type Delivery = {
    manual_version: string;
    release_date: string;
    platform_version: string;
};

type Issue = {
    scope: string;
    severity: string;
    message: string;
    file?: string;
    title?: string;
};

type Report = {
    edit_version: number;
    summary: Record<string, number>;
    issues: Issue[];
    build_validation: string;
    visual_qa: string;
};

const STATUS_LABELS: Record<string, string> = {
    passed: '通过',
    pass: '通过',
    ok: '通过',
    succeeded: '通过',
    failed: '未通过',
    fail: '未通过',
    error: '未通过',
    warning: '有警告',
    warn: '有警告',
    skipped: '未执行',
    not_run: '未执行',
    not_checked: '未执行',
    none: '未执行',
    pending: '待执行',
    unavailable: '未启用',
};

function formatCheckStatus(raw: string): string {
    if (!raw) return '未执行';
    const key = raw.trim().toLowerCase();
    return STATUS_LABELS[key] || raw;
}

function statusTone(raw: string): string {
    const key = (raw || '').trim().toLowerCase();
    if (['passed', 'pass', 'ok', 'succeeded'].includes(key)) return 'green';
    if (['failed', 'fail', 'error', 'warning', 'warn'].includes(key)) return 'orange';
    return 'neutral';
}

function severityLabel(severity: string): string {
    switch (severity) {
        case 'BLOCKER':
            return '阻断';
        case 'WARNING':
            return '警告';
        case 'INFO':
            return '提示';
        default:
            return severity;
    }
}

function scopeLabel(scope: string): string {
    if (scope === 'source') return '源码';
    if (scope === 'word') return 'Word';
    return scope;
}

export default function DeliveryPanel({
    api,
    project,
    onSaved,
    onNavigate,
}: {
    api: Api;
    project: Project;
    onSaved: (p: Project) => void;
    onNavigate: (file: string) => void;
}) {
    const { toast } = useToast();
    const [severity, setSeverity] = useState('all');
    const [scope, setScope] = useState('all');
    const [loading, setLoading] = useState(true);
    const [value, setValue] = useState<Delivery>({
        manual_version: '',
        release_date: '',
        platform_version: '',
    });
    const [report, setReport] = useState<Report | null>(null);
    const [error, setError] = useState('');
    const [savedNotice, setSavedNotice] = useState('');
    const [busy, setBusy] = useState(false);

    const writable = project.can_write && project.status !== 'archived';

    useEffect(() => {
        let valid = true;
        setLoading(true);
        setError('');
        api.get<Project & { config: { delivery?: Delivery } }>(`/projects/${project.id}`)
            .then((p) => {
                if (!valid) return;
                if (p.edit_version !== project.edit_version) {
                    setError('项目版本已变化，请先保存或重新加载编辑器。');
                    return;
                }
                setValue({
                    manual_version: '',
                    release_date: '',
                    platform_version: '',
                    ...p.config?.delivery,
                });
            })
            .catch((e) => {
                if (valid) setError((e as Error).message);
            })
            .finally(() => {
                if (valid) setLoading(false);
            });
        return () => {
            valid = false;
        };
    }, [api, project.id, project.edit_version]);

    async function save(e?: React.FormEvent) {
        e?.preventDefault();
        setBusy(true);
        setError('');
        setSavedNotice('');
        try {
            const updated = await api.send<Project>(`/projects/${project.id}/delivery`, 'PUT', {
                expected_revision: project.edit_version,
                ...value,
            });
            onSaved(updated);
            setReport(null);
            const msg = '交付版本信息已保存。';
            setSavedNotice(msg);
            toast(msg, 'success');
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function check() {
        setBusy(true);
        setError('');
        try {
            setReport(await api.get<Report>(`/projects/${project.id}/quality-report`));
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    function download() {
        if (!report) return;
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'quality-report.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    const blockerCount = report ? (report.summary.BLOCKER ?? report.summary.blocker ?? 0) : 0;
    const warningCount = report ? (report.summary.WARNING ?? report.summary.warning ?? 0) : 0;
    const infoCount = report ? (report.summary.INFO ?? report.summary.info ?? 0) : 0;
    const filteredIssues = report
        ? report.issues.filter(
              (issue) =>
                  (severity === 'all' || issue.severity === severity) &&
                  (scope === 'all' || issue.scope === scope),
          )
        : [];

    if (loading) {
        return <Busy text="正在读取交付版本配置…" />;
    }

    return (
        <div className="delivery-panel">
            <ErrorBox error={error} onClose={() => setError('')} />
            {savedNotice && (
                <div className="notice delivery-saved-notice" role="status">
                    <Check size={16} />
                    <span>{savedNotice}</span>
                </div>
            )}

            <section className="delivery-section">
                <div className="delivery-section-head">
                    <h4>交付版本信息</h4>
                    <span className="muted">当前修订 {project.edit_version}</span>
                </div>
                <form className="delivery-form" onSubmit={(e) => void save(e)}>
                    <div className="delivery-fields">
                        <Field label="手册版本">
                            <input
                                type="text"
                                maxLength={80}
                                placeholder="例如：v2.1.0"
                                value={value.manual_version}
                                disabled={busy || !writable}
                                onChange={(e) => setValue({ ...value, manual_version: e.target.value })}
                            />
                        </Field>
                        <Field label="发布日期">
                            <input
                                type="date"
                                maxLength={80}
                                value={value.release_date}
                                disabled={busy || !writable}
                                onChange={(e) => setValue({ ...value, release_date: e.target.value })}
                            />
                        </Field>
                        <Field label="适用平台版本">
                            <input
                                type="text"
                                maxLength={80}
                                placeholder="例如：智算平台 V3.2"
                                value={value.platform_version}
                                disabled={busy || !writable}
                                onChange={(e) => setValue({ ...value, platform_version: e.target.value })}
                            />
                        </Field>
                    </div>
                    <div className="delivery-actions">
                        <Button type="submit" kind="primary" disabled={busy || !writable}>
                            <Save size={15} />
                            保存交付信息
                        </Button>
                        <Button type="button" disabled={busy} onClick={() => void check()}>
                            <ClipboardCheck size={15} />
                            生成已保存版本质量报告
                        </Button>
                    </div>
                    <p className="muted">
                        质量报告使用服务器已保存内容，未保存章节和上方未保存字段不参与报告。
                    </p>
                </form>
            </section>

            {report && (
                <section className="delivery-section delivery-report" aria-label="质量报告">
                    <div className="delivery-section-head">
                        <h4>质量报告（修订 {report.edit_version}）</h4>
                        <Button type="button" onClick={download}>
                            <Download size={14} />
                            下载 JSON 报告
                        </Button>
                    </div>

                    <div className="delivery-summary-badges">
                        <Badge tone={blockerCount > 0 ? 'danger' : 'green'}>阻断 {blockerCount}</Badge>
                        <Badge tone={warningCount > 0 ? 'orange' : 'neutral'}>警告 {warningCount}</Badge>
                        <Badge tone="neutral">提示 {infoCount}</Badge>
                        <Badge tone={statusTone(report.build_validation)}>
                            构建校验：{formatCheckStatus(report.build_validation)}
                        </Badge>
                        <Badge tone={statusTone(report.visual_qa)}>
                            视觉检查：{formatCheckStatus(report.visual_qa)}
                        </Badge>
                    </div>

                    {report.edit_version !== project.edit_version && (
                        <div className="notice" role="status">
                            项目已变化，此报告已过时，请重新生成后定位问题。
                        </div>
                    )}

                    <div className="delivery-filters">
                        <Field label="问题级别">
                            <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
                                <option value="all">全部级别</option>
                                <option value="BLOCKER">阻断</option>
                                <option value="WARNING">警告</option>
                                <option value="INFO">提示</option>
                            </select>
                        </Field>
                        <Field label="问题范围">
                            <select value={scope} onChange={(e) => setScope(e.target.value)}>
                                <option value="all">全部范围</option>
                                <option value="source">源码</option>
                                <option value="word">Word</option>
                            </select>
                        </Field>
                    </div>

                    {!filteredIssues.length ? (
                        <div className="check-clear">
                            <Check size={16} />
                            当前筛选条件下没有发现问题。
                        </div>
                    ) : (
                        <div className="delivery-issue-list">
                            {filteredIssues.map((issue, i) => (
                                <article className="delivery-issue-item" key={i}>
                                    <div className="delivery-issue-meta">
                                        <Badge
                                            tone={
                                                issue.severity === 'BLOCKER'
                                                    ? 'danger'
                                                    : issue.severity === 'WARNING'
                                                      ? 'orange'
                                                      : 'neutral'
                                            }
                                        >
                                            {severityLabel(issue.severity)}
                                        </Badge>
                                        <Badge tone="neutral">{scopeLabel(issue.scope)}</Badge>
                                        <strong>{issue.title || issue.file || '项目'}</strong>
                                    </div>
                                    <p className="delivery-issue-msg">{issue.message}</p>
                                    {issue.file && (
                                        <Button
                                            type="button"
                                            disabled={report.edit_version !== project.edit_version}
                                            onClick={() => onNavigate(issue.file!)}
                                        >
                                            <MapPin size={14} />
                                            定位章节 {issue.title || issue.file}
                                        </Button>
                                    )}
                                </article>
                            ))}
                        </div>
                    )}
                </section>
            )}

            <div className="delivery-history-wrap">
                <ReleaseHistory key={project.id} api={api} projectId={project.id} />
            </div>
        </div>
    );
}
