"""Isolated real-source pilot using application services and actual export children."""
import argparse
import json
import time
from dataclasses import replace
from pathlib import Path
from manual_factory.settings import Settings,Principal
from manual_factory.service import Service
from manual_factory.worker import Worker
from manual_factory.storage import collect,checksums,atomic_json,read_snapshot
from manual_factory.parser import serialize_doc
from manual_factory.local_tools import backup,restore


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--work',type=Path,required=True)
    parser.add_argument('--node',type=Path,required=True)
    parser.add_argument('--node-packages',type=Path,required=True)
    args=parser.parse_args()
    if args.work.exists(): raise SystemExit('Choose a new isolated pilot directory')
    args.work.mkdir(parents=True)
    started=time.monotonic();steps=[]
    source=args.source.resolve();before=checksums(collect(source)[0])
    settings=Settings(args.work/'storage',allowed_roots=(source,),node=args.node,node_packages=args.node_packages)
    actor=Principal('pilot-admin','admin');service=Service(settings)
    def record(name):
        steps.append(name);atomic_json(args.work/'progress.json',{'steps':steps})
    imported=service.import_source(actor,'真实标准手册试点','local',{'directory':str(source)})
    baseline=service.baselines(actor,imported['baseline_id'])
    record('real_source_import')
    values={'name':'真实手册隔离试点 A','baseline_id':imported['baseline_id']}
    project=service.create_project(actor,values);other=service.create_project(actor,{**values,'name':'隔离对照项目 B'})
    doc=min(baseline['documents'],key=lambda d:len(d['body']))
    original=service.document(actor,other['id'],doc['id'])['draft_content']
    service.mutate(actor,project['id'],1,'operations',[{'op':'OVERRIDE','doc_id':doc['id'],'content':serialize_doc(doc)+'\n\n试点核验标记：仅存在于隔离试点项目，不属于标准产品说明。\n'}])
    assert service.document(actor,other['id'],doc['id'])['draft_content']==original
    service.mutate(actor,project['id'],2,'delivery',{'manual_version':'PILOT-1','release_date':'2026-11-06','platform_version':'试点核验，不声明产品发行版本'})
    record('project_edit_delivery_and_cross_project_isolation')
    quality=service.quality_report(actor,project['id']);atomic_json(args.work/'live-quality.json',quality)
    assert quality['can_export_zip'] and quality['can_export_docx']
    record('full_real_quality_preflight')
    first=service.enqueue(actor,project['id'],3,['zip','docx'])
    Worker(settings).run_once()
    finished=service.job(actor,first['id'])
    assert finished['state']=='succeeded',finished.get('error') or finished.get('result')
    binaries={kind:service.artifact(actor,first['id'],kind).read_bytes() for kind in ('zip','docx')}
    frozen=service.frozen_quality_report(actor,first['id']).read_bytes()
    record('full_real_dual_export_and_frozen_report')
    service.mutate(actor,project['id'],3,'delivery',{'manual_version':'PILOT-2','release_date':'2026-11-06','platform_version':'试点核验，不声明产品发行版本'})
    second=service.enqueue(actor,project['id'],4,['zip']);Worker(settings).run_once()
    assert service.job(actor,second['id'])['state']=='succeeded'
    comparison=service.compare_revisions(actor,project['id'],first['revision_id'],second['revision_id'])
    assert comparison['delivery']['before']['manual_version']=='PILOT-1'
    assert comparison['delivery']['after']['manual_version']=='PILOT-2'
    assert service.frozen_quality_report(actor,first['id']).read_bytes()==frozen
    record('historical_version_isolation_and_comparison')
    backup(settings.storage,args.work/'backup',offline=True)
    restore(args.work/'backup',args.work/'restored',offline=True)
    restored=Service(replace(settings,storage=args.work/'restored'))
    for kind,data in binaries.items(): assert restored.artifact(actor,first['id'],kind).read_bytes()==data
    assert restored.frozen_quality_report(actor,first['id']).read_bytes()==frozen
    record('real_storage_backup_restore_byte_identity')
    assert checksums(collect(source)[0])==before
    from docx import Document
    word=Document(service.artifact(actor,first['id'],'docx'))
    report={'steps':steps,'source_unchanged':True,'baseline_documents':len(baseline['documents']),
            'source_files':len(before),'first_job':first['id'],'second_job':second['id'],
            'word_structure':{'chapter_headings':sum(p.style.name=='Heading 1' for p in word.paragraphs),'tables':len(word.tables),'images':len(word.inline_shapes)},
            'seconds':round(time.monotonic()-started,2),'build_validation':'not_run','visual_qa':'not_run',
            'transport':'application_services_with_real_export_child','customer_acceptance':False}
    atomic_json(args.work/'report.json',report);print(json.dumps(report,ensure_ascii=True))


if __name__=='__main__':main()
