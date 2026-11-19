export function materialLocation(raw:unknown):string {
 let value:unknown=raw;if(typeof raw==='string'){try{value=JSON.parse(raw);}catch{return '原始位置记录不可解析';}}
 if(!value||typeof value!=='object')return '未记录位置';const loc=value as Record<string,unknown>;
 if(typeof loc.line==='number'&&Number.isInteger(loc.line)&&loc.line>0)return `原文第 ${loc.line} 行`;
 if(typeof loc.body_index==='number'&&Number.isInteger(loc.body_index)&&loc.body_index>=0)return `Word 正文第 ${loc.body_index+1} 个块（段落或表格，非页码）`;
 return '其他来源位置';
}
