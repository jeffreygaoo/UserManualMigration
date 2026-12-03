import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from './clipboard';
import { AlertTriangle, Check, CheckCircle2, Copy, GitBranch, KeyRound, Loader2, RefreshCw, Send, ShieldAlert } from 'lucide-react';
import { Api } from './api';
import type { Baseline, GitPushJob, GitPushPreflightResult, GitPushTarget } from './types';
import { Badge, Button, ErrorBox, Field, Modal } from './ui';

type TargetsPayload = {
    default_repository_url: string;
    default_preserve_paths: string[];
    targets: GitPushTarget[];
};

type PersonalStatus = { configured: boolean; username: string; persistent: boolean };

function suggestBranch(prefix: string) {
    const clean = (prefix || 'manual/').replace(/^\/+/, '');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    return `${clean}${stamp}`;
}

export default function GitPushModal({ api, baseline, onClose, onPushed }: {
    api: Api;
    baseline: Baseline;
    onClose: () => void;
    onPushed?: () => void;
}) {
    const [loading, setLoading] = useState(true);
    const [defaultUrl, setDefaultUrl] = useState('');
    const [targets, setTargets] = useState<GitPushTarget[]>([]);
    const [mode, setMode] = useState<'shared' | 'custom'>('shared');
    const [targetId, setTargetId] = useState('');
    const [customUrl, setCustomUrl] = useState('');
    const [branch, setBranch] = useState(() => suggestBranch('manual/'));
    const [commitMessage, setCommitMessage] = useState(() => `docs: publish ${baseline.display_name || baseline.id}`);

    // Personal credential state (custom mode)
    const [personalStatus, setPersonalStatus] = useState<PersonalStatus | null>(null);
    const [personalUser, setPersonalUser] = useState('oauth2');
    const [personalToken, setPersonalToken] = useState('');
    const [credBusy, setCredBusy] = useState(false);

    // Preflight & confirmation
    const [preflight, setPreflight] = useState<GitPushPreflightResult | null>(null);
    const [preflightBusy, setPreflightBusy] = useState(false);
    const [allowExisting, setAllowExisting] = useState(false);
    const [confirmBranch, setConfirmBranch] = useState('');

    // Job execution & history
    const [submitting, setSubmitting] = useState(false);
    const [activeJob, setActiveJob] = useState<GitPushJob | null>(null);
    const [jobs, setJobs] = useState<GitPushJob[]>([]);
    const [copiedKey, setCopiedKey] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const pollRef = useRef<number | null>(null);

    function copyText(key: string, text: string) {
        void copyTextToClipboard(text).then(() => {
            setCopiedKey(key);
            window.setTimeout(() => setCopiedKey(cur => (cur === key ? '' : cur)), 1800);
        }).catch(() => setError('复制失败，请手动选择并复制对应内容。'));
    }

    const stopPoll = () => {
        if (pollRef.current !== null) {
            window.clearInterval(pollRef.current);
            pollRef.current = null;
        }
    };

    const reloadJobs = () =>
        api.get<GitPushJob[]>(`/baselines/${baseline.id}/git-push/jobs`).then(setJobs).catch(() => {});

    useEffect(() => {
        let alive = true;
        setLoading(true);
        setError('');
        Promise.all([
            api.get<TargetsPayload>('/git-push/targets'),
            api.get<GitPushJob[]>(`/baselines/${baseline.id}/git-push/jobs`),
        ])
            .then(([tRes, jRes]) => {
                if (!alive) return;
                setDefaultUrl(tRes.default_repository_url);
                setTargets(tRes.targets);
                setJobs(jRes);
                setCustomUrl(tRes.default_repository_url);
                if (tRes.targets.length > 0) {
                    const def = tRes.targets.find(t => t.is_default) || tRes.targets[0];
                    setMode('shared');
                    setTargetId(def.id);
                    setBranch(suggestBranch(def.default_branch_prefix || 'manual/'));
                } else {
                    setMode('custom');
                }
            })
            .catch(e => {
                if (alive) setError((e as Error).message);
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
            stopPoll();
        };
    }, [api, baseline.id]);

    // Check personal credential status when custom URL changes
    useEffect(() => {
        if (mode !== 'custom' || !customUrl.trim().startsWith('https://')) {
            setPersonalStatus(null);
            return;
        }
        let alive = true;
        api.send<PersonalStatus>('/git-push/personal-credential/status', 'POST', { repository_url: customUrl.trim(), ref: 'HEAD' })
            .then(s => {
                if (alive) {
                    setPersonalStatus(s);
                    if (s.username) setPersonalUser(s.username);
                }
            })
            .catch(() => {
                if (alive) setPersonalStatus(null);
            });
        return () => { alive = false; };
    }, [api, mode, customUrl]);

    // Invalidate preflight whenever target/url/branch changes
    const resetPreflight = () => {
        setPreflight(null);
        setAllowExisting(false);
        setConfirmBranch('');
    };

    async function savePersonalCred() {
        if (!customUrl.trim() || !personalToken.trim()) return;
        setCredBusy(true);
        setError('');
        setNotice('');
        try {
            const s = await api.send<PersonalStatus>('/git-push/personal-credential', 'POST', {
                repository_url: customUrl.trim(),
                username: personalUser.trim() || 'oauth2',
                token: personalToken.trim(),
            });
            setPersonalStatus(s);
            setPersonalToken('');
            setNotice('个人推送令牌已加密保存，仅当前账号可用。');
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setCredBusy(false);
        }
    }

    async function removePersonalCred() {
        if (!customUrl.trim()) return;
        setCredBusy(true);
        setError('');
        setNotice('');
        try {
            const s = await api.send<PersonalStatus>('/git-push/personal-credential/remove', 'POST', {
                repository_url: customUrl.trim(),
                ref: 'HEAD',
            });
            setPersonalStatus(s);
            setNotice('已清除该仓库的个人推送令牌。');
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setCredBusy(false);
        }
    }

    async function runPreflight() {
        setPreflightBusy(true);
        setError('');
        setNotice('');
        resetPreflight();
        try {
            const payload = mode === 'shared'
                ? { target_id: targetId, branch: branch.trim() }
                : { repository_url: customUrl.trim(), branch: branch.trim() };
            const res = await api.send<GitPushPreflightResult>(`/baselines/${baseline.id}/git-push/preflight`, 'POST', payload);
            setPreflight(res);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setPreflightBusy(false);
        }
    }

    async function submitPush(e: React.FormEvent) {
        e.preventDefault();
        if (!preflight) {
            await runPreflight();
            return;
        }
        setSubmitting(true);
        setError('');
        setNotice('');
        try {
            const payload = {
                ...(mode === 'shared' ? { target_id: targetId } : { repository_url: customUrl.trim() }),
                branch: preflight.branch,
                commit_message: commitMessage.trim(),
                allow_existing_branch: allowExisting,
                confirm_branch_name: confirmBranch.trim(),
            };
            const created = await api.send<GitPushJob>(`/baselines/${baseline.id}/git-push`, 'POST', payload);
            setActiveJob(created);
            void reloadJobs();
            stopPoll();
            pollRef.current = window.setInterval(async () => {
                try {
                    const latest = await api.get<GitPushJob>(`/git-push/jobs/${created.id}`);
                    setActiveJob(latest);
                    if (latest.state === 'succeeded' || latest.state === 'failed') {
                        stopPoll();
                        void reloadJobs();
                        if (latest.state === 'succeeded') onPushed?.();
                    }
                } catch {
                    stopPoll();
                }
            }, 1500);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setSubmitting(false);
        }
    }

    const busy = preflightBusy || submitting || credBusy;
    const canSubmit = !!preflight
        && (!preflight.branch_exists || allowExisting)
        && (!preflight.requires_branch_confirmation || confirmBranch.trim() === preflight.branch);

    return (
        <Modal title={`推送标准手册源到 GitLab：${baseline.display_name || baseline.id}`} closeDisabled={submitting} onClose={onClose}>
            {loading ? (
                <p className="muted">正在加载推送配置…</p>
            ) : (
                <form onSubmit={e => void submitPush(e)}>
                    <div className="segmented" style={{ marginBottom: 14 }}>
                        <button
                            type="button"
                            disabled={busy || !targets.length}
                            className={mode === 'shared' ? 'active' : ''}
                            onClick={() => { setMode('shared'); resetPreflight(); setError(''); }}
                        >
                            平台共享仓库 {targets.length ? `(${targets.length})` : '（未配置）'}
                        </button>
                        <button
                            type="button"
                            disabled={busy}
                            className={mode === 'custom' ? 'active' : ''}
                            onClick={() => { setMode('custom'); resetPreflight(); setError(''); }}
                        >
                            自定义仓库 + 个人令牌
                        </button>
                    </div>

                    {mode === 'shared' ? (
                        <Field label="选择共享推送仓库" hint="由管理员在「Git 服务配置 → 共享推送仓库」统一维护，无需个人 GitLab 账号。">
                            <select
                                disabled={busy}
                                value={targetId}
                                onChange={e => {
                                    const nextId = e.target.value;
                                    setTargetId(nextId);
                                    const t = targets.find(x => x.id === nextId);
                                    if (t?.default_branch_prefix) setBranch(suggestBranch(t.default_branch_prefix));
                                    resetPreflight();
                                }}
                            >
                                {targets.map(t => (
                                    <option key={t.id} value={t.id}>
                                        {t.name}{t.is_default ? '（默认）' : ''} — {t.repository_url}
                                    </option>
                                ))}
                            </select>
                        </Field>
                    ) : (
                        <>
                            <Field
                                label="目标远程仓库地址"
                                hint={`默认回显：${defaultUrl}；也可替换为其他已授权 Git 主机上的 HTTPS 仓库地址。`}
                            >
                                <input
                                    type="url"
                                    required
                                    disabled={busy}
                                    value={customUrl}
                                    onChange={e => { setCustomUrl(e.target.value); resetPreflight(); }}
                                    placeholder={defaultUrl}
                                />
                            </Field>
                            <div className="notice" style={{ display: 'block', marginBottom: 12 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                                    <KeyRound size={16} />
                                    <strong>个人访问令牌（仅当前账号可见）</strong>
                                    {personalStatus?.configured ? (
                                        <Badge tone="green">已配置（{personalStatus.username}）</Badge>
                                    ) : (
                                        <Badge tone="neutral">未配置</Badge>
                                    )}
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr auto', gap: 8, alignItems: 'center' }}>
                                    <input
                                        aria-label="个人 Git 用户名"
                                        disabled={busy}
                                        value={personalUser}
                                        onChange={e => setPersonalUser(e.target.value)}
                                        placeholder="oauth2"
                                    />
                                    <input
                                        aria-label="个人访问令牌"
                                        type="password"
                                        autoComplete="off"
                                        disabled={busy}
                                        value={personalToken}
                                        onChange={e => setPersonalToken(e.target.value)}
                                        placeholder={personalStatus?.configured ? '留空保持不变，或输入新令牌覆盖' : '输入 GitLab Personal Access Token'}
                                    />
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <Button type="button" disabled={busy || personalToken.trim().length < 8} onClick={() => void savePersonalCred()}>
                                            保存令牌
                                        </Button>
                                        {personalStatus?.configured && (
                                            <Button type="button" kind="danger-quiet" disabled={busy} onClick={() => void removePersonalCred()}>
                                                清除
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </>
                    )}

                    <Field label="目标分支名" hint="支持自定义新分支或已有分支，例如 manual/v2.1 或 release/2026-11。">
                        <div style={{ display: 'flex', gap: 8 }}>
                            <input
                                required
                                disabled={busy}
                                value={branch}
                                onChange={e => { setBranch(e.target.value); resetPreflight(); }}
                                placeholder="manual/v1.0"
                                style={{ flex: 1 }}
                            />
                            <Button type="button" disabled={busy || !branch.trim()} onClick={() => void runPreflight()}>
                                {preflightBusy ? <Loader2 size={15} className="spin" /> : <GitBranch size={15} />}
                                {preflightBusy ? '检查中…' : '检查远端分支'}
                            </Button>
                        </div>
                    </Field>

                    <Field label="提交说明（Commit Message）">
                        <input
                            disabled={busy}
                            maxLength={500}
                            value={commitMessage}
                            onChange={e => setCommitMessage(e.target.value)}
                            placeholder={`docs: publish ${baseline.display_name || baseline.id}`}
                        />
                    </Field>

                    {preflight && (
                        <div style={{ margin: '12px 0', padding: '12px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-subtle, #f8fafc)' }}>
                            {!preflight.branch_exists ? (
                                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: '#15803d' }}>
                                    <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                                    <div>
                                        <strong>远端不存在分支 <code>{preflight.branch}</code></strong>
                                        <p className="muted" style={{ margin: '4px 0 0' }}>
                                            将基于远端默认分支 <code>{preflight.default_branch || '空仓库'}</code> 创建新分支并推送。
                                            保留运维路径：{preflight.preserve_paths.join('、') || '无'}。
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: '#b45309' }}>
                                    <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                                    <div style={{ flex: 1 }}>
                                        <strong>远端已存在同名分支 <code>{preflight.branch}</code></strong>
                                        <p className="muted" style={{ margin: '4px 0 8px' }}>
                                            当前远端最新提交：<code>{preflight.remote_sha?.slice(0, 10)}</code>。继续推送将在该分支上追加一次新提交（不会强推覆盖历史，且保留 {preflight.preserve_paths.join('、')}）。
                                        </p>
                                        <label className="check-line" style={{ margin: 0 }}>
                                            <input
                                                type="checkbox"
                                                checked={allowExisting}
                                                onChange={e => setAllowExisting(e.target.checked)}
                                            />
                                            我已知晓分支已存在，确认在 <code>{preflight.branch}</code> 上追加新提交
                                        </label>
                                    </div>
                                </div>
                            )}

                            {preflight.requires_branch_confirmation && (
                                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--border)', color: '#b91c1c' }}>
                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                                        <ShieldAlert size={16} />
                                        <strong>高风险目标二次确认</strong>
                                    </div>
                                    <p className="muted" style={{ margin: '0 0 8px' }}>
                                        {preflight.is_protected_name && '目标分支属于受保护/默认分支名。'}
                                        {preflight.same_as_origin_source && '目标仓库与该标准源的原始导入仓库一致。'}
                                        请手动输入完整分支名 <code>{preflight.branch}</code> 确认推送：
                                    </p>
                                    <input
                                        aria-label="确认目标分支名"
                                        autoComplete="off"
                                        value={confirmBranch}
                                        onChange={e => setConfirmBranch(e.target.value)}
                                        placeholder={preflight.branch}
                                    />
                                </div>
                            )}
                        </div>
                    )}

                    {activeJob && (
                        <div className="notice" role="status" style={{ margin: '12px 0' }}>
                            {activeJob.state === 'queued' || activeJob.state === 'running' ? (
                                <>
                                    <Loader2 size={17} className="spin" />
                                    <span>正在推送到 <code>{activeJob.repository_url}</code> · 分支 <code>{activeJob.branch}</code>（{activeJob.state === 'queued' ? '排队中' : '执行中'}）…</span>
                                </>
                            ) : activeJob.state === 'succeeded' ? (
                                <>
                                    <CheckCircle2 size={17} color="#16a34a" />
                                    <span>
                                        推送成功！仓库 {activeJob.target_name ? <><strong>{activeJob.target_name}</strong>（<code>{activeJob.repository_url}</code>）</> : <code>{activeJob.repository_url}</code>} · 分支 <code>{activeJob.branch}</code>
                                        {activeJob.changed_files === 0
                                            ? '（内容无变更，已跳过提交）'
                                            : ` · 提交 ${activeJob.commit_sha?.slice(0, 10)} · 变更 ${activeJob.changed_files} 项`}
                                    </span>
                                </>
                            ) : (
                                <>
                                    <AlertTriangle size={17} color="#dc2626" />
                                    <span>推送失败：{activeJob.error?.message || '请查看推送记录'}</span>
                                </>
                            )}
                        </div>
                    )}

                    {notice && <p role="status">{notice}</p>}
                    <ErrorBox error={error} onClose={() => setError('')} />

                    <div className="form-footer">
                        <Button type="button" disabled={submitting} onClick={onClose}>关闭</Button>
                        <Button kind="primary" disabled={busy || !canSubmit}>
                            <Send size={15} />
                            {submitting ? '正在提交推送…' : preflight ? '确认推送到 GitLab' : '请先检查远端分支'}
                        </Button>
                    </div>
                </form>
            )}

            {jobs.length > 0 && (
                <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <h4 style={{ margin: 0 }}>最近推送记录</h4>
                        <Button type="button" onClick={() => void reloadJobs()}><RefreshCw size={13} />刷新</Button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                        {jobs.map(j => (
                            <div key={j.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, fontSize: 13, padding: '8px 10px', borderRadius: 6, background: 'var(--bg-subtle, #f8fafc)' }}>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                    <div>
                                        <code>{j.branch}</code> · <span className="muted">{j.creator_name || j.created_by}</span> · <span className="muted">{new Date(j.created_at).toLocaleString('zh-CN')}</span>
                                        {j.commit_sha && <> · <code>{j.commit_sha.slice(0, 8)}</code></>}
                                    </div>
                                    <div className="muted" style={{ fontSize: 12, marginTop: 2, wordBreak: 'break-all', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        <span>
                                            仓库：{j.target_name ? <><strong>{j.target_name}</strong> · </> : null}
                                            {j.repository_url.startsWith('https://') ? (
                                                <a href={j.repository_url.replace(/\.git$/, '')} target="_blank" rel="noreferrer">{j.repository_url}</a>
                                            ) : (
                                                <code>{j.repository_url}</code>
                                            )}
                                        </span>
                                        <button
                                            type="button"
                                            className="btn btn-quiet"
                                            style={{ padding: '2px 6px', fontSize: 12, height: 'auto', minHeight: 0 }}
                                            aria-label={`复制仓库地址 ${j.repository_url}`}
                                            onClick={() => copyText(j.id, j.repository_url)}
                                        >
                                            {copiedKey === j.id ? <><Check size={12} />已复制</> : <><Copy size={12} />复制地址</>}
                                        </button>
                                    </div>
                                    {j.error && <div style={{ color: '#dc2626', fontSize: 12, marginTop: 2 }}>{j.error.message}</div>}
                                </div>
                                <Badge tone={j.state === 'succeeded' ? 'green' : j.state === 'failed' ? 'neutral' : 'neutral'}>
                                    {j.state === 'succeeded' ? '成功' : j.state === 'failed' ? '失败' : j.state === 'running' ? '推送中' : '排队中'}
                                </Badge>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </Modal>
    );
}
