import { useState } from 'react';
import { Api } from './api';
import { Button, ErrorBox, Field, useDialog } from './ui';
import type { Chapter } from './types';
type Preview = { ignore_case:boolean; edit_version: number; chapter_count: number; matches: { id: string; doc_id: string; title: string; file: string; line: number; kind?: string; matched_text?:string; prefix: string; suffix: string; before: string; after: string }[]; skipped: { doc_id: string; title: string; file: string; line: number; context: string; reason: string }[] };
export default function BatchReplace({ api, projectId, version, chapters, currentId, apply, disabled, canUndo, undo }: {
    api: Api; projectId: string; version: number; chapters: Chapter[]; currentId?: string;
    canUndo: boolean; undo: () => Promise<boolean>;
    apply: (payload: object) => Promise<boolean>; disabled: boolean;
}) {
    const dialog = useDialog();
    const [ignoreCase,setIgnoreCase]=useState(true);
    const [includeAttributes,setIncludeAttributes]=useState(false);
    const [find, setFind] = useState(''), [replacement, setReplacement] = useState(''), [scope, setScope] = useState('all');
    const [preview, setPreview] = useState<Preview | null>(null), [selected, setSelected] = useState<string[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState(false);
    const reset = () => { setPreview(null); setSelected([]); setDone(false); setError(''); };
    const payload = () => ({ expected_revision: version, find, replacement, include_attributes:includeAttributes, ignore_case:ignoreCase, document_ids: scope === 'current' ? [currentId] : null });
    async function search() {
        setBusy(true); setError(''); setDone(false); setPreview(null);
        try { const result = await api.send<Preview>(`/projects/${projectId}/replacements/preview`, 'POST', payload()); setPreview(result); setSelected(result.matches.map(m => m.id)); }
        catch (e) { setError((e as Error).message); }
        finally { setBusy(false); }
    }
    async function commit() {
        if (!preview || !(await dialog.confirm({ title: '确认批量替换', message: `将替换选中的 ${selected.length} 处文字，保存为项目修改。确认继续？` }))) return;
        setBusy(true);
        try { if (await apply({ ...payload(), expected_revision: preview.edit_version, ignore_case:preview.ignore_case, match_ids: selected })) { setPreview(null); setSelected([]); setDone(true); } }
        finally { setBusy(false); }
    }
    return <div className="batch-replace"><p className="muted">按原文文字查找，默认忽略大小写；可取消勾选以区分大小写。支持普通正文及组件、HTML 标签之间的文字；默认保护标签属性、表达式、代码、图片、链接地址和变量占位符；可勾选开放静态文案属性。章节元数据保持原样。</p>
        <label className="check-line"><input type="checkbox" checked={ignoreCase} disabled={busy||disabled} onChange={e=>{setIgnoreCase(e.target.checked);reset();}}/>忽略大小写</label>
        <label className="check-line"><input type="checkbox" checked={includeAttributes} disabled={busy||disabled} onChange={e=>{setIncludeAttributes(e.target.checked);reset();}}/>包含组件文案属性（title、label、description、placeholder、alt；不含动态表达式；替换值不含引号和 &）</label>{canUndo&&<Button disabled={busy||disabled} onClick={async()=>{if((await dialog.confirm({title:'撤销批量替换',message:'撤销最近一次批量替换？'}))&&await undo())reset();}}>撤销最近一次批量替换</Button>}<Field label="查找文字"><input disabled={busy || disabled} value={find} maxLength={200} onChange={e => { setFind(e.target.value); reset(); }} /></Field>
        <Field label="替换为" hint="可留空以删除文字；请输入普通单行文字。"><input disabled={busy || disabled} value={replacement} maxLength={2000} onChange={e => { setReplacement(e.target.value); reset(); }} /></Field>
        <Field label="查找范围"><select disabled={busy || disabled} value={scope} onChange={e => { setScope(e.target.value); reset(); }}><option value="all">全部交付章节（{chapters.length} 篇）</option><option value="current" disabled={!currentId}>当前章节</option></select></Field>
        <Button disabled={disabled || busy || !find || find === replacement} onClick={() => void search()}>{busy ? '处理中…' : '预览命中'}</Button><ErrorBox error={error} />
        {done && <p role="status">替换已保存，可在章节中查看或恢复标准内容。</p>}
        {preview && <><p role="status">命中 {preview.matches.length} 处，涉及 {preview.chapter_count} 篇章节。{preview.edit_version !== version && '项目已变化，请重新预览。'}</p>
            {!!preview.matches.length && <label className="check-line"><input disabled={busy || disabled} type="checkbox" checked={selected.length === preview.matches.length} onChange={e => setSelected(e.target.checked ? preview.matches.map(m => m.id) : [])} />选择全部命中</label>}
            <div className="replacement-results">{preview.matches.map(match => <div className="replacement-match" key={match.id}><label><input disabled={busy || disabled} aria-label={`替换 ${match.title} 正文第 ${match.line} 行`} type="checkbox" checked={selected.includes(match.id)} onChange={e => setSelected(ids => e.target.checked ? [...ids, match.id] : ids.filter(id => id !== match.id))} /><strong>{match.title}</strong> · 正文第 {match.line} 行{match.kind==='attribute'?'（组件文案属性）':''}</label><small>{match.file}</small><p><b>替换前</b> {match.prefix}<mark>{match.matched_text??find}</mark>{match.suffix}</p><p><b>替换后</b> {match.prefix}<mark>{replacement || '（删除）'}</mark>{match.suffix}</p></div>)}</div>
            {!!preview.skipped.length && <details><summary>保留 {preview.skipped.length} 处受保护命中</summary><p className="muted">以下命中保持原样，同篇章节的其他正文仍可替换。</p>{preview.skipped.map((s,i) => <div className="replacement-match" key={`${s.doc_id}-${i}`}><strong>{s.title} · 正文第 {s.line} 行</strong><small>{s.file}</small><p>{s.reason}</p><p>{s.context}</p></div>)}</details>}
            <div className="form-footer"><Button kind="primary" disabled={disabled || busy || !selected.length || preview.edit_version !== version} onClick={() => void commit()}>替换选中的 {selected.length} 处</Button></div>
        </>}
    </div>;
}

