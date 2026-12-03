import subprocess
import tempfile
import unittest
from pathlib import Path

from manual_factory.git_push import DEFAULT_PUSH_REPOSITORY_URL
from manual_factory.worker import Worker
from tests import test_api as existing


def _git(args, cwd=None):
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd) if cwd else None,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


def _init_bare_remote(tmp_dir, initial_files=None, default_branch="main"):
    bare = Path(tmp_dir) / "remote.git"
    _git(["init", "--bare", str(bare)])
    _git(["symbolic-ref", "HEAD", f"refs/heads/{default_branch}"], cwd=bare)
    if initial_files:
        seed = Path(tmp_dir) / "seed"
        seed.mkdir()
        _git(["init"], cwd=seed)
        _git(["checkout", "-b", default_branch], cwd=seed)
        for rel, content in initial_files.items():
            p = seed / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")
        _git(["add", "-A"], cwd=seed)
        _git(["-c", "user.name=Init", "-c", "user.email=init@local", "commit", "-m", "initial"], cwd=seed)
        _git(["remote", "add", "origin", str(bare)], cwd=seed)
        _git(["push", "origin", default_branch], cwd=seed)
    return bare


class PublishSourceAndGitPushTests(unittest.TestCase):
    setUp = existing.ApiTests.setUp
    tearDown = existing.ApiTests.tearDown
    request = existing.ApiTests.request

    def test_stage1_publish_project_as_source_permissions_and_explicit_sidebar_roundtrip(self):
        project_id = self.pid
        # 'b' (alice, editor) owns self.project; grant 'd' (reader, viewer) read access
        self.request("POST", f"/projects/{project_id}/members", {"actor_id": "reader", "access": "read"}, account="a")

        # Edit a document and reorder navigation so sidebars.ts becomes explicit static JSON
        nav = self.request("GET", f"/projects/{project_id}/navigation", account="b")
        articles = [n for n in nav["nodes"] if n["kind"] == "article"]
        self.assertGreaterEqual(len(articles), 2)
        first_doc_id = articles[0]["doc_id"]
        doc = self.request("GET", f"/projects/{project_id}/docs/{first_doc_id}", account="b")
        updated = self.request(
            "PUT",
            f"/projects/{project_id}/docs/{first_doc_id}",
            {"expected_revision": self.project["edit_version"], "content": doc["draft_content"] + "\n\nPublished custom paragraph.\n"},
            account="b",
        )
        moved = self.request(
            "POST",
            f"/projects/{project_id}/navigation/move",
            {
                "expected_revision": updated["edit_version"],
                "node_id": articles[-1]["id"],
                "target_parent_id": None,
                "placement": "first",
            },
            account="b",
        )
        rev = moved["edit_version"]

        # Viewer ('d') forbidden (403)
        self.request(
            "POST",
            f"/projects/{project_id}/publish-source",
            {"display_name": "Viewer Fail", "expected_revision": rev},
            account="d",
            status=403,
        )

        # Non-member editor ('c' = bob) -> 404 (not visible)
        self.request(
            "POST",
            f"/projects/{project_id}/publish-source",
            {"display_name": "Non-member Fail", "expected_revision": rev},
            account="c",
            status=404,
        )

        # Read-only editor ('c' = bob with read access) -> 403
        self.request("POST", f"/projects/{project_id}/members", {"actor_id": "bob", "access": "read"}, account="a")
        self.request(
            "POST",
            f"/projects/{project_id}/publish-source",
            {"display_name": "Readonly Editor Fail", "expected_revision": rev},
            account="c",
            status=403,
        )

        # Stale revision -> 409
        self.request(
            "POST",
            f"/projects/{project_id}/publish-source",
            {"display_name": "Stale Fail", "expected_revision": rev - 1},
            account="b",
            status=409,
        )

        # Writable editor ('b' = alice) succeeds
        published = self.request(
            "POST",
            f"/projects/{project_id}/publish-source",
            {"display_name": "客户A定制基线 v1", "expected_revision": rev},
            account="b",
            status=201,
        )
        self.assertEqual(published["source_type"], "project_snapshot")
        self.assertEqual(published["origin"]["project_id"], project_id)
        new_baseline_id = published["baseline_id"]

        # Verify baselines listing includes provenance
        baselines = self.request("GET", "/baselines", account="b")
        entry = next(b for b in baselines if b["id"] == new_baseline_id)
        self.assertEqual(entry["source_kind"], "project_snapshot")
        self.assertEqual(entry["origin"]["project_name"], "Project A")

        # Round-trip: create a brand-new project from the published explicit-sidebar baseline
        derived = self.request(
            "POST",
            "/projects",
            {"name": "客户B二次定制", "baseline_id": new_baseline_id},
            account="b",
            status=201,
        )
        derived_nav = self.request("GET", f"/projects/{derived['id']}/navigation", account="b")
        self.assertGreaterEqual(len(derived_nav["nodes"]), len(articles))
        derived_doc = self.request("GET", f"/projects/{derived['id']}/docs/{first_doc_id}", account="b")
        self.assertIn("Published custom paragraph.", derived_doc["baseline_content"])

    def test_stage2_shared_targets_crud_and_default_url(self):
        # Register gitlab.bitahub.com host first
        self.request(
            "PUT",
            "/system/git-servers",
            {"host": "gitlab.bitahub.com", "port": 443, "name": "Bitahub GitLab", "enabled": True},
            account="a",
        )
        # Non-admin cannot manage admin endpoints; viewer cannot access git-push
        self.request("GET", "/system/git-push-targets", account="b", status=403)
        self.request("GET", "/git-push/targets", account="d", status=403)

        # Admin sees default URL
        admin_list = self.request("GET", "/system/git-push-targets", account="a")
        self.assertEqual(admin_list["default_repository_url"], DEFAULT_PUSH_REPOSITORY_URL)
        self.assertEqual(admin_list["targets"], [])

        # Admin creates shared push target (dummy test token only)
        created = self.request(
            "POST",
            "/system/git-push-targets",
            {
                "name": "默认手册仓库",
                "repository_url": DEFAULT_PUSH_REPOSITORY_URL,
                "username": "oauth2",
                "token": "test-dummy-token-12345678",
                "default_branch_prefix": "manual/",
                "preserve_paths": [".gitlab-ci.yml", "helm"],
                "is_default": True,
                "enabled": True,
            },
            account="a",
            status=201,
        )
        self.assertTrue(created["token_configured"])
        self.assertNotIn("token", created)
        self.assertTrue(created["is_default"])

        # Editor can read enabled shared targets (without token)
        editor_list = self.request("GET", "/git-push/targets", account="b")
        self.assertEqual(len(editor_list["targets"]), 1)
        self.assertEqual(editor_list["targets"][0]["id"], created["id"])
        self.assertNotIn("token", editor_list["targets"][0])

        # Admin updates and deletes
        updated = self.request(
            "PUT",
            f"/system/git-push-targets/{created['id']}",
            {
                "name": "默认手册仓库-更新",
                "repository_url": DEFAULT_PUSH_REPOSITORY_URL,
                "username": "oauth2",
                "default_branch_prefix": "docs/",
                "preserve_paths": [".gitlab-ci.yml", "helm", "k8s"],
                "is_default": True,
                "enabled": True,
                "expected_version": created["version"],
            },
            account="a",
        )
        self.assertEqual(updated["version"], 2)
        self.assertTrue(updated["token_configured"])

        # Wrong confirmation -> 400; stale version -> 409; valid delete -> 200
        self.request(
            "DELETE",
            f"/system/git-push-targets/{created['id']}",
            {"expected_version": updated["version"], "confirmation": "错误名称"},
            account="a",
            status=400,
        )
        self.request(
            "DELETE",
            f"/system/git-push-targets/{created['id']}",
            {"expected_version": updated["version"] - 1, "confirmation": updated["name"]},
            account="a",
            status=409,
        )
        self.request(
            "DELETE",
            f"/system/git-push-targets/{created['id']}",
            {"expected_version": updated["version"], "confirmation": updated["name"]},
            account="a",
        )
        self.assertEqual(self.request("GET", "/git-push/targets", account="b")["targets"], [])

    def test_stage2_git_push_preflight_worker_preserve_paths_and_existing_branch(self):
        baseline_id = self.baseline
        with tempfile.TemporaryDirectory() as tmp:
            bare = _init_bare_remote(
                tmp,
                initial_files={
                    ".gitlab-ci.yml": "stages:\n  - build\n",
                    "helm/values.yaml": "replicaCount: 2\n",
                    "docs/obsolete.md": "# Old doc that should be deleted\n",
                },
                default_branch="main",
            )
            remote_url = bare.as_uri()
            self.service.git_push.local_git_roots = (Path(tmp),)

            target = self.request(
                "POST",
                "/system/git-push-targets",
                {
                    "name": "本地测试裸仓库",
                    "repository_url": remote_url,
                    "username": "oauth2",
                    "default_branch_prefix": "manual/",
                    "preserve_paths": [".gitlab-ci.yml", "helm"],
                    "is_default": True,
                    "enabled": True,
                },
                account="a",
                status=201,
            )

            # Invalid branch name rejected
            self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push/preflight",
                {"target_id": target["id"], "branch": "bad..branch"},
                account="b",
                status=400,
            )

            # Preflight new branch: branch_exists=False
            pre_new = self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push/preflight",
                {"target_id": target["id"], "branch": "manual/v1-test"},
                account="b",
            )
            self.assertFalse(pre_new["branch_exists"])
            self.assertEqual(pre_new["default_branch"], "main")
            self.assertFalse(pre_new["is_protected_name"])

            # Preflight existing protected branch 'main': branch_exists=True, is_protected_name=True
            pre_main = self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push/preflight",
                {"target_id": target["id"], "branch": "main"},
                account="b",
            )
            self.assertTrue(pre_main["branch_exists"])
            self.assertTrue(pre_main["is_protected_name"])
            self.assertTrue(pre_main["requires_branch_confirmation"])

            # Submitting push to 'main' without confirmation fails with 409
            self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push",
                {"target_id": target["id"], "branch": "main"},
                account="b",
                status=409,
            )

            # Editor ('b' = alice) enqueues push to new branch 'manual/v1-test'
            job = self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push",
                {"target_id": target["id"], "branch": "manual/v1-test", "commit_message": "docs: push v1"},
                account="b",
                status=202,
            )
            self.assertEqual(job["state"], "queued")

            # Run Worker once
            worker = Worker(self.settings)
            worker.service.git_push.local_git_roots = (Path(tmp),)
            processed = worker.run_once()
            self.assertEqual(processed, job["id"])

            done = self.request("GET", f"/git-push/jobs/{job['id']}", account="b")
            self.assertEqual(done["state"], "succeeded")
            self.assertIsNotNone(done["commit_sha"])
            self.assertGreater(done["changed_files"], 0)
            listed = self.request("GET", "/baselines", account="b")
            latest = next(b for b in listed if b['id'] == job['baseline_id'])['last_push']
            self.assertEqual(latest['commit_sha'], done['commit_sha'])
            self.assertEqual(latest['branch'], 'manual/v1-test')
            self.assertEqual(latest['repository_url'], target['repository_url'])

            # Inspect pushed branch in bare repo
            tree_files = set(_git(["ls-tree", "-r", "--name-only", "refs/heads/manual/v1-test"], cwd=bare).splitlines())
            self.assertIn(".gitlab-ci.yml", tree_files)
            self.assertIn("helm/values.yaml", tree_files)
            self.assertNotIn("docs/obsolete.md", tree_files)
            self.assertIn("package.json", tree_files)
            author = _git(["log", "-1", "--format=%an", "refs/heads/manual/v1-test"], cwd=bare)
            self.assertIn("alice", author)

            # Pushing again to same branch without allow_existing_branch -> 409
            self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push",
                {"target_id": target["id"], "branch": "manual/v1-test"},
                account="b",
                status=409,
            )

            # Pushing again with allow_existing_branch=True -> succeeds as no-op (changed_files=0)
            job2 = self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push",
                {"target_id": target["id"], "branch": "manual/v1-test", "allow_existing_branch": True},
                account="b",
                status=202,
            )
            worker.run_once()
            done2 = self.request("GET", f"/git-push/jobs/{job2['id']}", account="b")
            self.assertEqual(done2["state"], "succeeded")
            self.assertEqual(done2["changed_files"], 0)

            # Push history lists both jobs with target_name and repository_url, and baselines exposes last_push
            history = self.request("GET", f"/baselines/{baseline_id}/git-push/jobs", account="b")
            self.assertEqual(len(history), 2)
            self.assertEqual(history[0]["target_name"], "本地测试裸仓库")
            self.assertEqual(history[0]["repository_url"], remote_url)
            baselines = self.request("GET", "/baselines", account="b")
            b_entry = next(b for b in baselines if b["id"] == baseline_id)
            self.assertIsNotNone(b_entry["last_push"])
            self.assertEqual(b_entry["last_push"]["repository_url"], remote_url)
            self.assertEqual(b_entry["last_push"]["target_name"], "本地测试裸仓库")
            self.assertEqual(b_entry["last_push"]["branch"], "manual/v1-test")

    def test_stage2_hardening_branch_drift_target_change_backup_and_delete_protection(self):
        from manual_factory.deployment import status as deploy_status
        from manual_factory.local_tools import _backup
        from manual_factory.errors import FactoryError

        baseline_id = self.baseline
        with tempfile.TemporaryDirectory() as tmp:
            bare = _init_bare_remote(tmp, initial_files={".gitlab-ci.yml": "stages: [build]\n"}, default_branch="main")
            remote_url = bare.as_uri()
            self.service.git_push.local_git_roots = (Path(tmp),)
            worker = Worker(self.settings)
            worker.service.git_push.local_git_roots = (Path(tmp),)

            target = self.request(
                "POST",
                "/system/git-push-targets",
                {
                    "name": "安全加固测试仓",
                    "repository_url": remote_url,
                    "username": "oauth2",
                    "default_branch_prefix": "manual/",
                    "preserve_paths": [".gitlab-ci.yml"],
                    "is_default": True,
                    "enabled": True,
                },
                account="a",
                status=201,
            )

            # 1. Enqueue push to new branch 'manual/drift'
            job_drift = self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push",
                {"target_id": target["id"], "branch": "manual/drift"},
                account="b",
                status=202,
            )

            # 2. Active queued push blocks target deletion (409 JOB_BUSY)
            self.request(
                "DELETE",
                f"/system/git-push-targets/{target['id']}",
                {"expected_version": target["version"], "confirmation": target["name"]},
                account="a",
                status=409,
            )

            # 3. Backup and deployment status include queued git_push_jobs
            st = deploy_status({"storage": str(self.settings.storage)})
            self.assertGreaterEqual(st["pending_jobs"], 1)
            self.assertEqual(st["pending_git_push_jobs"], 1)
            with self.assertRaises(FactoryError) as ctx:
                _backup(self.settings.storage, Path(tmp) / "bk", offline=True)
            self.assertEqual(ctx.exception.code, "BACKUP_BUSY")

            # Maintenance marker prevents claiming new push jobs
            marker = self.settings.storage / ".maintenance"
            marker.touch()
            try:
                self.assertIsNone(worker.service.git_push.claim())
            finally:
                marker.unlink()

            # 4. Simulate remote branch appearing while job is queued -> must fail with GIT_PUSH_CONFLICT
            side = Path(tmp) / "side"
            _git(["clone", str(bare), str(side)])
            _git(["checkout", "-b", "manual/drift"], cwd=side)
            (side / "race.txt").write_text("raced", encoding="utf-8")
            _git(["add", "-A"], cwd=side)
            _git(["-c", "user.name=Race", "-c", "user.email=race@local", "commit", "-m", "race"], cwd=side)
            _git(["push", "origin", "manual/drift"], cwd=side)

            worker.run_once()
            drift_done = self.request("GET", f"/git-push/jobs/{job_drift['id']}", account="b")
            self.assertEqual(drift_done["state"], "failed")
            self.assertEqual(drift_done["error"]["code"], "GIT_PUSH_CONFLICT")

            # 5. Simulate shared target modified while job is queued -> must fail with GIT_TARGET_CHANGED
            job_cfg = self.request(
                "POST",
                f"/baselines/{baseline_id}/git-push",
                {"target_id": target["id"], "branch": "manual/cfg-change"},
                account="b",
                status=202,
            )
            updated_target = self.request(
                "PUT",
                f"/system/git-push-targets/{target['id']}",
                {
                    "name": "安全加固测试仓",
                    "repository_url": remote_url,
                    "username": "oauth2",
                    "default_branch_prefix": "docs/",
                    "preserve_paths": [".gitlab-ci.yml"],
                    "is_default": True,
                    "enabled": True,
                    "expected_version": target["version"],
                },
                account="a",
            )
            worker.run_once()
            cfg_done = self.request("GET", f"/git-push/jobs/{job_cfg['id']}", account="b")
            self.assertEqual(cfg_done["state"], "failed")
            self.assertEqual(cfg_done["error"]["code"], "GIT_TARGET_CHANGED")

            # 6. Once queue is drained, deletion with exact name and current version succeeds
            self.request(
                "DELETE",
                f"/system/git-push-targets/{target['id']}",
                {"expected_version": updated_target["version"], "confirmation": updated_target["name"]},
                account="a",
            )

    def test_stage2_personal_credential_isolation_and_protected_branch_confirmed_push(self):
        # Register HTTPS Git host and switch personal vault to in-memory for isolated test
        self.request(
            "PUT",
            "/system/git-servers",
            {"host": "gitlab.personal.test", "port": 443, "name": "Personal GitLab", "enabled": True},
            account="a",
        )
        self.service.git_push.personal_vault.persistent = False
        https_url = "https://gitlab.personal.test/team/private-docs.git"

        # Viewer forbidden (403)
        self.request(
            "POST",
            "/git-push/personal-credential",
            {"repository_url": https_url, "username": "oauth2", "token": "dummy-personal-token-12345"},
            account="d",
            status=403,
        )

        # Editor 'b' (alice) saves personal token; editor 'c' (bob) must NOT see it
        saved = self.request(
            "POST",
            "/git-push/personal-credential",
            {"repository_url": https_url, "username": "alice_pat", "token": "dummy-personal-token-12345"},
            account="b",
        )
        self.assertTrue(saved["configured"])
        self.assertEqual(saved["username"], "alice_pat")
        self.assertNotIn("token", saved)

        bob_status = self.request(
            "POST",
            "/git-push/personal-credential/status",
            {"repository_url": https_url},
            account="c",
        )
        self.assertFalse(bob_status["configured"])

        # Without personal token, bob's preflight fails with 401 GIT_AUTH_FAILED
        self.request(
            "POST",
            f"/baselines/{self.baseline}/git-push/preflight",
            {"repository_url": https_url, "branch": "manual/bob-test"},
            account="c",
            status=401,
        )

        # Remove alice's personal credential
        cleared = self.request(
            "POST",
            "/git-push/personal-credential/remove",
            {"repository_url": https_url},
            account="b",
        )
        self.assertFalse(cleared["configured"])

        # Custom repository_url (credential_mode='personal') + protected branch 'main' WITH confirmation succeeds
        with tempfile.TemporaryDirectory() as tmp:
            bare = _init_bare_remote(tmp, initial_files={".gitlab-ci.yml": "stages: [deploy]\n"}, default_branch="main")
            remote_url = bare.as_uri()
            self.service.git_push.local_git_roots = (Path(tmp),)
            worker = Worker(self.settings)
            worker.service.git_push.local_git_roots = (Path(tmp),)

            pre = self.request(
                "POST",
                f"/baselines/{self.baseline}/git-push/preflight",
                {"repository_url": remote_url, "branch": "main"},
                account="b",
            )
            self.assertEqual(pre["credential_mode"], "personal")
            self.assertTrue(pre["branch_exists"])
            self.assertTrue(pre["is_protected_name"])
            self.assertTrue(pre["requires_branch_confirmation"])

            # Confirmed protected branch push succeeds end-to-end
            job = self.request(
                "POST",
                f"/baselines/{self.baseline}/git-push",
                {
                    "repository_url": remote_url,
                    "branch": "main",
                    "allow_existing_branch": True,
                    "confirm_branch_name": "main",
                    "commit_message": "docs: confirmed push to main",
                },
                account="b",
                status=202,
            )
            self.assertEqual(job["credential_mode"], "personal")
            worker.run_once()
            done = self.request("GET", f"/git-push/jobs/{job['id']}", account="b")
            self.assertEqual(done["state"], "succeeded")
            self.assertGreater(done["changed_files"], 0)
            tree_files = set(_git(["ls-tree", "-r", "--name-only", "refs/heads/main"], cwd=bare).splitlines())
            self.assertIn(".gitlab-ci.yml", tree_files)
            self.assertIn("package.json", tree_files)

    def test_stage2_lease_heartbeat_renewal_and_lease_loss_abort(self):
        import time
        from unittest.mock import patch
        from manual_factory.errors import FactoryError

        with tempfile.TemporaryDirectory() as tmp:
            bare = _init_bare_remote(tmp, initial_files={".gitlab-ci.yml": "stages: [build]\n"}, default_branch="main")
            remote_url = bare.as_uri()
            self.service.git_push.local_git_roots = (Path(tmp),)

            # 1. Verify heartbeat extends lease_until during a long execution
            job1 = self.request(
                "POST",
                f"/baselines/{self.baseline}/git-push",
                {"repository_url": remote_url, "branch": "manual/heartbeat-test"},
                account="b",
                status=202,
            )
            observed_leases = []
            orig_execute = self.service.git_push._execute

            def slow_execute(job):
                with self.service.db.read() as con:
                    observed_leases.append(con.execute("SELECT lease_until FROM git_push_jobs WHERE id=?", (job["id"],)).fetchone()["lease_until"])
                time.sleep(0.35)
                with self.service.db.read() as con:
                    observed_leases.append(con.execute("SELECT lease_until FROM git_push_jobs WHERE id=?", (job["id"],)).fetchone()["lease_until"])
                return orig_execute(job)

            with patch.object(self.service.git_push, "_execute", side_effect=slow_execute):
                self.service.git_push.run_once(lease_seconds=0.3)

            self.assertEqual(len(observed_leases), 2)
            self.assertGreater(observed_leases[1], observed_leases[0])
            done1 = self.request("GET", f"/git-push/jobs/{job1['id']}", account="b")
            self.assertEqual(done1["state"], "succeeded")

            # 2. Verify _assert_lease aborts with JOB_LEASE_LOST when claim is superseded
            job2 = self.request(
                "POST",
                f"/baselines/{self.baseline}/git-push",
                {"repository_url": remote_url, "branch": "manual/lease-lost"},
                account="b",
                status=202,
            )
            claimed = self.service.git_push.claim(lease_seconds=120)
            self.assertEqual(claimed["id"], job2["id"])
            # Simulate another worker taking over the claim
            with self.service.db.transaction() as con:
                con.execute("UPDATE git_push_jobs SET claim='claim_other_worker' WHERE id=?", (job2["id"],))
            with self.assertRaises(FactoryError) as ctx:
                self.service.git_push._execute(claimed)
            self.assertEqual(ctx.exception.code, "JOB_LEASE_LOST")
            # Confirm branch was never pushed to remote
            refs = _git(["ls-remote", "--heads", str(bare)], cwd=bare)
            self.assertNotIn("manual/lease-lost", refs)


if __name__ == "__main__":
    unittest.main()
