"""Rehearse V1.0.0 -> V1.2.0 -> V1.0.0 with real tagged code and disposable data."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def digest(content):
    return hashlib.sha256(content).hexdigest()


def schema(storage):
    with sqlite3.connect(storage / "factory.sqlite3") as con:
        assert con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert not con.execute("PRAGMA foreign_key_check").fetchall()
        return con.execute("SELECT max(version) FROM schema_version").fetchone()[0]


def phase(name, work):
    # Child cwd selects the actual old or new implementation.
    sys.path.insert(0, str(Path.cwd()))
    from fastapi.testclient import TestClient
    from manual_factory.api import create_app
    from manual_factory.deployment import initialize, status
    from manual_factory.encrypted_secrets import create_key, EncryptedSecrets
    from manual_factory.runtime_config import read
    from manual_factory.settings import Settings
    from manual_factory.worker import Worker
    from tests.support import fixture

    config_path = work / "runtime.json"
    config = read(config_path)
    storage = Path(config["storage"])
    password = os.environ["RELEASE_DRILL_PASSWORD"]
    evidence_path = work / "evidence.json"
    if name == "seed":
        create_key(Path(config["key_file"]))
        initialize(config, password)
    data = json.loads(evidence_path.read_text(encoding="utf-8")) if evidence_path.exists() else {}
    if name == "legacy-reject":
        from manual_factory.errors import FactoryError
        try:
            create_app()
        except FactoryError as error:
            assert error.code in ("UPGRADE_REQUIRED", "SCHEMA_TOO_NEW")
            print(json.dumps({"old_code_rejected_schema_8": error.code}))
            return
        raise AssertionError("Old release incorrectly opened migrated storage")
    app = create_app()
    with TestClient(app, headers={"X-Requested-With": "ManualFactory"}) as client:
        def request(method, route, payload=None, expected=200):
            response = client.request(method, "/api/v1" + route, json=payload)
            assert response.status_code == expected, (method, route, response.status_code, response.text)
            return response.json()

        request("POST", "/auth/login", {"username": "systemuser", "password": password})
        if name == "seed":
            source = fixture(work / "source")
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
                for path in source.rglob("*"):
                    if path.is_file():
                        archive.write(path, "manual/" + path.relative_to(source).as_posix())
            response = client.post("/api/v1/sources/import/zip?display_name=ReleaseDrill",
                                   content=stream.getvalue(), headers={"Content-Type": "application/zip"})
            assert response.status_code == 201, response.text
            baseline = response.json()["baseline_id"]
            project = request("POST", "/projects", {"name": "Synthetic legacy project", "baseline_id": baseline}, 201)
            pid = project["id"]
            manifest = app.state.service.baselines(app.state.service.users.authenticate(client.cookies.get("manual_factory_session")), baseline)
            doc_id = next(doc["id"] for doc in manifest["documents"] if doc["slug"] == "/start")
            saved = request("PUT", f"/projects/{pid}/docs/{doc_id}", {
                "expected_revision": 1, "content": "# Legacy heading\n\nSynthetic edited text retained after upgrade."})
            job = request("POST", f"/projects/{pid}/exports", {
                "expected_revision": saved["edit_version"], "outputs": ["zip", "docx"]}, 202)
            Worker(Settings.from_env()).run_once()
            assert request("GET", f"/exports/{job['id']}")["state"] == "succeeded"
            hashes = {}
            for kind in ("zip", "docx"):
                response = client.get(f"/api/v1/exports/{job['id']}/artifacts/{kind}")
                assert response.status_code == 200
                hashes[kind] = digest(response.content)
            EncryptedSecrets(storage, "ai", config["key_file"]).write("release-drill", {"api_key": "synthetic-drill-secret"})
            data = {"project": pid, "doc_id": doc_id, "revision": saved["edit_version"],
                    "job": job["id"], "hashes": hashes, "legacy_schema": schema(storage)}
            assert data["legacy_schema"] == 2
            evidence_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        else:
            projects = request("GET", "/projects")
            assert any(p["id"] == data["project"] for p in projects)
            document = request("GET", f"/projects/{data['project']}/docs/{data['doc_id']}")
            assert "Synthetic edited text retained after upgrade." in document["final_content"]
            for kind, expected in data["hashes"].items():
                response = client.get(f"/api/v1/exports/{data['job']}/artifacts/{kind}")
                assert response.status_code == 200 and digest(response.content) == expected
            assert EncryptedSecrets(storage, "ai", config["key_file"]).read("release-drill") == {"api_key": "synthetic-drill-secret"}
            assert status(config)["initialized"]
            actual = schema(storage)
            if name == "verify-new":
                assert actual == 8
                request("GET", "/prd/product-lines")
                request("POST", f"/projects/{data['project']}/workspaces/prd", {}, 201)
                node = request("POST", f"/prd/projects/{data['project']}/toc", {"title": "New release data retained"}, 201)
                data["new_node"] = node["node"]["id"]
                data["upgraded_schema"] = actual
                evidence_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
            else:
                assert actual == 2
                data["restored_schema"] = actual
                evidence_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    print(json.dumps({"phase": name, "schema": schema(storage), "historical_artifacts": "verified"}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--node-packages", type=Path)
    parser.add_argument("--node", type=Path)
    parser.add_argument("--phase", choices=("seed", "verify-new", "verify-old", "legacy-reject"))
    args = parser.parse_args()
    work = args.work.resolve()
    if args.phase:
        phase(args.phase, work)
        return
    assert args.node and args.node_packages
    work.mkdir(parents=True, exist_ok=False)
    archive_path = work / "legacy.zip"
    subprocess.run(["git", "archive", "--format=zip", "--output", str(archive_path),
                    "v1.0.0", "manual-factory-codex/manual_factory",
                    "manual-factory-codex/tests/support.py", "manual-factory-codex/tests/__init__.py"],
                   cwd=ROOT.parent, check=True)
    with zipfile.ZipFile(archive_path) as archive:
        archive.extractall(work / "legacy")
    legacy = work / "legacy" / "manual-factory-codex"
    config = {"format": 1, "mode": "server", "storage": str(work / "data"),
              "backups": str(work / "backups"), "allowed_roots": [],
              "node": str(args.node.resolve()), "node_packages": str(args.node_packages.resolve()),
              "secret_backend": "encrypted", "key_file": str(work / "keys" / "master.key")}
    config_path = work / "runtime.json"
    config_path.write_text(json.dumps(config), encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith("MF_") and k != "PYTHONPATH"}
    env.update(MF_CONFIG_FILE=str(config_path), PYTHONUTF8="1", RELEASE_DRILL_PASSWORD=secrets.token_urlsafe(24))
    def run(cwd, *command):
        subprocess.run([sys.executable, "-B", *map(str, command)], cwd=cwd, env=env, check=True)
    def child(cwd, name):
        run(cwd, Path(__file__).resolve(), "--work", work, "--phase", name)
    def deploy(cwd, *command):
        run(cwd, "-m", "manual_factory.deployment", *command, "--config", config_path)
    child(legacy, "seed")
    deploy(legacy, "prepare-upgrade", "--offline")
    pointer = json.loads((work / "backups" / "latest-upgrade.json").read_text())["backup"]
    backup = work / "backups" / pointer
    assert schema(backup / "storage") == 2
    deploy(ROOT, "migrate", "--backup", "latest", "--offline")
    child(ROOT, "verify-new")
    child(legacy, "legacy-reject")
    deploy(ROOT, "rollback", "--backup", backup, "--destination", work / "restored", "--offline")
    child(legacy, "verify-old")
    evidence = json.loads((work / "evidence.json").read_text(encoding="utf-8"))
    with sqlite3.connect(work / "data" / "factory.sqlite3") as con:
        assert con.execute("SELECT 1 FROM prd_project_toc WHERE id=?", (evidence["new_node"],)).fetchone()
    assert schema(work / "data") == 8
    evidence["upgrade_data_preserved_after_rollback"] = True
    evidence["backup_schema"] = 2
    evidence["legacy_tag"] = "v1.0.0"
    evidence["release_version"] = "1.2.0"
    (work / "evidence.json").write_text(json.dumps(evidence, indent=2), encoding="utf-8")
    print(json.dumps({"release": "1.2.0", "upgrade": "2 -> 8", "rollback": "8 -> 2",
                      "data_preserved": True, "evidence": str(work / "evidence.json")}))


if __name__ == "__main__":
    main()
