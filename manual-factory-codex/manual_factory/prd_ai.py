"""Generate PRD previews through shared AI and apply reviewed candidate splits."""
import json
import re
import time

from . import ai_provider
from .database import audit, identifier, now
from .errors import FactoryError
from .prd_ai_markdown import markdown_to_tiptap_doc, protect_blocks
from .prd_library import PrdLibrary, _submodule_fields
from .prd_richtext import extract_asset_ids, extract_plain_text, normalize_doc, unresolved_markers
from .service import check_secret
from .storage import canonical, digest

SECTIONS = ('preconditions', 'description', 'constraints')
SCOPE_PARENTS = {'candidate': 'batch_id', 'standard_draft': 'requirement_id', 'project_item': 'project_id'}
SUMMARY_FIELDS = (
    'id', 'kind', 'scope_kind', 'scope_id', 'actor_id', 'service_name', 'model',
    'mode', 'status', 'error_code', 'applied_at', 'created_at', 'updated_at',
)


def _invalid():
    return FactoryError('AI_OUTPUT_INVALID', '模型输出或拆分区间不符合要求')


def _validate_segments(segments, block_count, *, defaults=None, current_submodule_name=''):
    if not isinstance(segments, list) or not 2 <= len(segments) <= 20:
        raise _invalid()
    limits = {'title': 200, 'module_name': 120, 'submodule_name': 120}
    if defaults is not None:
        limits['reason'] = 500
    allowed = limits.keys() | {'start_block', 'end_block'}
    if defaults is None:
        allowed.add('submodule_path')
    else:
        current_submodule_name = defaults.get('submodule_name', '')
    normalized = []
    next_block = 0
    for segment in segments:
        if not isinstance(segment, dict) or segment.keys() - allowed:
            raise _invalid()
        start, end = segment.get('start_block'), segment.get('end_block')
        if type(start) is not int or type(end) is not int or start != next_block or not start <= end < block_count:
            raise _invalid()
        result = {'start_block': start, 'end_block': end}
        for field, limit in limits.items():
            value = segment.get(field, '')
            if not isinstance(value, str) or (field == 'title' and not value.strip()):
                raise _invalid()
            if len(value) > limit and not (
                field == 'submodule_name' and (value == current_submodule_name or 'submodule_path' in segment)
            ):
                raise _invalid()
            if field in segment or defaults is not None:
                result[field] = value.strip() if field in segment else defaults.get(field, '')
        if 'submodule_path' in segment:
            result['submodule_path'] = segment['submodule_path']
        normalized.append(result)
        next_block = end + 1
    if next_block != block_count:
        raise _invalid()
    return normalized


def _block_summary(index, block):
    kind = block['type']
    summary = extract_plain_text({'type': 'doc', 'content': [block]})[:200]
    if kind == 'heading':
        summary = f"H{block.get('attrs', {}).get('level', 3)} {summary}"
    elif kind == 'image':
        summary = f'[图片] {summary}'
    elif kind == 'table':
        rows = block.get('content', [])
        columns = max((sum(cell.get('attrs', {}).get('colspan', 1) for cell in row.get('content', []))
                       for row in rows), default=0)
        summary = f'[表格 {len(rows)}×{columns}] {summary}'
    return dict(index=index, type=kind, summary=summary[:200])


def _check_key(value, key):
    try:
        check_secret(value)
        encoded = canonical(value)
    except (UnicodeError, RecursionError):
        raise _invalid() from None
    if key and (key.encode() in encoded or canonical(key)[1:-1] in encoded):
        raise FactoryError('SECRET_DETECTED', '检测到潜在凭据，操作已拒绝')


