import {Api} from './api';
import type {Job} from './types';
import DownloadButton from './DownloadButton';
export default function FrozenReports({api,jobs}:{api:Api;jobs:Job[]}){
 return <section><h4>历史批次质量报告</h4><p>报告对应生成时的固定内容；旧批次可能没有报告，过期后不可下载。</p>{jobs.filter(j=>!['queued','running','deleted'].includes(j.state)).map(j=><p key={j.id}>{new Date(j.created_at).toLocaleString('zh-CN')} <DownloadButton api={api} path={`/exports/${j.id}/quality-report`} fileName={`quality-${j.id}.json`} label={`下载批次报告 ${j.id.slice(-8)}`}/></p>)}</section>;
}
