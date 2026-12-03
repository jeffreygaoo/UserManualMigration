import { useEffect, useState } from 'react';
import { CheckCircle2, Trash2 } from 'lucide-react';
import { Api } from './api';
import type { GitPushTarget } from './types';
import { Badge, Button, ErrorBox, Field, Modal } from './ui';
import HelpButton from './help/HelpButton';

type Entry = { authority: string; name: string; enabled: boolean; ca_pem: string; version: number; origin: string };
type PushTargetsPayload = {
    default_repository_url: string;
    default_preserve_paths: string[];
    persistent_vault: boolean;
    targets: GitPushTarget[];
};

export default function GitServers({ api, onHelp }: { api: Api; onHelp?: () => void }) {
    const [tab, setTab] = useState<'servers' | 'push-targets'>('servers');

    // Tab 1: Git server host allowlist & CA
    const [items, setItems] = useState<Entry[]>([]);
    const [host, setHost] = useState('');
    const [port, setPort] = useState(443);
    const [name, setName] = useState('');
    const [enabled, setEnabled] = useState(true);
    const [ca, setCA] = useState('');
    const [version, setVersion] = useState(0);
    const [editing, setEditing] = useState(false);

    // Tab 2: Shared Git push targets
    const [pushTargets, setPushTargets] = useState<GitPushTarget[]>([]);
    const [defaultRepoUrl, setDefaultRepoUrl] = useState('');
    const [defaultPreserve, setDefaultPreserve] = useState<string[]>(['.gitlab-ci.yml', 'helm', 'k8s', 'deploy', 'charts']);
    const [tId, setTId] = useState<string | null>(null);
    const [tName, setTName] = useState('');
    const [tUrl, setTUrl] = useState('');
    const [tUser, setTUser] = useState('oauth2');
    const [tToken, setTToken] = useState('');
    const [tPrefix, setTPrefix] = useState('manual/');
    const [tPreserve, setTPreserve] = useState('.gitlab-ci.yml, helm, k8s, deploy, charts');
    const [tIsDefault, setTIsDefault] = useState(true);
    const [tEnabled, setTEnabled] = useState(true);
    const [tVersion, setTVersion] = useState(0);
    const [deleteTargetItem, setDeleteTargetItem] = useState<GitPushTarget | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState('');
    const [deleteError, setDeleteError] = useState('');

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const reloadServers = () => api.get<Entry[]>('/system/git-servers').then(setItems);
    const reloadTargets = () =>
        api.get<PushTargetsPayload>('/system/git-push-targets').then(res => {
            setPushTargets(res.targets);
            setDefaultRepoUrl(res.default_repository_url);
            setDefaultPreserve(res.default_preserve_paths);
            setTUrl(cur => cur || res.default_repository_url);
        });

    useEffect(() => {
        void reloadServers().catch(e => setError((e as Error).message));
        void reloadTargets().catch(() => {});
    }, [api]);

    function edit(e: Entry) {
        const index = e.authority.lastIndexOf(':');
        setHost(index < 0 ? e.authority : e.authority.slice(0, index));
        setPort(index < 0 ? 443 : Number(e.authority.slice(index + 1)));
        setName(e.name);
        setEnabled(e.enabled);
        setCA(e.ca_pem);
        setVersion(e.version);
        setEditing(true);
        setError('');
        setNotice('');
    }
    function reset() {
        setHost('');
        setPort(443);
        setName('');
        setEnabled(true);
        setCA('');
        setVersion(0);
        setEditing(false);
    }
    async function toggle(entry: Entry) {
        setBusy(true); setError(''); setNotice('');
        try {
            const index = entry.authority.lastIndexOf(':');
            const h = index < 0 ? entry.authority : entry.authority.slice(0, index);
            const p = index < 0 ? 443 : Number(entry.authority.slice(index + 1));
            const saved = await api.send<Entry>('/system/git-servers', 'PUT', { host: h, port: p, name: entry.name, enabled: !entry.enabled, ca_pem: entry.ca_pem, expected_version: entry.version });
            await reloadServers();
            if (editing && host === h && port === p) { setEnabled(saved.enabled); setVersion(saved.version); }
            setNotice(`${entry.name}已${saved.enabled ? '启用' : '禁用'}，新验证、导入与推送立即生效。`);
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    async function save(e: React.FormEvent) {
        e.preventDefault(); setBusy(true); setError(''); setNotice('');
        try {
            const saved = await api.send<Entry>('/system/git-servers', 'PUT', { host, port, name, enabled, ca_pem: ca, expected_version: version });
            await reloadServers(); edit(saved);
            setNotice('Git 服务配置已保存，新验证、导入与推送立即生效。');
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }

    // Shared push target helpers
    function editTarget(t: GitPushTarget) {
        setTId(t.id);
        setTName(t.name);
        setTUrl(t.repository_url);
        setTUser(t.username);
        setTToken('');
        setTPrefix(t.default_branch_prefix);
        setTPreserve(t.preserve_paths.join(', '));
        setTIsDefault(t.is_default);
        setTEnabled(t.enabled);
        setTVersion(t.version);
        setError('');
        setNotice('');
    }
    function resetTarget() {
        setTId(null);
        setTName('');
        setTUrl(defaultRepoUrl);
        setTUser('oauth2');
        setTToken('');
        setTPrefix('manual/');
        setTPreserve(defaultPreserve.join(', '));
        setTIsDefault(pushTargets.length === 0);
        setTEnabled(true);
        setTVersion(0);
    }
    async function saveTarget(e: React.FormEvent) {
        e.preventDefault(); setBusy(true); setError(''); setNotice('');
        try {
            const preserve_paths = tPreserve.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
            const payload = {
                name: tName.trim(),
                repository_url: tUrl.trim(),
                username: tUser.trim() || 'oauth2',
                token: tToken.trim(),
                default_branch_prefix: tPrefix.trim(),
                preserve_paths,
                is_default: tIsDefault,
                enabled: tEnabled,
                expected_version: tVersion,
            };
            const saved = tId
                ? await api.send<GitPushTarget>(`/system/git-push-targets/${tId}`, 'PUT', payload)
                : await api.send<GitPushTarget>('/system/git-push-targets', 'POST', payload);
            await reloadTargets();
            editTarget(saved);
            setNotice(`共享推送仓库「${saved.name}」已保存，全平台管理员和内容编辑可直接使用。`);
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    async function testTarget(t: GitPushTarget) {
        setBusy(true); setError(''); setNotice('');
        try {
            const res = await api.send<{ accessible: boolean; default_branch: string | null }>(`/system/git-push-targets/${t.id}/test`, 'POST', {});
            setNotice(`连接成功：「${t.name}」可访问，远端默认分支为 ${res.default_branch || '（空仓库）'}。`);
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    function openDeleteTarget(t: GitPushTarget) {
        setDeleteTargetItem(t);
        setDeleteConfirm('');
        setDeleteError('');
    }
    async function confirmDeleteTarget(e: React.FormEvent) {
        e.preventDefault();
        if (!deleteTargetItem || busy) return;
        setBusy(true); setDeleteError(''); setError(''); setNotice('');
        try {
            await api.send(`/system/git-push-targets/${deleteTargetItem.id}`, 'DELETE', {
                expected_version: deleteTargetItem.version,
                confirmation: deleteConfirm.trim(),
            });
            const removed = deleteTargetItem;
            setDeleteTargetItem(null);
            if (tId === removed.id) resetTarget();
            await reloadTargets();
            setNotice(`已删除共享推送仓库「${removed.name}」。`);
        } catch (err) {
            setDeleteError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="page">
            <div className="page-heading">
                <div>
                    <h1>Git 服务配置</h1>
                    <p>维护授权 Git 主机证书以及全平台共享推送仓库，支持管理员与内容编辑一键推送标准手册源。</p>
                </div>
                <span style={{ display: 'flex', gap: 8 }}>
                    {onHelp && <HelpButton onClick={onHelp} />}
                    {tab === 'servers'
                        ? <Button disabled={busy} onClick={reset}>添加 Git 服务</Button>
                        : <Button disabled={busy} onClick={resetTarget}>新建共享推送仓库</Button>}
                </span>
            </div>

            <div className="segmented" style={{ marginBottom: 18 }}>
                <button type="button" className={tab === 'servers' ? 'active' : ''} onClick={() => { setTab('servers'); setError(''); setNotice(''); }}>
                    Git 服务主机与证书 ({items.length})
                </button>
                <button type="button" className={tab === 'push-targets' ? 'active' : ''} onClick={() => { setTab('push-targets'); setError(''); setNotice(''); }}>
                    共享推送仓库 ({pushTargets.length})
                </button>
            </div>

            <ErrorBox error={error} onClose={() => setError('')} />
            {notice && <p role="status" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><CheckCircle2 size={16} color="#16a34a" />{notice}</p>}

            {tab === 'servers' ? (
                <>
                    <div className="source-grid">
                        {items.map(e => (
                            <article className="source-card" key={e.authority}>
                                <button type="button" className="git-server-edit" disabled={busy} onClick={() => edit(e)}>
                                    <h3>{e.name}</h3>
                                    <p>{e.authority} · {e.enabled ? '已启用' : '已禁用'}</p>
                                    <p>{e.ca_pem ? '使用专用 CA 证书' : '使用系统默认可信证书'} · {e.origin === 'environment' ? '来自启动配置' : '页面配置'}</p>
                                </button>
                                <div className="form-footer">
                                    <Button type="button" disabled={busy} onClick={() => edit(e)}>编辑配置</Button>
                                    <Button type="button" kind={e.enabled ? 'danger-quiet' : 'primary'} disabled={busy} aria-label={`${e.enabled ? '禁用' : '启用'}${e.name}`} onClick={() => void toggle(e)}>{e.enabled ? '禁用' : '启用'}</Button>
                                </div>
                            </article>
                        ))}
                    </div>
                    <form onSubmit={e => void save(e)} style={{ maxWidth: 760, marginTop: 24 }}>
                        <h3>{editing ? '编辑 Git 服务' : '添加 Git 服务'}</h3>
                        <Field label="服务名称"><input required disabled={busy} maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="例如：Bitahub GitLab" /></Field>
                        <Field label="主机名" hint="只填域名或 IPv4，例如 gitlab.bitahub.com，不含 https:// 或仓库路径。"><input required disabled={busy || editing} value={host} onChange={e => setHost(e.target.value)} maxLength={253} /></Field>
                        <Field label="HTTPS 端口"><input type="number" min={1} max={65535} required disabled={busy || editing} value={port} onChange={e => setPort(e.target.valueAsNumber)} /></Field>
                        <p className="muted">服务状态：{editing ? (enabled ? '已启用' : '已禁用') : '保存后启用'}{editing && '，可通过上方服务卡片的按钮切换。'}</p>
                        <Field label="内部 CA 证书（可选）" hint="粘贴 PEM 格式的公开 CA 证书，可包含证书链；不要填写私钥。不填写时使用 Git 的默认可信证书。"><textarea rows={6} maxLength={65536} disabled={busy} value={ca} onChange={e => setCA(e.target.value)} style={{ width: '100%' }} /></Field>
                        <p className="muted">只支持 HTTPS，不关闭证书验证。停用会阻止新的凭据访问、验证、导入与推送，不影响已导入的基线。</p>
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={reset}>清空表单</Button>
                            <Button kind="primary" disabled={busy}>{busy ? '保存中…' : '保存 Git 服务'}</Button>
                        </div>
                    </form>
                </>
            ) : (
                <>
                    <p className="muted" style={{ marginBottom: 14 }}>
                        在此配置全平台共享的 GitLab 推送仓库和访问令牌（加密保存在系统凭据库，绝不回显给前端）。添加前请先在「Git 服务主机与证书」中启用对应主机名（如 <code>gitlab.bitahub.com</code>）。
                    </p>
                    <div className="source-grid">
                        {pushTargets.map(t => (
                            <article className="source-card" key={t.id}>
                                <button type="button" className="git-server-edit" disabled={busy} onClick={() => editTarget(t)}>
                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                                        <h3 style={{ margin: 0 }}>{t.name}</h3>
                                        {t.is_default && <Badge tone="green">默认</Badge>}
                                        <Badge tone="neutral">{t.enabled ? '已启用' : '已禁用'}</Badge>
                                    </div>
                                    <p style={{ wordBreak: 'break-all' }}>{t.repository_url}</p>
                                    <p>凭证：{t.token_configured ? `已配置（${t.username}）` : '未配置'} · 分支前缀：<code>{t.default_branch_prefix || '无'}</code></p>
                                </button>
                                <div className="form-footer">
                                    <Button type="button" disabled={busy} onClick={() => editTarget(t)}>编辑</Button>
                                    <Button type="button" disabled={busy} onClick={() => void testTarget(t)}>测试连接</Button>
                                    <Button type="button" kind="danger-quiet" disabled={busy} onClick={() => openDeleteTarget(t)}><Trash2 size={14} />删除</Button>
                                </div>
                            </article>
                        ))}
                    </div>

                    <form onSubmit={e => void saveTarget(e)} style={{ maxWidth: 760, marginTop: 24 }}>
                        <h3>{tId ? '编辑共享推送仓库' : '新建共享推送仓库'}</h3>
                        <Field label="配置名称"><input required disabled={busy} maxLength={200} value={tName} onChange={e => setTName(e.target.value)} placeholder="例如：标准产品文档主仓" /></Field>
                        <Field label="远程仓库地址" hint={`默认回显：${defaultRepoUrl}，须为已授权主机上的 HTTPS 地址。`}>
                            <input required type="url" disabled={busy} value={tUrl} onChange={e => setTUrl(e.target.value)} placeholder={defaultRepoUrl} />
                        </Field>
                        <Field label="认证用户名" hint="GitLab Personal/Project Access Token 通常填 oauth2。">
                            <input required disabled={busy} maxLength={200} value={tUser} onChange={e => setTUser(e.target.value)} />
                        </Field>
                        <Field label="访问令牌（Personal / Project Access Token）" hint={tId ? '留空表示保持已保存的令牌不变；输入新令牌将覆盖更新。' : '需要 write_repository 权限，加密存储，保存后不可查看明文。'}>
                            <input type="password" autoComplete="off" required={!tId} disabled={busy} value={tToken} onChange={e => setTToken(e.target.value)} placeholder={tId ? '留空保持不变' : '粘贴 GitLab Access Token'} />
                        </Field>
                        <Field label="默认分支前缀" hint="推送弹窗打开时将自动建议此前缀，例如 manual/。">
                            <input disabled={busy} maxLength={100} value={tPrefix} onChange={e => setTPrefix(e.target.value)} placeholder="manual/" />
                        </Field>
                        <Field label="保留路径白名单（逗号分隔）" hint="推送覆盖文档时，远端仓库中以下运维/部署路径将完整保留，不会被删除或覆盖。">
                            <input disabled={busy} value={tPreserve} onChange={e => setTPreserve(e.target.value)} />
                        </Field>
                        <div style={{ display: 'flex', gap: 18, margin: '10px 0 16px' }}>
                            <label className="check-line"><input type="checkbox" disabled={busy} checked={tIsDefault} onChange={e => setTIsDefault(e.target.checked)} />设为全平台默认推送目标</label>
                            <label className="check-line"><input type="checkbox" disabled={busy} checked={tEnabled} onChange={e => setTEnabled(e.target.checked)} />启用该推送目标</label>
                        </div>
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={resetTarget}>清空表单</Button>
                            <Button kind="primary" disabled={busy}>{busy ? '保存中…' : '保存共享推送仓库'}</Button>
                        </div>
                    </form>
                </>
            )}
            {deleteTargetItem && (
                <Modal title="删除共享推送仓库" closeDisabled={busy} onClose={() => { if (!busy) setDeleteTargetItem(null); }}>
                    <form onSubmit={e => void confirmDeleteTarget(e)}>
                        <p>将删除共享推送仓库「<strong>{deleteTargetItem.name}</strong>」及其保存的访问令牌，删除后不可恢复（历史推送记录仍保留）。若存在排队或运行中的推送任务，系统将阻止删除。</p>
                        <Field label="输入配置名称以确认删除" hint={`请完整输入：${deleteTargetItem.name}`}>
                            <input
                                autoFocus
                                autoComplete="off"
                                disabled={busy}
                                value={deleteConfirm}
                                onChange={e => setDeleteConfirm(e.target.value)}
                                placeholder={deleteTargetItem.name}
                            />
                        </Field>
                        <ErrorBox error={deleteError} />
                        <div className="form-footer">
                            <Button type="button" disabled={busy} onClick={() => setDeleteTargetItem(null)}>取消</Button>
                            <Button kind="danger" disabled={busy || deleteConfirm.trim() !== deleteTargetItem.name}>
                                {busy ? '正在删除…' : '确认删除'}
                            </Button>
                        </div>
                    </form>
                </Modal>
            )}
        </div>
    );
}
