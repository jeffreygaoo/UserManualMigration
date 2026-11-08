"""Generate a reproducible Word demonstration from a real read-only source."""
import argparse
import collections
from pathlib import Path
from docx import Document

from manual_factory.importers import import_local
from manual_factory.overlay import merge
from manual_factory.exporters import export_batch
from manual_factory.storage import collect, checksums, read_snapshot, atomic_json


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--work',required=True,type=Path)
    parser.add_argument('--node',required=True,type=Path)
    parser.add_argument('--node-packages',required=True,type=Path)
    args=parser.parse_args()
    baseline=import_local(args.source,args.work/'storage',[args.source])
    _,files=read_snapshot(args.work/'storage',baseline['id'])
    project={'name':'BitaHub 平台','platform_name':'BitaHub','baseline_id':baseline['id']}
    revision,frozen=merge(baseline,files,project)
    result=export_batch(args.work/'storage',baseline,revision,frozen,['zip','docx'],args.node,args.node_packages)
    report={'result':result,'source_unchanged':checksums(collect(args.source)[0])==baseline['files'],
            'documents':len(revision['documents']), 'template':revision['word_template']}
    if result['artifacts']['docx']['state']=='succeeded':
        target=args.work/'storage/exports'/result['id']/'manual.docx'
        doc=Document(target)
        report['structure']={'tables':len(doc.tables),'images':len(doc.inline_shapes),
                             'chapter_headings':sum(p.style.name=='Heading 1' for p in doc.paragraphs),
                             'hyperlinks':len(doc.element.xpath('.//w:hyperlink')),
                             'unfilled_slots':any('{{PROJECT_NAME}}' in p.text for p in doc.paragraphs)}
        report['word_diagnostics']=dict(collections.Counter(d['code'] for d in result['word_report']['diagnostics']))
    atomic_json(args.work/'report.json',report)
    print({k:v for k,v in report.items() if k!='result'})
    print({'state':result['state'],'artifacts':result['artifacts']})
    return 0 if result['state']=='succeeded' else 1


if __name__=='__main__': raise SystemExit(main())
