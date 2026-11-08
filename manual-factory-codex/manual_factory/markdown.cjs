// Trusted converter loaded from our package, not from the imported source repository.
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const trustedRequire = createRequire(path.join(path.resolve(process.argv[2]), '__factory__.js'));
const {marked} = trustedRequire('marked');
let text = fs.readFileSync(0, 'utf8');
const diagnostics = [];
const note = (code, message, severity='WARNING') => diagnostics.push({code,message,severity});
const code = [];
// A per-conversion nonce prevents literal source text from impersonating placeholders.
const marker = 'FACTORY'+require('node:crypto').randomBytes(16).toString('hex')+'CODE';
text = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, s => {
  code.push(s); return '\n'+marker+(code.length-1)+'END\n';
});
// Code spans are literal Markdown, including braces and angle-bracket placeholders.
text = text.replace(/(`+)([\s\S]*?)\1(?!`)/g, s => {
  code.push(s); return marker+(code.length-1)+'END';
});
text = text.replace(/^import\s[\s\S]*?;\s*$/gm, '');
const supported = new Set(['DocFeedback','DocHero','DocCard','DocCardGroup','Steps','StepItem','Tabs','TabItem','Badge']);
for (const name of new Set([...text.matchAll(/<([A-Z][\w.]*)\b/g)].map(m=>m[1]))) {
  if (!supported.has(name)) note('MDX_COMPONENT_UNSUPPORTED', 'No Word adapter for '+name, 'BLOCKER');
}
function attrs(s) { return Object.fromEntries([...s.matchAll(/([\w]+)\s*=\s*"([^"\n]*)"/g)].map(m=>[m[1],m[2]])); }
text=text.replace(/<DocFeedback\b[\s\S]*?\/>/g,()=>{note('FEEDBACK_OMITTED','Interactive feedback has no print equivalent');return '';});
text=text.replace(/<DocHero\b([\s\S]*?)\/>/g,(_,s)=>{
  note('HERO_STATIC','Hero is expanded into text; action expressions require review');
  const a=attrs(s); return '\n\n'+[a.badgeText,a.title,a.highlightText,a.subtitle].filter(Boolean).join('\n\n')+'\n\n';
});
text=text.replace(/<DocCard\b([\s\S]*?)\/>/g,(_,s)=>{
  const a=attrs(s); note('CARD_STATIC','Card converted to title, description and link');
  return '\n\n**'+(a.title||'')+'**\n\n'+(a.description||'')+(a.href?' [View chapter]('+a.href+')':'')+'\n\n';
});
for (const tag of ['StepItem','TabItem']) text=text.replace(new RegExp('<'+tag+'\\b([^>]*)>([\\s\\S]*?)<\\/'+tag+'>','g'),(_,s,body)=>{
  const a=attrs(s); note('SECTION_STATIC', tag+' expanded as a section');
  const lines=body.split('\n'); const nonempty=lines.filter(s=>s.trim());
  const indent=Math.min(...nonempty.map(s=>(s.match(/^ */)||[''])[0].length),999);
  return '\n\n### '+(a.title||a.label||a.value||'Step')+'\n\n'+lines.map(s=>s.slice(indent)).join('\n')+'\n\n';
});
text=text.replace(/<\/?(?:DocCardGroup|Steps|Tabs|Badge)\b[^>]*>/g, '');
text=text.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
text=text.replace(/^(#{1,6}\s+.*?)\s+\{#([\w\u0080-\uffff-]+)\}\s*$/gm, (_, heading) => {
  note('HEADING_ANCHOR_STATIC', 'Explicit heading anchor omitted from print; heading text retained');
  return heading;
});
if (/\{[^\n]*\}/.test(text)) note('MDX_EXPRESSION', 'Unmapped JSX expression requires an adapter', 'BLOCKER');
text=text.replace(/^\s*:::(\w+)(.*)$/gm,(_,type,title)=>{note('ADMONITION_STATIC','Admonition converted to labelled text');return '\n**'+(title.trim()||type)+'**\n';});
text=text.replace(/^\s*:::\s*$/gm,'\n');
text=text.replace(new RegExp(marker+'(\\d+)END','g'),(_,n)=>code[Number(n)]);
const html=marked.parse(text,{gfm:true});
process.stdout.write(JSON.stringify({html,diagnostics}));
