import {useState} from 'react';
import {Field} from './ui';
const chinese=[['Microsoft YaHei','微软雅黑（Microsoft YaHei）'],['宋体','宋体'],['SimSun','宋体（SimSun）'],['黑体','黑体'],['SimHei','黑体（SimHei）'],['微软雅黑','微软雅黑'],['仿宋','仿宋'],['FangSong','仿宋（FangSong）'],['等线','等线'],['DengXian','等线（DengXian）'],['KaiTi','楷体（KaiTi）'],['楷体','楷体'],['Noto Sans CJK SC','思源黑体（Noto Sans CJK SC）'],['Noto Serif CJK SC','思源宋体（Noto Serif CJK SC）']];
const latin=['Arial','Calibri','Aptos','Times New Roman','Cambria','Georgia','Verdana','Tahoma','Consolas','Courier New'].map(name=>[name,name]);
export default function FontPicker({label,value,onChange,disabled,chineseFont=false}:{label:string;value:string;onChange:(value:string)=>void;disabled:boolean;chineseFont?:boolean}){
 const choices=chineseFont?chinese:latin,known=choices.some(([name])=>name===value);
 const [custom,setCustom]=useState(!known);
 const useCustom=custom||!known;
 return <div><Field label={label}><select disabled={disabled} value={useCustom?'__custom__':value} onChange={e=>{if(e.target.value==='__custom__')setCustom(true);else{setCustom(false);onChange(e.target.value);}}}>{choices.map(([name,text])=><option key={name} value={name}>{text}</option>)}<option value="__custom__">自定义字体…</option></select></Field>{useCustom&&<Field label={'自定义'+label} hint="请输入电脑上已安装的字体名称。"><input required maxLength={80} disabled={disabled} value={value} onChange={e=>onChange(e.target.value)}/></Field>}</div>;
}
