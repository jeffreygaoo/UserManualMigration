"""Build both releases and verify a real isolated Compose upgrade and rollback."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.deployment_smoke import exercise
from tests.support import fixture
from tests.test_prd_p0_conversion import _build_synthetic_prd_docx


def command(args, *, cwd=ROOT, env=None, input=None):
    result = subprocess.run(args, cwd=cwd, env=env, input=input, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
    if result.returncode:
        raise RuntimeError(f"Command failed: {args[0]} {args[1]}\n{result.stderr}\n{result.stdout}")
    return result.stdout.strip()


def wait_for(client, path):
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        response = client.get("/api/v1" + path)
        response.raise_for_status()
        value = response.json()
        if value["state"] not in ("queued", "running"):
            return value
        time.sleep(1)
    raise TimeoutError(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    args = parser.parse_args()
    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=False)
    version = (ROOT / "VERSION").read_text().strip()
    nonce = secrets.token_hex(4)
    old_image = f"manual-manager:1.0.0-drill-{nonce}"
    image = f"manual-manager:{version}"
    env = {k: v for k, v in os.environ.items() if not k.startswith("MF_") and k not in ("DOCKER_HOST", "DOCKER_CONTEXT")}
    env.update(DOCKER_CONTEXT="default", COMPOSE_PROJECT_NAME=f"mf_release_{nonce}")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    env.update(MF_HTTP_PORT=str(port), MF_BIND_ADDRESS="127.0.0.1")
    deploy = work / "deploy"
    shutil.copytree(ROOT / "deploy", deploy)
    (deploy / ".env").write_text(f"MF_IMAGE={old_image}\n", encoding="utf-8")
    for name in ("data", "backups", "imports", "secrets", "restores"):
        (work / name).mkdir(exist_ok=True)
    source = fixture(work / "imports" / "fixture")
    archive_path = work / "legacy.zip"
    command(["git", "archive", "--format=zip", "--output", str(archive_path),
             "v1.0.0", "manual-factory-codex"], cwd=ROOT.parent)
    with zipfile.ZipFile(archive_path) as archive:
        archive.extractall(work / "legacy")
    legacy = work / "legacy" / "manual-factory-codex"

    def docker(*args):
        return command(["docker", *args], env=env)

    def compose(*args, input=None):
        return command(["docker", "compose", "-f", "compose.yaml", *args], cwd=deploy, env=env, input=input)

    def manage(*args):
        return command(["sh", "manage.sh", *args], cwd=deploy, env=env)

    subprocess.run(["docker", "build", "--tag", old_image, str(legacy)], env=env, check=True)
    subprocess.run(["docker", "build", "--tag", image, str(ROOT)], env=env, check=True)
    image_data = json.loads(docker("image", "inspect", image))[0]
    labels = image_data["Config"]["Labels"]
    assert labels["manual-manager.version"] == version
    assert labels["manual-manager.schema"] == "8"
    assert labels["manual-manager.config"] == "1"
    password = secrets.token_urlsafe(24)
    client = None
    try:
        compose("run", "-T", "--rm", "--no-deps", "initialize", "--password-stdin", input=password + "\n")
        compose("up", "-d", "--wait", "api", "worker")
        url = f"http://127.0.0.1:{port}"
        client, pid, _fake = exercise(url, password, str(source))
        def request(method, path, payload=None):
            response = client.request(method, "/api/v1" + path, json=payload)
            response.raise_for_status()
            return response.json()
        # Create and freeze a known old artifact to compare byte-for-byte across releases.
        job = request("POST", f"/projects/{pid}/exports", {"expected_revision": 1, "outputs": ["zip", "docx"]})
        assert wait_for(client, f"/exports/{job['id']}")["state"] == "succeeded"
        def hashes():
            result = {}
            for kind in ("zip", "docx"):
                response = client.get(f"/api/v1/exports/{job['id']}/artifacts/{kind}")
                response.raise_for_status()
                result[kind] = hashlib.sha256(response.content).hexdigest()
            return result
        frozen = hashes()
        manage("upgrade", image)
        backup = json.loads((work / "backups" / "latest-upgrade.json").read_text())["backup"]
        assert json.loads((work / "backups" / backup / "release.json").read_text())["schema"] == 2
        assert hashes() == frozen
        assert request("GET", "/ai/config")["configured"]
        assert any(p["id"] == pid for p in request("GET", "/projects"))
        assert request("GET", "/runtime/capabilities")["prd_enabled"]
        request("POST", f"/projects/{pid}/workspaces/prd", {})
        # Real Word import, standard publishing, selection and Linux LibreOffice TOC export.
        sample = work / "sample.docx"
        _build_synthetic_prd_docx(sample)
        response = client.post("/api/v1/prd/imports/upload", params={"product_line_id": "ai_compute", "filename": "sample.docx"},
                               content=sample.read_bytes(), headers={"Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"})
        response.raise_for_status()
        batch_id = response.json()["id"]
        batch = wait_for(client, f"/prd/imports/{batch_id}")
        candidates = batch["candidates"]
        assert candidates
        published = request("POST", f"/prd/imports/{batch_id}/publish", {"candidate_ids": [c["id"] for c in candidates]})
        ids = [x["requirement_id"] for x in published["published"]]
        assert ids
        route = f"/prd/projects/{pid}"
        plan = request("POST", route + "/adopt/preview", {"requirement_ids": ids})
        request("POST", route + "/adopt/commit", {"requirement_ids": ids, "expected_revision": plan["project_revision"],
                                                  "plan_digest": plan["plan_digest"], "request_id": "release-smoke"})
        revision = request("GET", route)["workspace"]["draft_revision"]
        delivery = request("POST", route + "/deliveries", {"delivery_kind": "draft", "expected_revision": revision})
        delivered = wait_for(client, route + f"/deliveries/{delivery['id']}")
        assert delivered["state"] == "succeeded", delivered
        assert delivered["render_report"]["toc"] == "native_multilevel_updated", delivered["render_report"]
        response = client.get("/api/v1" + route + f"/deliveries/{delivery['id']}/download")
        response.raise_for_status()
        (work / "prd-smoke.docx").write_bytes(response.content)
        from lxml import etree
        w = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        with zipfile.ZipFile(io.BytesIO(response.content)) as docx:
            xml = etree.fromstring(docx.read("word/document.xml"))
            anchors = xml.xpath("//w:hyperlink/@w:anchor", namespaces=w)
            bookmarks = set(xml.xpath("//w:bookmarkStart/@w:name", namespaces=w))
            assert anchors and set(anchors) <= bookmarks
            assert any("TOC" in text for text in xml.xpath("//w:instrText/text()", namespaces=w))
            assert xml.xpath("//w:hyperlink//w:t/text()", namespaces=w)
        manage("rollback", backup, old_image)
        assert hashes() == frozen
        assert request("GET", "/ai/config")["configured"]
        assert any(p["id"] == pid for p in request("GET", "/projects"))
        evidence = {"version": version, "image_id": image_data["Id"],
                    "commit": command(["git", "rev-parse", "HEAD"]), "schema": 8, "config": 1,
                    "upgrade": "2 -> 8", "rollback": "8 -> 2", "historical_artifacts": frozen,
                    "prd_word_sha256": hashlib.sha256(response.content).hexdigest(), "toc_anchors": len(anchors)}
        (work / "container-evidence.json").write_text(json.dumps(evidence, indent=2), encoding="utf-8")
        print(json.dumps(evidence))
    except Exception:
        try:
            print(compose("logs", "--no-color", "--tail", "120"), file=sys.stderr)
        except Exception:
            pass
        raise
    finally:
        if client:
            client.close()
        compose("down")


if __name__ == "__main__":
    main()
