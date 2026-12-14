import {useState} from 'react';
import {Api} from './api';
import {Button,Field,ErrorBox,PasswordInput} from './ui';
export default function Account({api,onChanged,protectedAccount=false}:{api:Api;onChanged:()=>void;protectedAccount?:boolean}){
 const [current,setCurrent]=useState(''),[password,setPassword]=useState(''),[again,setAgain]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 if(protectedAccount)return <div className="page"><h1>账户设置</h1><p>systemuser 为受保护的超级管理员，不支持修改密码或账户信息。</p></div>;
 return <div className="page"><h1>账户设置</h1><p>修改密码后，需要重新登录。忘记密码时请联系管理员重置。</p><ErrorBox error={error}/><form onSubmit={async e=>{e.preventDefault();if(password!==again){setError('两次输入的新密码不一致。');return;}setBusy(true);setError('');try{await api.send('/me/password','PUT',{current_password:current,password});setCurrent('');setPassword('');setAgain('');onChanged();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}><Field label="当前密码"><PasswordInput autoComplete="current-password" required value={current} onChange={e=>setCurrent(e.target.value)}/></Field><Field label="新密码" hint="10～256 个字符"><PasswordInput autoComplete="new-password" required minLength={10} maxLength={256} value={password} onChange={e=>setPassword(e.target.value)}/></Field><Field label="再次输入新密码"><PasswordInput autoComplete="new-password" required minLength={10} maxLength={256} value={again} onChange={e=>setAgain(e.target.value)}/></Field><Button kind="primary" disabled={busy}>修改密码并重新登录</Button></form></div>;
}