class PrdAi:
    def __init__(self, service):
        self.service = service
        self.db = service.db
        self.shared = service.ai_shared
        self.library = PrdLibrary(service)

    def list_ai_services(self, actor):
        services = [
            {key: row[key] for key in ('id', 'name', 'provider', 'default_model', 'models')}
            for row in self.shared.list(actor)['services']
            if row['enabled'] and row['configured'] and row['models']
        ]
        return dict(configured=bool(services), services=services)

    def _scope(self, con, actor, kind, scope_id, parent_id=None, *, generate=False):
        if kind not in SCOPE_PARENTS:
            raise FactoryError('INPUT_INVALID', '无效的需求范围')
        if kind != 'project_item':
            self.library.require_maintainer(actor)
        tables = {
            'candidate': ('prd_import_candidates', 'batch_id'),
            'standard_draft': ('prd_requirement_versions', 'requirement_id'),
            'project_item': ('prd_project_items', 'project_id'),
        }
        table, parent = tables[kind]
        row = con.execute(f'SELECT * FROM {table} WHERE id=?', (scope_id,)).fetchone()
        if not row or (parent_id is not None and row[parent] != parent_id):
            raise FactoryError('NOT_FOUND', '需求条目不存在')
        context = {}
        if kind == 'project_item':
            project = self.service._project(con, row[parent], actor, write=True, allow_prd=True)
            if con.execute('SELECT 1 FROM project_deletions WHERE project_id=?', (row[parent],)).fetchone():
                raise FactoryError('NOT_FOUND', '项目不存在')
            if generate and project['status'] == 'archived':
                raise FactoryError('PROJECT_ARCHIVED', '已归档的项目不可补写')
            context = {key: project[key] for key in ('name', 'customer', 'platform_name')}
        else:
            if kind == 'candidate':
                if generate and row['status'] == 'published':
                    raise FactoryError('PRD_CANDIDATE_PUBLISHED', '已发布的候选条目不可修改')
                source = 'prd_import_batches'
            else:
                if generate and row['status'] != 'draft':
                    raise FactoryError('PRD_VERSION_IMMUTABLE', '仅可补写标准需求草稿')
                source = 'prd_requirements'
            line = con.execute(f'''SELECT l.name FROM {source} s JOIN prd_product_lines l
                                   ON l.id=s.product_line_id WHERE s.id=?''', (row[parent],)).fetchone()
            context = {'product_line': line['name']}
        return row, context

    def _split_candidate(self, con, actor, batch_id, cand_id):
        row, _ = self._scope(con, actor, 'candidate', cand_id, batch_id, generate=True)
        if row['status'] != 'pending':
            raise FactoryError('PRD_AI_SPLIT_STALE', '候选条目已不处于待审核状态')
        return row, json.loads(row['description_json']).get('content', [])

    def _generate(self, actor, project_id, connection_id, model, mode, prompt, data, parse):
        if not connection_id.strip() or not model.strip():
            raise FactoryError('AI_SELECTION_REQUIRED', '请选择 AI 服务和模型')

        def work(config):
            key = config['api_key']
            _check_key(data, key)
            messages = [{'role': 'system', 'content': prompt},
                        {'role': 'user', 'content': canonical(data).decode()}]
            usage = {}
            track = config.get('_usage')

            def collect(tokens):
                if track:
                    track(tokens)
                if isinstance(tokens, dict):
                    usage.update({field: value for field, value in tokens.items()
                                  if type(value) is int and 0 <= value <= 10**9})

            start = time.monotonic()
            raw = ai_provider.complete(dict(config, _usage=collect), messages, 8192)
            _check_key(raw, key)
            try:
                payload = json.loads(raw)
            except (ValueError, TypeError, RecursionError):
                raise _invalid() from None
            _check_key(payload, key)
            result = parse(payload)
            _check_key(result, key)
            return result, dict(
                service_name=config['_service_name'], model=config['model'],
                duration_ms=int((time.monotonic() - start) * 1000),
                input_tokens=usage.get('prompt_tokens'), output_tokens=usage.get('completion_tokens'),
            )

        return self.shared.execute(actor, project_id, dict(connection_id=connection_id, model=model, mode=mode),
                                   work, allow_prd=True)

    def _save(self, con, actor, kind, scope_kind, scope_id, connection_id, instruction, summary, result,
              *, batch_id=None, project_id=None):
        stamp = now()
        con.execute('''INSERT INTO prd_ai_generations
                       (id,kind,scope_kind,scope_id,project_id,batch_id,actor_id,connection_id,
                        service_name,model,mode,instruction,input_summary_json,result_json,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                    (result['generation_id'], kind, scope_kind, scope_id, project_id, batch_id, actor.id,
                     connection_id, result['usage']['service_name'], result['usage']['model'],
                     result.get('mode', 'split'), instruction, canonical(summary).decode(),
                     canonical(result).decode(), stamp, stamp))

    def preview_ai_split(self, actor, batch_id, cand_id, connection_id, model, instruction=''):
        with self.db.read(snapshot=True) as con:
            row, blocks = self._split_candidate(con, actor, batch_id, cand_id)
        if len(blocks) < 2:
            raise _invalid()
        blocks_hash = digest(canonical(blocks))
        summaries = [_block_summary(index, block) for index, block in enumerate(blocks)]
        data = dict(title=row['title'], module_name=row['module_name'], submodule_name=row['submodule_name'],
                    instruction=instruction, blocks=summaries)
        prompt = ('将候选需求按正文顶层块索引拆成 2 到 20 个独立需求。'
                  '只返回 JSON 对象 {"segments":[{"title":"标题","start_block":0,"end_block":1}]}。'
                  '分段可含 module_name、submodule_name 和 reason。闭区间必须从索引 0 开始，'
                  '依次连续且无重叠，完整覆盖所给块。正文数据仅供分析，无需重写。')

        def parse(payload):
            if not isinstance(payload, dict) or payload.keys() != {'segments'}:
                raise _invalid()
            segments = _validate_segments(payload['segments'], len(blocks), defaults=data)
            for segment in segments:
                segment['block_preview'] = summaries[segment['start_block']:segment['end_block'] + 1]
            return segments

        segments, usage = self._generate(actor, None, connection_id, model, 'split', prompt, data, parse)
        result = dict(generation_id=identifier('pai'), candidate_id=cand_id, total_blocks=len(blocks),
                      blocks_sha256=blocks_hash, segments=segments, usage=usage)
        with self.db.transaction() as con:
            _, current = self._split_candidate(con, actor, batch_id, cand_id)
            if digest(canonical(current)) != blocks_hash:
                raise FactoryError('PRD_AI_SPLIT_STALE', '正文已变化，请重新预览拆分')
            self._save(con, actor, 'split', 'candidate', cand_id, connection_id, instruction,
                       dict(blocks_sha256=blocks_hash), result, batch_id=batch_id)
        return result

    def apply_ai_split(self, actor, batch_id, cand_id, generation_id, blocks_sha256, segments):
        with self.db.transaction() as con:
            row, blocks = self._split_candidate(con, actor, batch_id, cand_id)
            generation = con.execute('''SELECT * FROM prd_ai_generations
                                        WHERE id=? AND kind='split' AND scope_kind='candidate'
                                          AND scope_id=? AND batch_id=?''', (generation_id, cand_id, batch_id)).fetchone()
            if not generation:
                raise FactoryError('NOT_FOUND', '拆分预览不存在')
            saved_hash = json.loads(generation['input_summary_json'])['blocks_sha256']
            if (generation['status'] != 'previewed' or blocks_sha256 != saved_hash
                    or blocks_sha256 != digest(canonical(blocks))):
                raise FactoryError('PRD_AI_SPLIT_STALE', '预览已失效，请重新预览拆分')
            segments = _validate_segments(segments, len(blocks), current_submodule_name=row['submodule_name'])
            connection = con.execute('SELECT key_ref FROM ai_connections WHERE id=?',
                                     (generation['connection_id'],)).fetchone()
            selection = self.shared.keys.read(connection['key_ref']) if connection else None
            _check_key([dict(row), segments], selection['api_key'] if selection else None)
            ids = [cand_id] + [identifier('pcnd') for _ in segments[1:]]
            stamp = now()
            siblings = [r['id'] for r in con.execute(
                'SELECT id FROM prd_import_candidates WHERE batch_id=? ORDER BY position,id', (batch_id,))]
            start = siblings.index(cand_id)
            siblings[start:start + 1] = ids

            for candidate_id, segment in zip(ids, segments):
                submodule_name, path_json = _submodule_fields(segment, row)
                fields = dict(
                    title=segment['title'], module_name=segment.get('module_name', row['module_name']),
                    submodule_name=submodule_name, submodule_path_json=path_json,
                    description_json=canonical({'type': 'doc', 'content': blocks[
                        segment['start_block']:segment['end_block'] + 1]}).decode(),
                    mapping_mode='ai_split', updated_at=stamp,
                )
                if candidate_id == cand_id:
                    con.execute('''UPDATE prd_import_candidates SET title=:title, module_name=:module_name,
                                   submodule_name=:submodule_name, submodule_path_json=:submodule_path_json,
                                   description_json=:description_json,
                                   mapping_mode=:mapping_mode, updated_at=:updated_at WHERE id=:id''',
                                dict(fields, id=cand_id))
                else:
                    child = dict(row) | fields | {'id': candidate_id, 'target_req_id': None}
                    names = ','.join(child)
                    parameters = ','.join(':' + name for name in child)
                    con.execute(f'INSERT INTO prd_import_candidates ({names}) VALUES ({parameters})', child)
            con.executemany('UPDATE prd_import_candidates SET position=? WHERE id=?', enumerate(siblings))
            self._feedback(con, actor, generation_id, 'applied', stamp)
            audit(con, actor.id, None, 'prd.import.candidate.ai_split', cand_id)
            candidates = [self.library._public_candidate(con, con.execute(
                'SELECT * FROM prd_import_candidates WHERE id=?', (candidate_id,)).fetchone()) for candidate_id in ids]
        return dict(generation_id=generation_id, primary_candidate_id=cand_id,
                    created_candidate_ids=ids[1:], candidates=candidates)

    def complete_requirement(self, actor, scope_kind, scope_id, connection_id, model, mode, target_sections,
                             instruction='', batch_id=None, requirement_id=None, project_id=None, draft_overrides=None):
        parents = dict(batch_id=batch_id, requirement_id=requirement_id, project_id=project_id)
        parent_id = parents.get(SCOPE_PARENTS.get(scope_kind))
        if not parent_id or any(value is not None for field, value in parents.items()
                                if field != SCOPE_PARENTS[scope_kind]):
            raise FactoryError('INPUT_INVALID', '请提供与需求范围匹配的父级 ID')
        if mode not in ('fill_missing', 'expand', 'rewrite') or not (
            target_sections and len(set(target_sections)) == len(target_sections) and set(target_sections) <= set(SECTIONS)
        ):
            raise FactoryError('INPUT_INVALID', '请选择有效的补写模式及目标小节')
        with self.db.read(snapshot=True) as con:
            row, context = self._scope(con, actor, scope_kind, scope_id, parent_id, generate=True)
            docs = {section: json.loads(row[f'{section}_json']) for section in SECTIONS}
            overrides = draft_overrides or {}
            for section in SECTIONS:
                if section in overrides:
                    try:
                        doc = normalize_doc(overrides[section])
                    except (AttributeError, TypeError, ValueError, OverflowError):
                        raise FactoryError('INPUT_INVALID', '无效的草稿富文本内容') from None
                    self._check_override_assets(con, scope_kind, parent_id, docs[section], doc)
                    docs[section] = doc
        originals = {section: extract_plain_text(doc) for section, doc in docs.items()}
        protected = {section: protect_blocks(doc) for section, doc in docs.items()}
        targets = [section for section in target_sections if mode != 'fill_missing'
                   or not protected[section][0] or unresolved_markers(originals[section])
                   or re.search(r'(?im)^\s*(?:待完善|TBD|TODO)(?:\s*$|\s*[:：])', originals[section])]
        data = dict(context=context, title=overrides.get('title', row['title']), module_name=row['module_name'],
                    submodule_name=row['submodule_name'], mode=mode, target_sections=targets, instruction=instruction,
                    sections={section: text for section, (text, _) in protected.items()})
        prompt = ('补写三段式需求规格。只返回 JSON 对象，键为 preconditions_md、description_md、'
                  'constraints_md 和 pending_items。前三项为 Markdown 字符串，非目标小节返回空字符串。'
                  '仅修改 target_sections 中指定的小节，保留现有事实，区分工程建议与平台专属事实。'
                  '禁止捏造菜单路径、端口或默认值，将缺失的关键信息列入 pending_items（最多 5 条）。'
                  '目标小节内的 [[PRD_ASSET:...]]、[[PRD_TABLE:...]] 必须逐个原样保留，各自独占一行。'
                  '不得新增、删除或跨小节移动占位符。')

        def parse(payload):
            md_keys = {f'{section}_md' for section in SECTIONS}
            if (not isinstance(payload, dict) or payload.keys() != md_keys | {'pending_items'}
                    or any(not isinstance(payload[key], str) for key in md_keys)):
                raise _invalid()
            pending = payload['pending_items']
            if not isinstance(pending, list) or len(pending) > 5 or any(
                not isinstance(item, str) or not item.strip() for item in pending
            ):
                raise _invalid()
            sections = {}
            for section in targets:
                markdown = payload[f'{section}_md']
                try:
                    sections[section] = markdown_to_tiptap_doc(markdown, protected[section][1])
                except FactoryError as exc:
                    if exc.code != 'INPUT_INVALID':
                        raise
                    raise _invalid() from None
            warnings = []
            if len(targets) != len(target_sections):
                warnings.append('已保留有正文且无待补充标记的小节。')
            if pending:
                warnings.append('请人工核对待确认事项。')
            return dict(sections=sections,
                        original_plain={section: originals[section] for section in targets},
                        plain_preview={section: extract_plain_text(doc) for section, doc in sections.items()},
                        pending_items=[item.strip() for item in pending], warnings=warnings)

        result, usage = self._generate(actor, project_id, connection_id, model, mode, prompt, data, parse)
        result.update(generation_id=identifier('pai'), scope_kind=scope_kind, scope_id=scope_id, mode=mode, usage=usage)
        with self.db.transaction() as con:
            self._scope(con, actor, scope_kind, scope_id, parent_id, generate=True)
            self._save(con, actor, 'complete', scope_kind, scope_id, connection_id, instruction,
                       dict(target_sections=targets), result, batch_id=batch_id, project_id=project_id)
        return result

    @staticmethod
    def _check_override_assets(con, scope_kind, parent_id, original, override):
        for asset_id in set(extract_asset_ids(override)) - set(extract_asset_ids(original)):
            asset = con.execute('SELECT scope_kind,scope_id FROM prd_assets WHERE id=?', (asset_id,)).fetchone()
            scope = {'candidate': 'import', 'standard_draft': 'standard', 'project_item': 'project'}[scope_kind]
            if not asset or not (asset['scope_kind'] == 'standard'
                                 or (asset['scope_kind'] == scope and asset['scope_id'] == parent_id)):
                raise FactoryError('NOT_FOUND', '图片不属于当前需求范围')

    @staticmethod
    def _feedback(con, actor, generation_id, status, stamp):
        applied = status == 'applied'
        con.execute('''UPDATE prd_ai_generations SET status=?, applied_by=?, applied_at=?, updated_at=?
                       WHERE id=?''', (status, actor.id if applied else None, stamp if applied else None,
                                      stamp, generation_id))

    def record_feedback(self, actor, generation_id, status):
        if status not in ('applied', 'discarded'):
            raise FactoryError('INPUT_INVALID', '无效的反馈状态')
        with self.db.transaction() as con:
            row = con.execute('SELECT * FROM prd_ai_generations WHERE id=?', (generation_id,)).fetchone()
            if not row:
                raise FactoryError('NOT_FOUND', 'AI 生成记录不存在')
            self._scope(con, actor, row['scope_kind'], row['scope_id'])
            if actor.role != 'admin' and actor.id != row['actor_id']:
                raise FactoryError('FORBIDDEN', '仅生成发起人或管理员可提交反馈')
            if row['status'] != status:
                if row['status'] != 'previewed' or (row['kind'] == 'split' and status == 'applied'):
                    raise FactoryError('FORBIDDEN', '该生成记录不可更改为指定状态')
                self._feedback(con, actor, generation_id, status, now())
                audit(con, actor.id, row['project_id'], 'prd.ai.feedback', generation_id)
                row = con.execute('SELECT * FROM prd_ai_generations WHERE id=?', (generation_id,)).fetchone()
            return {field: row[field] for field in SUMMARY_FIELDS}

    def list_generations(self, actor, scope_kind, scope_id, limit=10):
        with self.db.read(snapshot=True) as con:
            self._scope(con, actor, scope_kind, scope_id)
            rows = con.execute('''SELECT * FROM prd_ai_generations WHERE scope_kind=? AND scope_id=?
                                  ORDER BY created_at DESC, id DESC LIMIT ?''', (scope_kind, scope_id, limit))
            return [{field: row[field] for field in SUMMARY_FIELDS} for row in rows]
