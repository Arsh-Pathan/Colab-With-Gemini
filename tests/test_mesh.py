#!/usr/bin/env python3
"""Integration and unit tests for Antigravity Mesh plugin hooks and Autopilot daemon."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "plugin" / "scripts"))
sys.path.insert(0, str(ROOT / "autopilot"))

import mesh_core  # noqa: E402
import mesh_sync  # noqa: E402
from autopilot_daemon import AutopilotDaemon  # noqa: E402


def _init_repo(path: Path, user_name: str, remote_path: Path | None = None) -> None:
    path.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "-C", str(path), "init", "-b", "main"], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(path), "config", "user.name", user_name], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(path), "config", "user.email", f"{user_name}@example.com"], check=True, capture_output=True)
    if remote_path is not None:
        subprocess.run(["git", "-C", str(path), "remote", "add", "origin", str(remote_path)], check=True, capture_output=True)


class MeshSystemTests(unittest.TestCase):
    def test_inject_and_emit_roundtrip_with_dedup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            dirs = mesh_core.ensure_mesh_dirs(repo)
            (repo / "README.md").write_text("# Test\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            # Seed an open request and an unanswered question
            mesh_core.write_immutable_record(
                dirs["requests"],
                "bob",
                {"type": "CHANGE_REQUEST", "title": "Add rate limiter", "priority": "high", "target_agent": "alice-agent"},
                timestamp_ms=1700000000001,
            )
            mesh_core.write_immutable_record(
                dirs["events"],
                "bob",
                {
                    "type": "AGENT_QUESTION",
                    "to": "alice-agent",
                    "summary": "Redis or in-memory?",
                    "message": "@alice-agent: Should rate limiter use Redis?",
                },
                timestamp_ms=1700000000002,
            )

            # Run --mode inject via CLI
            proc_inject = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "inject", "--dry-run"],
                input=json.dumps({"cwd": str(repo), "workspacePaths": [str(repo)]}),
                text=True,
                capture_output=True,
                check=True,
            )
            injected = json.loads(proc_inject.stdout)
            sys_msg = injected["injectSteps"][0]["systemMessage"]["systemMessage"]
            self.assertIn("Add rate limiter", sys_msg)
            self.assertIn("Should rate limiter use Redis?", sys_msg)
            self.assertIn("alice-agent", sys_msg)

            # Create a synthetic Antigravity transcript.jsonl
            transcript = Path(tmp) / "transcript.jsonl"
            transcript.write_text(
                "\n".join(
                    [
                        json.dumps({"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "content": "Respond to Bob"}),
                        json.dumps(
                            {
                                "step_index": 1,
                                "source": "MODEL",
                                "type": "PLANNER_RESPONSE",
                                "content": "Answered Bob's question.\n\n```mesh-event\n"
                                + json.dumps(
                                    {
                                        "type": "TASK_COMPLETED",
                                        "to": "bob-agent",
                                        "task_id": "req-1",
                                        "summary": "Implemented rate limiter on agent/alice",
                                    }
                                )
                                + "\n```",
                                "tool_calls": [{"name": "write_file"}],
                            }
                        ),
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            stop_stdin = json.dumps(
                {
                    "conversationId": "conv-123",
                    "cwd": str(repo),
                    "transcriptPath": str(transcript),
                    "terminationReason": "NO_TOOL_CALL",
                }
            )
            proc_emit1 = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "emit", "--dry-run"],
                input=stop_stdin,
                text=True,
                capture_output=True,
                check=True,
            )
            self.assertEqual(json.loads(proc_emit1.stdout)["decision"], "allow")
            event_files = [p for p in dirs["events"].iterdir() if p.suffix == ".json"]
            self.assertEqual(len(event_files), 2)

            # Second emit on same turn must deduplicate
            subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "emit", "--dry-run"],
                input=stop_stdin,
                text=True,
                capture_output=True,
                check=True,
            )
            event_files_after = [p for p in dirs["events"].iterdir() if p.suffix == ".json"]
            self.assertEqual(len(event_files_after), 2)

    def test_zero_conflict_concurrent_claims_over_bare_remote(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            remote = base / "remote.git"
            subprocess.run(["git", "init", "--bare", "-b", "main", str(remote)], check=True, capture_output=True)

            alice_repo = base / "alice"
            _init_repo(alice_repo, "alice", remote)
            dirs_a = mesh_core.ensure_mesh_dirs(alice_repo)
            (alice_repo / "README.md").write_text("# Shared Repo\n", encoding="utf-8")
            req_path = mesh_core.write_immutable_record(
                dirs_a["requests"],
                "alice",
                {"type": "CHANGE_REQUEST", "title": "Build Health Endpoint", "priority": "high"},
                timestamp_ms=1700000001000,
            )
            subprocess.run(["git", "-C", str(alice_repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(alice_repo), "commit", "-m", "initial"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(alice_repo), "push", "-u", "origin", "main"], check=True, capture_output=True)

            bob_repo = base / "bob"
            subprocess.run(["git", "clone", str(remote), str(bob_repo)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(bob_repo), "config", "user.name", "bob"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(bob_repo), "config", "user.email", "bob@example.com"], check=True, capture_output=True)

            # Alice writes and pushes an earlier claim first
            alice_daemon = AutopilotDaemon(alice_repo)
            bob_daemon = AutopilotDaemon(bob_repo)

            state_a = mesh_core.load_mesh_state(alice_repo)
            item_a = alice_daemon.pick_next_work_item(state_a)
            self.assertIsNotNone(item_a)
            assert item_a is not None
            ok_a, _, msg_a = alice_daemon.claim_work_item(item_a)
            self.assertTrue(ok_a, msg_a)

            # Before Bob pulls, Bob sees the same open request and tries to claim it slightly later
            state_b = mesh_core.load_mesh_state(bob_repo)
            item_b = bob_daemon.pick_next_work_item(state_b)
            self.assertIsNotNone(item_b)
            assert item_b is not None
            ok_b, _, msg_b = bob_daemon.claim_work_item(item_b)
            self.assertFalse(ok_b)
            self.assertIn("Backed off", msg_b)

    def test_autopilot_safety_guardrails_max_turns_and_test_retries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            dirs = mesh_core.ensure_mesh_dirs(repo)
            (repo / "README.md").write_text("# Guardrails\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            # Test max_test_retries=3 auto-pause
            mesh_core.write_immutable_record(
                dirs["requests"],
                "alice",
                {"type": "CHANGE_REQUEST", "title": "Fix flaky module", "priority": "normal"},
                timestamp_ms=1700000002000,
            )
            daemon = AutopilotDaemon(
                repo_root=repo,
                max_turns=10,
                max_test_retries=3,
                test_cmd=f'"{sys.executable}" -c "import sys; sys.exit(1)"',
                dry_run=True,
            )
            daemon.set_enabled(True)
            with patch.object(daemon, "invoke_agy", return_value=(0, '{"response":"attempted"}', "")):
                daemon.run_step()
                self.assertEqual(daemon.consecutive_test_failures, 1)
                self.assertTrue(daemon.is_enabled())
                daemon.run_step()
                self.assertEqual(daemon.consecutive_test_failures, 2)
                self.assertTrue(daemon.is_enabled())
                daemon.run_step()
                self.assertEqual(daemon.consecutive_test_failures, 3)
                self.assertFalse(daemon.is_enabled())
                status = json.loads(daemon.status_file_path.read_text(encoding="utf-8"))
                self.assertEqual(status["state"], "Paused")

            # Test max_turns cap
            daemon2 = AutopilotDaemon(repo_root=repo, max_turns=1, dry_run=True)
            daemon2.set_enabled(True)
            daemon2.consecutive_turns = 1
            ran = daemon2.run_step()
            self.assertFalse(ran)
            self.assertFalse(daemon2.is_enabled())
            status2 = json.loads(daemon2.status_file_path.read_text(encoding="utf-8"))
            self.assertEqual(status2["state"], "Paused")


if __name__ == "__main__":
    unittest.main()
