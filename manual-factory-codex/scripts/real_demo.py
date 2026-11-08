"""Company-source sample export with isolated project differences, no source edits."""
import argparse
import re
from pathlib import Path
from manual_factory.storage import read_snapshot, atomic_json, collect, checksums
from manual_factory.overlay import merge
from manual_factory.exporters import export_batch

p = argparse.ArgumentParser()
p.add_argument('--storage', type=Path, required=True)
p.add_argument('--baseline', required=True)
p.add_argument('--node', required=True)
p.add_argument('--node-packages', required=True)
a = p.parse_args()
baseline, files = read_snapshot(a.storage, a.baseline)
candidates = [d for d in baseline['documents'] if '![' in d['body'] and not re.search(r'<[A-Z]|^import ', d['body'], re.M)]
chosen = min(candidates, key=lambda d: len(d['body']))
operations = [{'op':'REMOVE','doc_id':d['id']} for d in baseline['documents'] if d['id'] != chosen['id']]
operations.append({'op':'OVERRIDE','doc_id':chosen['id'],'content':chosen['body']+'\n\n## Project note\n\nThis chapter belongs to {{PLATFORM}}.\n'})
project = {'name':'Project Manual POC Sample','baseline_id':baseline['id'],'variables':{'PLATFORM':'POC project'},'operations':operations}
revision, merged = merge(baseline,files,project)
# Replace one existing screenshot with the same pixels encoded again to exercise image mapping without invented UI.
from PIL import Image
from manual_factory.overlay import resolve_resource
import io
url = re.search(r'!\[[^\]]*\]\(([^\s)]+)',chosen['body'])[1]
key = resolve_resource(chosen['file'],url,baseline.get('base_url','/'))
image = Image.open(io.BytesIO(files[key])); stream = io.BytesIO(); image.save(stream,format='PNG')
revision, merged = merge(baseline,files,project,{key:stream.getvalue()})
result = export_batch(a.storage,baseline,revision,merged,['zip','docx'],a.node,a.node_packages)
atomic_json(a.storage.parent/'real-demo-result.json',result)
print({'sample_file':chosen['file'],'image_resource':key,'result':result})
raise SystemExit(0 if result['state']=='succeeded' else 1)
