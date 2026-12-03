import { AlertTriangle, Info } from 'lucide-react';
import type { HelpBlock } from './helpTypes';

export function HelpBlocks({ blocks, print = false }: {
    blocks: HelpBlock[];
    print?: boolean;
}) {
    return <>{blocks.map((block, index) => {
        switch (block.type) {
            case 'image': return <figure key={index}><a href={block.src} target="_blank" rel="noreferrer"><img src={block.src} alt={block.text} style={{maxWidth:'100%',height:'auto'}}/></a><figcaption>{block.text}</figcaption></figure>;
            case 'heading': return <h3 key={index}>{block.text}</h3>;
            case 'paragraph': return <p key={index}>{block.text}</p>;
            case 'steps': return <ol key={index}>{block.items.map((item, i) => <li key={i}>{item}</li>)}</ol>;
            case 'list': return <ul key={index}>{block.items.map((item, i) => <li key={i}>{item}</li>)}</ul>;
            case 'note': return <div key={index} className={print ? 'help-print-note' : 'help-note'}><Info size={print ? 12 : 17}/><span>{block.title && <b>{block.title}</b>}{block.text}</span></div>;
            case 'warning': return <div key={index} className={print ? 'help-print-warning' : 'help-warning'}><AlertTriangle size={print ? 12 : 17}/><span>{block.title && <b>{block.title}</b>}{block.text}</span></div>;
        }
    })}</>;
}
