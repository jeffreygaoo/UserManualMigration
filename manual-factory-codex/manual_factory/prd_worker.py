"""Background worker for PRD DOCX import parsing and frozen PRD Word generation."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import zipfile
from pathlib import Path

from .database import audit, identifier, now
from .errors import FactoryError
from .prd_richtext import remap_asset_ids
from .prd_word import render_prd_word
from .processes import run_bounded


def _encode(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


class PrdWorker:
    def __init__(self, service, lease_seconds: int = 120):
        self.service = service
        self.db = service.db
        self.settings = service.settings
        self.lease_seconds = lease_seconds

    def run_once(self) -> str | None:
        if os.environ.get('MF_COMPAT_READONLY') == '1':
            return None
        batch = self._claim_import()
        if batch is not None:
            self._process_import(batch)
            return batch['id']
        delivery = self._claim_delivery()
        if delivery is not None:
            self._process_delivery(delivery)
            return delivery['id']
        return None

    # ---------- DOCX Import ----------
    def _claim_import(self):
        with self.db.transaction() as con:
            con.execute(
                "UPDATE prd_import_batches SET state='queued', claim=NULL, lease_until=NULL WHERE state='running' AND lease_until<?",
                (time.time(),),
            )
            row = con.execute("SELECT * FROM prd_import_batches WHERE state='queued' ORDER BY created_at, id LIMIT 1").fetchone()
            if not row:
                return None
            claim = identifier('claim')
            con.execute(
                "UPDATE prd_import_batches SET state='running', claim=?, lease_until=?, attempts=attempts+1, updated_at=? WHERE id=?",
                (claim, time.time() + self.lease_seconds, now(), row['id']),
            )
            return {**dict(row), 'claim': claim}

    def _process_import(self, batch: dict) -> None:
        src_path = self.settings.storage / batch['storage_key']
        work_root = self.settings.storage / 'work'
        work_root.mkdir(parents=True, exist_ok=True)
        timeout = float(os.environ.get('MF_PRD_PARSE_TIMEOUT_SECONDS', '90'))
        try:
            with tempfile.TemporaryDirectory(dir=work_root, prefix='prd-parse-') as tmp:
                tmp_path = Path(tmp)
                snapshot = batch['rule_template_snapshot_json']
                if snapshot != '{}':
                    (tmp_path / 'rules.json').write_text(snapshot, encoding='utf-8')
                cmd = [
                    sys.executable, '-m', 'manual_factory.prd_parser',
                    str(src_path), str(tmp_path), batch['filename'], batch['product_line_id'],
                ]
                env = {k: v for k, v in os.environ.items() if not k.upper().startswith('MF_')}
                run_bounded(cmd, timeout, env=env)
                res_file = tmp_path / 'result.json'
                if not res_file.exists():
                    raise FactoryError('PRD_PARSE_FAILED', 'DOCX 解析子进程未返回结果')
                payload = json.loads(res_file.read_text(encoding='utf-8'))
                if not payload.get('ok'):
                    raise FactoryError(payload.get('error_code') or 'PRD_PARSE_FAILED', payload.get('error_message') or 'DOCX 解析失败')

                from .prd_library import PrdLibrary
                lib = PrdLibrary(self.service)
                with self.db.transaction() as con:
                    # Verify claim still owned
                    cur = con.execute('SELECT state, claim FROM prd_import_batches WHERE id=?', (batch['id'],)).fetchone()
                    if not cur or cur['state'] != 'running' or cur['claim'] != batch['claim']:
                        return
                    # Persist extracted images as import-scoped prd_assets and build remap table
                    mapping: dict[str, str] = {}
                    for im in payload.get('images') or []:
                        img_file = tmp_path / im['file']
                        if not img_file.exists():
                            continue
                        asset_row = lib._store_asset_bytes(
                            con, batch['created_by'], 'import', batch['id'],
                            img_file.read_bytes(), im.get('caption') or '',
                        )
                        mapping[f"img-{im['index']}"] = asset_row['id']

                    con.execute('DELETE FROM prd_import_candidates WHERE batch_id=?', (batch['id'],))
                    ts = now()
                    for pos, cand in enumerate(payload.get('candidates') or []):
                        pre = remap_asset_ids(cand['preconditions'], mapping) if mapping else cand['preconditions']
                        desc = remap_asset_ids(cand['description'], mapping) if mapping else cand['description']
                        cons = remap_asset_ids(cand['constraints'], mapping) if mapping else cand['constraints']
                        con.execute(
                            """INSERT INTO prd_import_candidates (id, batch_id, position, title, module_name,
                    submodule_name, source_path, source_locator, mapping_mode, implementation_status,
                    target_req_id, preconditions_json, description_json, constraints_json, pending_items_json,
                    diagnostics_json, status, published_req_id, published_version_id, updated_at, submodule_path_json)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                            (
                                identifier('pcnd'), batch['id'], pos,
                                cand['title'][:200], cand['module_name'][:120], cand['submodule_name'],
                                cand['source_path'], _encode(cand.get('source_locator') or {}),
                                cand.get('mapping_mode') or 'three_section',
                                cand.get('implementation_status') or 'implemented',
                                None, _encode(pre), _encode(desc), _encode(cons),
                                _encode(cand.get('pending_items') or []),
                                _encode(cand.get('diagnostics') or []),
                                'pending', None, None, ts,
                                _encode(cand['submodule_path']),
                            ),
                        )
                    diags = payload.get('diagnostics') or []
                    state = 'partial' if diags else 'succeeded'
                    con.execute(
                        """UPDATE prd_import_batches
                           SET state=?, parser_version=?, outline_json=?, diagnostics_json=?,
                               claim=NULL, lease_until=NULL, error_code=NULL, error_message=NULL, updated_at=?
                           WHERE id=? AND claim=?""",
                        (state, payload.get('parser_version') or '', _encode(payload.get('outline') or []), _encode(diags), ts, batch['id'], batch['claim']),
                    )
                    audit(con, 'worker', None, 'prd.import.finish', batch['id'])
        except Exception as exc:
            code = exc.code if isinstance(exc, FactoryError) else 'PRD_PARSE_FAILED'
            msg = str(exc) if isinstance(exc, FactoryError) else 'DOCX 解析失败'
            with self.db.transaction() as con:
                con.execute(
                    """UPDATE prd_import_batches
                       SET state='failed', error_code=?, error_message=?, claim=NULL, lease_until=NULL, updated_at=?
                       WHERE id=? AND claim=?""",
                    (code, msg[:500], now(), batch['id'], batch['claim']),
                )

    # ---------- Frozen PRD Word Delivery ----------
    def _claim_delivery(self):
        with self.db.transaction() as con:
            con.execute(
                "UPDATE prd_deliveries SET state='queued', claim=NULL, lease_until=NULL WHERE state='running' AND lease_until<?",
                (time.time(),),
            )
            row = con.execute("SELECT * FROM prd_deliveries WHERE state='queued' ORDER BY created_at, id LIMIT 1").fetchone()
            if not row:
                return None
            claim = identifier('claim')
            con.execute(
                "UPDATE prd_deliveries SET state='running', claim=?, lease_until=?, attempts=attempts+1, started_at=? WHERE id=?",
                (claim, time.time() + self.lease_seconds, now(), row['id']),
            )
            return {**dict(row), 'claim': claim}

    def _process_delivery(self, delivery: dict) -> None:
        snap_dir = self.settings.storage / delivery['snapshot_dir']
        try:
            snap_file = snap_dir / 'snapshot.json'
            if not snap_file.exists():
                raise FactoryError('PRD_SNAPSHOT_MISSING', '冻结交付快照不存在')
            snapshot = json.loads(snap_file.read_text(encoding='utf-8'))
            assets: dict[str, bytes] = {}
            assets_zip = snap_dir / 'assets.zip'
            if assets_zip.exists():
                with zipfile.ZipFile(assets_zip) as z:
                    for name in z.namelist():
                        assets[name] = z.read(name)
            tpl_file = snap_dir / 'word-template.docx'
            tpl_bytes = tpl_file.read_bytes() if tpl_file.exists() else None

            out_rel = (Path('prd') / 'deliveries' / delivery['id'] / 'prd.docx').as_posix()
            out_path = self.settings.storage / out_rel
            out_path.parent.mkdir(parents=True, exist_ok=True)
            report = render_prd_word(snapshot, assets, out_path, template_bytes=tpl_bytes)
            size_bytes = out_path.stat().st_size

            with self.db.transaction() as con:
                con.execute(
                    """UPDATE prd_deliveries
                       SET state='succeeded', artifact_path=?, artifact_sha256=?, artifact_bytes=?,
                           render_report_json=?, error_code=NULL, error_message=NULL,
                           claim=NULL, lease_until=NULL, finished_at=?
                       WHERE id=? AND claim=?""",
                    (out_rel, report['sha256'], size_bytes, _encode(report), now(), delivery['id'], delivery['claim']),
                )
                audit(con, 'worker', delivery['project_id'], 'prd.delivery.finish', delivery['id'])
        except Exception as exc:
            code = exc.code if isinstance(exc, FactoryError) else 'PRD_RENDER_FAILED'
            msg = str(exc) if isinstance(exc, FactoryError) else '需求规格 Word 生成失败'
            with self.db.transaction() as con:
                con.execute(
                    """UPDATE prd_deliveries
                       SET state='failed', error_code=?, error_message=?, claim=NULL, lease_until=NULL, finished_at=?
                       WHERE id=? AND claim=?""",
                    (code, msg[:500], now(), delivery['id'], delivery['claim']),
                )
