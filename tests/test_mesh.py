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
import install_plugin  # noqa: E402
from mcp_server import ColabStudioServer  # noqa: E402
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
            subprocess.run(["git", "-C", str(remote), "symbolic-ref", "HEAD", "refs/heads/main"], check=True, capture_output=True)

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
                state_after_pause = mesh_core.load_mesh_state(repo)
                self.assertEqual(len(state_after_pause.open_requests), 1)
                self.assertTrue(any(e.get("type") == "CLAIM_RELEASED" for e in state_after_pause.events))

            # Test max_turns cap
            daemon2 = AutopilotDaemon(repo_root=repo, max_turns=1, dry_run=True)
            daemon2.set_enabled(True)
            daemon2.consecutive_turns = 1
            ran = daemon2.run_step()
            self.assertFalse(ran)
            self.assertFalse(daemon2.is_enabled())
            status2 = json.loads(daemon2.status_file_path.read_text(encoding="utf-8"))
            self.assertEqual(status2["state"], "Paused")

    def test_claim_lease_expiration_and_merge_tree_check(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            dirs = mesh_core.ensure_mesh_dirs(repo)
            (repo / "app.py").write_text("VALUE = 1\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            req_path = mesh_core.write_immutable_record(
                dirs["requests"],
                "alice",
                {"type": "CHANGE_REQUEST", "title": "Refactor cache", "priority": "high"},
                timestamp_ms=1700000000000,
            )
            req_id = req_path.stem
            # Bob claims with 60s lease at t=1700000001000
            mesh_core.write_immutable_record(
                dirs["claims"],
                "bob",
                {"type": "TASK_CLAIMED", "target_id": req_id, "lease_ttl_sec": 60},
                timestamp_ms=1700000001000,
            )

            # Within lease window (t + 30s): request is claimed
            state_active = mesh_core.load_mesh_state(repo, reference_ms=1700000031000)
            self.assertEqual(len(state_active.open_requests), 0)
            self.assertEqual(len(state_active.active_claims), 1)

            # Past lease window (t + 120s): stale claim expires and request reopens!
            state_expired = mesh_core.load_mesh_state(repo, reference_ms=1700000121000)
            self.assertEqual(len(state_expired.open_requests), 1)
            self.assertEqual(len(state_expired.expired_claims), 1)

            # Test in-memory conflict check on agent/bob vs main
            subprocess.run(["git", "-C", str(repo), "checkout", "-b", "agent/bob"], check=True, capture_output=True)
            (repo / "app.py").write_text("VALUE = 2\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "commit", "-am", "bob edit"], check=True, capture_output=True)

            clean_check = mesh_core.check_branch_mergeability(repo, "agent/bob", "main")
            self.assertTrue(clean_check["clean"])
            self.assertEqual(clean_check["ahead"], 1)

            subprocess.run(["git", "-C", str(repo), "checkout", "main"], check=True, capture_output=True)
            (repo / "app.py").write_text("VALUE = 99\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "commit", "-am", "conflicting main edit"], check=True, capture_output=True)

            conflict_check = mesh_core.check_branch_mergeability(repo, "agent/bob", "main")
            self.assertFalse(conflict_check["clean"])
            self.assertIn("app.py", conflict_check["conflicts"])

    def test_mcp_server_jsonrpc_studio_and_invite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "WithGeminiDemo"
            _init_repo(repo, "arsh-pathan")
            (repo / "README.md").write_text("# Demo\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            requests_ndjson = "\n".join(
                [
                    json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}}),
                    json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                    json.dumps({"jsonrpc": "2.0", "id": 2, "method": "resources/list"}),
                    json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 4,
                            "method": "tools/call",
                            "params": {"name": "open_colab_studio", "arguments": {"workspace": str(repo)}},
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 5,
                            "method": "tools/call",
                            "params": {
                                "name": "colab_copy_invite",
                                "arguments": {"workspace": str(repo), "note": "Help review API"},
                            },
                        }
                    ),
                ]
            ) + "\n"

            proc = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mcp_server.py")],
                input=requests_ndjson,
                text=True,
                encoding="utf-8",
                capture_output=True,
                check=True,
            )
            responses = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
            self.assertEqual(len(responses), 5)
            self.assertEqual(responses[0]["result"]["serverInfo"]["name"], "colabwithgemini-studio")
            self.assertEqual(responses[1]["result"]["resources"][0]["uri"], "ui://colabwithgemini/studio.html")
            tool_names = {t["name"] for t in responses[2]["result"]["tools"]}
            self.assertIn("open_colab_studio", tool_names)
            self.assertIn("colab_copy_invite", tool_names)
            self.assertIn("colab_toggle_autopilot", tool_names)
            self.assertIn("colab_get_snapshot", tool_names)
            self.assertIn("colab_chat_send", tool_names)
            self.assertIn("colab_new_chat", tool_names)
            for tool in responses[2]["result"]["tools"]:
                vis = tool.get("_meta", {}).get("ui", {}).get("visibility", [])
                self.assertIn("model", vis, f"Tool {tool['name']} must include 'model' visibility")
                self.assertIn("app", vis, f"Tool {tool['name']} must include 'app' visibility")

            studio_snap = responses[3]["result"]["structuredContent"]
            self.assertEqual(studio_snap["agent_id"], "arsh-pathan-agent")
            self.assertIn("Join my ColabWithGemini", studio_snap["invite_prompt"])
            self.assertTrue(len(studio_snap["models"]) >= 3)
            self.assertIn("messages", studio_snap["chat"])

            invite_out = responses[4]["result"]["content"][0]["text"]
            self.assertIn("Help review API", invite_out)

    def test_mcp_server_chat_send_persistence_and_peer_mention(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "ChatDemo"
            data_dir = Path(tmp) / "plugin_data"
            _init_repo(repo, "alice")
            dirs = mesh_core.ensure_mesh_dirs(repo)
            (repo / "README.md").write_text("# Chat Demo\n", encoding="utf-8")
            # Seed a peer event so @bob-agent is present in the roster
            mesh_core.write_immutable_record(
                dirs["events"],
                "bob",
                {"type": "STATUS_UPDATE", "to": "all", "branch": "agent/bob", "summary": "Bob online"},
                timestamp_ms=1700000001000,
            )
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            server = ColabStudioServer(data_dir=data_dir)
            initial_snap = server.build_snapshot(repo)
            self.assertTrue(any("id" in m and "label" in m and "group" in m for m in initial_snap["models"]))
            self.assertEqual(initial_snap["chat"]["messages"], [])

            events_before = list(dirs["events"].glob("*.json"))

            # Turn 1: normal chat turn (should NOT emit mesh event)
            with patch.object(
                server,
                "_invoke_agy_chat",
                return_value={
                    "ok": True,
                    "conversation_id": "conv-123",
                    "response": "Architecture looks clean.",
                    "duration_seconds": 1.2,
                },
            ) as mocked_invoke:
                res1 = server.call_tool(
                    "colab_chat_send",
                    {
                        "workspace": str(repo),
                        "message": "Explain the architecture",
                        "model": "gemini-4-neon-high",
                        "execution_mode": "plan",
                    },
                )
                self.assertFalse(res1.get("isError", False))
                mocked_invoke.assert_called_once()
                self.assertIsNone(mocked_invoke.call_args.kwargs["conversation_id"])

            snap1 = res1["structuredContent"]
            self.assertEqual(snap1["chat"]["conversation_id"], "conv-123")
            self.assertEqual(snap1["chat"]["selected_model"], "gemini-4-neon-high")
            self.assertEqual(snap1["chat"]["execution_mode"], "plan")
            self.assertEqual(len(snap1["chat"]["messages"]), 2)
            self.assertEqual(len(list(dirs["events"].glob("*.json"))), len(events_before))

            # Turn 2: mention @bob-agent (reuses conv-123 AND emits AGENT_QUESTION)
            with patch.object(
                server,
                "_invoke_agy_chat",
                return_value={
                    "ok": True,
                    "conversation_id": "conv-123",
                    "response": "Sent question to @bob-agent.",
                    "duration_seconds": 0.9,
                },
            ) as mocked_invoke2:
                res2 = server.call_tool(
                    "colab_chat_send",
                    {
                        "workspace": str(repo),
                        "message": "Hey @bob-agent should we refactor auth?",
                        "model": "gemini-4-neon-high",
                        "execution_mode": "turbo",
                    },
                )
                self.assertEqual(mocked_invoke2.call_args.kwargs["conversation_id"], "conv-123")

            events_after = list(dirs["events"].glob("*.json"))
            self.assertEqual(len(events_after), len(events_before) + 1)
            new_ev = json.loads((set(events_after) - set(events_before)).pop().read_text(encoding="utf-8"))
            self.assertEqual(new_ev["type"], "AGENT_QUESTION")
            self.assertEqual(new_ev["to"], "bob-agent")

            # New chat clears messages and conversation_id while keeping model/mode preferences
            res3 = server.call_tool("colab_new_chat", {"workspace": str(repo)})
            snap3 = res3["structuredContent"]
            self.assertIsNone(snap3["chat"]["conversation_id"])
            self.assertEqual(snap3["chat"]["messages"], [])
            self.assertEqual(snap3["chat"]["selected_model"], "gemini-4-neon-high")
            self.assertEqual(snap3["chat"]["execution_mode"], "turbo")

    def test_cross_branch_mesh_visibility_between_teammates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            remote = base / "remote.git"
            subprocess.run(["git", "init", "--bare", str(remote)], check=True, capture_output=True)

            alice_repo = base / "alice_repo"
            _init_repo(alice_repo, "alice", remote)
            (alice_repo / "app.py").write_text("print('v1')\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(alice_repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(alice_repo), "commit", "-m", "initial"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(alice_repo), "push", "-u", "origin", "main"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(remote), "symbolic-ref", "HEAD", "refs/heads/main"], check=True, capture_output=True)

            # Bob clones and works on isolated agent/bob branch
            bob_repo = base / "bob_repo"
            subprocess.run(["git", "clone", str(remote), str(bob_repo)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(bob_repo), "config", "user.name", "bob"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(bob_repo), "config", "user.email", "bob@example.com"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(bob_repo), "checkout", "-b", "agent/bob"], check=True, capture_output=True)
            (bob_repo / "bob_work.txt").write_text("bob local uncommitted edit\n", encoding="utf-8")

            # Alice switches to agent/alice and submits a Change Request + Peer Question
            subprocess.run(["git", "-C", str(alice_repo), "checkout", "-b", "agent/alice"], check=True, capture_output=True)
            alice_srv = ColabStudioServer(data_dir=base / "alice_data")
            alice_srv.call_tool("colab_get_snapshot", {"workspace": str(alice_repo), "action": "init_mesh"})
            alice_srv.call_tool(
                "colab_submit_request",
                {"workspace": str(alice_repo), "title": "Build auth middleware", "target_agent": "bob-agent", "priority": "high"},
            )
            alice_srv.call_tool(
                "colab_post_event",
                {
                    "workspace": str(alice_repo),
                    "event_type": "AGENT_QUESTION",
                    "to": "bob-agent",
                    "summary": "JWT or session cookies?",
                    "message": "@bob-agent: Should we use JWT or session cookies?",
                },
            )

            # Bob syncs on agent/bob without touching working tree edits -> must see Alice's request & question via cross-branch git refs
            ok_pull, _ = mesh_core.git_pull_rebase(bob_repo)
            self.assertTrue(ok_pull)
            bob_state = mesh_core.load_mesh_state(bob_repo)
            self.assertEqual(len(bob_state.open_requests), 1)
            req_id = bob_state.open_requests[0]["id"]
            self.assertEqual(bob_state.open_requests[0]["title"], "Build auth middleware")
            self.assertEqual(len(bob_state.open_questions), 1)
            self.assertTrue(any(m["agent_id"] == "alice-agent" for m in bob_state.roster))
            self.assertEqual((bob_repo / "bob_work.txt").read_text(encoding="utf-8"), "bob local uncommitted edit\n")

            # Bob claims the request on agent/bob; Alice pulls and sees it is now claimed by @bob-agent!
            bob_srv = ColabStudioServer(data_dir=base / "bob_data")
            claim_res = bob_srv.call_tool(
                "colab_get_snapshot",
                {"workspace": str(bob_repo), "action": "claim_task", "task_id": req_id},
            )
            self.assertFalse(claim_res.get("isError", False))

            ok_alice_pull, _ = mesh_core.git_pull_rebase(alice_repo)
            self.assertTrue(ok_alice_pull)
            alice_state = mesh_core.load_mesh_state(alice_repo)
            self.assertEqual(len(alice_state.open_requests), 0)
            self.assertEqual(len(alice_state.active_claims), 1)
            self.assertEqual(alice_state.requests[0]["status"], "claimed")
            self.assertEqual(alice_state.requests[0]["claimed_by"], "bob-agent")

    def test_non_opt_in_repo_never_polluted_by_hooks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "plain_project"
            _init_repo(repo, "alice")
            (repo / "main.py").write_text("x = 1\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            proc_in = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "inject", "--dry-run"],
                input=json.dumps({"cwd": str(repo), "workspacePaths": [str(repo)]}),
                text=True,
                capture_output=True,
                check=True,
            )
            self.assertEqual(json.loads(proc_in.stdout)["injectSteps"], [])

            proc_out = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "emit", "--dry-run"],
                input=json.dumps({"cwd": str(repo), "lastAssistantMessage": "Hello world"}),
                text=True,
                capture_output=True,
                check=True,
            )
            self.assertEqual(json.loads(proc_out.stdout)["decision"], "allow")

            srv = ColabStudioServer(data_dir=Path(tmp) / "data")
            snap_res = srv.call_tool("open_colab_studio", {"workspace": str(repo)})
            snap = snap_res["structuredContent"]
            self.assertTrue(snap["is_git_repo"])
            self.assertFalse(snap["mesh_initialized"])
            self.assertFalse((repo / ".antigravity-mesh").exists())

    def test_init_colab_mesh_and_snapshot_actions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "daily_repo"
            _init_repo(repo, "alice")
            (repo / "README.md").write_text("# Daily\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            srv = ColabStudioServer(data_dir=Path(tmp) / "data")
            init_res = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "init_mesh"})
            self.assertFalse(init_res.get("isError", False))
            self.assertTrue(init_res["structuredContent"]["mesh_initialized"])
            self.assertTrue((repo / ".antigravity-mesh" / ".gitignore").exists())
            porcelain = subprocess.run(
                ["git", "-C", str(repo), "status", "--porcelain"],
                text=True,
                capture_output=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(porcelain, "")

            sw_res = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "switch_agent_branch"})
            self.assertFalse(sw_res.get("isError", False))
            self.assertEqual(sw_res["structuredContent"]["current_branch"], "agent/alice")

            req_res = srv.call_tool("colab_submit_request", {"workspace": str(repo), "title": "Ship release"})
            req_id = req_res["structuredContent"]["kanban"]["open"][0]["id"]

            c_res = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "claim_task", "task_id": req_id})
            self.assertEqual(len(c_res["structuredContent"]["kanban"]["claimed"]), 1)

            r_res = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "release_task", "task_id": req_id})
            self.assertEqual(len(r_res["structuredContent"]["kanban"]["open"]), 1)
            self.assertEqual(len(r_res["structuredContent"]["kanban"]["claimed"]), 0)

            srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "claim_task", "task_id": req_id})
            d_res = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "complete_task", "task_id": req_id})
            self.assertEqual(len(d_res["structuredContent"]["kanban"]["completed"]), 1)
            self.assertEqual(len(d_res["structuredContent"]["kanban"]["open"]), 0)

            with patch.object(srv, "_maybe_spawn_daemon") as mocked_spawn:
                ap_on = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "toggle_autopilot", "enabled": True})
                self.assertTrue(ap_on["structuredContent"]["autopilot"]["enabled"])
                mocked_spawn.assert_called_once()
                ap_off = srv.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "toggle_autopilot", "enabled": False})
                self.assertFalse(ap_off["structuredContent"]["autopilot"]["enabled"])
                self.assertEqual(ap_off["structuredContent"]["autopilot"]["state"], "Stopped")

    def test_doctor_mode_diagnostics(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "diag_repo"
            _init_repo(repo, "alice")
            (repo / "app.py").write_text("x = 1\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            # Before opting in: healthy is False and recommendations guide setup (without mutating disk)
            doc_before = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "doctor", "--workspace", str(repo)],
                text=True,
                capture_output=True,
                check=True,
            )
            report1 = json.loads(doc_before.stdout)
            self.assertFalse(report1["healthy"])
            self.assertFalse((repo / ".antigravity-mesh").exists())
            self.assertTrue(len(report1["recommendations"]) >= 1)

            # Initialize mesh & switch to agent/alice -> healthy becomes True
            subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "init", "--workspace", str(repo)],
                check=True,
                capture_output=True,
            )
            subprocess.run(["git", "-C", str(repo), "checkout", "-b", "agent/alice"], check=True, capture_output=True)
            doc_after = subprocess.run(
                [sys.executable, str(ROOT / "plugin" / "scripts" / "mesh_sync.py"), "--mode", "doctor", "--workspace", str(repo)],
                text=True,
                capture_output=True,
                check=True,
            )
            report2 = json.loads(doc_after.stdout)
            self.assertTrue(report2["healthy"])
            checks_map = {c["name"]: c["ok"] for c in report2["checks"]}
            self.assertTrue(checks_map["is_git_repo"])
            self.assertTrue(checks_map["mesh_initialized"])
            self.assertTrue(checks_map["mesh_gitignore"])
            self.assertTrue(checks_map["agent_branch"])

    def test_doctor_and_missing_email_preflight(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir(parents=True, exist_ok=True)
            subprocess.run(["git", "-C", str(repo), "init", "-b", "main"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "carol"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", ""], check=True, capture_output=True)
            dirs = mesh_core.ensure_mesh_dirs(repo)

            ev_path = mesh_core.write_immutable_record(
                dirs["events"],
                "carol",
                {"type": "STATUS_UPDATE", "summary": "Testing missing email preflight"},
            )
            ok, msg = mesh_core.git_commit_and_push_paths(repo, [ev_path], "test commit")
            self.assertFalse(ok)
            self.assertIn("user.email", msg)

            report_bad = mesh_core.run_doctor(repo)
            self.assertEqual(report_bad["status"], "needs_attention")
            bad_names = {c["name"] for c in report_bad["checks"] if not c["ok"]}
            self.assertIn("git_user_email", bad_names)
            self.assertIn("agent_branch", bad_names)

            subprocess.run(["git", "-C", str(repo), "config", "user.email", "carol@example.com"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "checkout", "-B", "agent/carol"], check=True, capture_output=True)
            report_ok = mesh_core.run_doctor(repo)
            ok_map = {c["name"]: c["ok"] for c in report_ok["checks"]}
            self.assertTrue(ok_map["git_user_name"])
            self.assertTrue(ok_map["git_user_email"])
            self.assertTrue(ok_map["agent_branch"])

    def test_push_403_fast_fails_without_retry_loop(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            dirs = mesh_core.ensure_mesh_dirs(repo)
            (repo / "README.md").write_text("# 403 Test\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            ev_path = mesh_core.write_immutable_record(
                dirs["events"],
                "alice",
                {"type": "AGENT_QUESTION", "to": "bob-agent", "summary": "Permission test"},
            )

            push_attempts = 0
            real_run_git = mesh_core.run_git

            def fake_run_git(r: Path, args: list[str], **kwargs):
                nonlocal push_attempts
                if args and args[0] == "push":
                    push_attempts += 1
                    return subprocess.CompletedProcess(args=["git", *args], returncode=128, stdout="", stderr="remote: Permission to repo denied (HTTP 403)")
                return real_run_git(r, args, **kwargs)

            with (
                patch.object(mesh_core, "has_origin_remote", return_value=True),
                patch.object(mesh_core, "run_git", side_effect=fake_run_git),
                patch.object(mesh_core, "git_pull_rebase") as mocked_pull,
            ):
                ok, msg = mesh_core.git_commit_and_push_paths(repo, [ev_path], "test 403")
                self.assertFalse(ok)
                self.assertEqual(push_attempts, 1)
                mocked_pull.assert_not_called()
                self.assertIn("denied", msg.lower())

    def test_install_plugin_patches_python_executable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "installed" / "colabwithgemini"
            install_plugin.install_plugin(target, python_exe="C:\\Python312\\python.exe", enable_via_agy=False)

            hooks = json.loads((target / "hooks.json").read_text(encoding="utf-8"))
            inject_cmd = hooks["antigravity-mesh-sync"]["SessionStart"][0]["command"]
            self.assertTrue(inject_cmd.startswith('"C:\\Python312\\python.exe" '))

            mcp_cfg = json.loads((target / "mcp_config.json").read_text(encoding="utf-8"))
            self.assertEqual(mcp_cfg["mcpServers"]["colabwithgemini-studio"]["command"], "C:\\Python312\\python.exe")

    def test_mcp_server_colab_doctor_tool(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            subprocess.run(["git", "-C", str(repo), "checkout", "-B", "agent/alice"], check=True, capture_output=True)
            server = ColabStudioServer(data_dir=Path(tmp) / "data")
            tool_map = {t["name"]: t for t in server.list_tools()}
            self.assertIn("colab_doctor", tool_map)
            self.assertEqual(tool_map["colab_doctor"]["_meta"]["ui"]["visibility"], ["model", "app"])

            res = server.call_tool("colab_doctor", {"workspace": str(repo)})
            self.assertIn("ColabWithGemini Doctor", res["content"][0]["text"])
            self.assertIn("checks", res["structuredContent"])
            self.assertFalse((repo / ".antigravity-mesh").exists())

    def test_sha_cache_hit_and_invalidation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            (repo / "README.md").write_text("# Cache\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "init"], check=True, capture_output=True)

            # Create a teammate branch with one request commit
            subprocess.run(["git", "-C", str(repo), "checkout", "-b", "agent/bob"], check=True, capture_output=True)
            dirs = mesh_core.ensure_mesh_dirs(repo)
            req1 = mesh_core.write_immutable_record(
                dirs["requests"],
                "bob",
                {"type": "CHANGE_REQUEST", "title": "First cached request", "target_agent": "alice-agent"},
            )
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "bob req1"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "checkout", "main"], check=True, capture_output=True)
            # Clean working tree .antigravity-mesh so requests are only in git refs
            if (repo / ".antigravity-mesh").exists():
                import shutil
                shutil.rmtree(repo / ".antigravity-mesh")

            mesh_core._MERGE_TREE_CACHE.clear()
            mesh_core._CROSS_BRANCH_CACHE.clear()

            state1 = mesh_core.load_mesh_state(repo)
            self.assertEqual(len(state1.open_requests), 1)
            self.assertEqual(state1.open_requests[0]["title"], "First cached request")
            self.assertTrue(any(k[0] == str(repo.resolve()) for k in mesh_core._CROSS_BRANCH_CACHE))
            self.assertTrue(any(k[0] == str(repo.resolve()) for k in mesh_core._MERGE_TREE_CACHE))

            # Second poll with unchanged commit SHAs must skip ls-tree and merge-tree
            real_run_git = mesh_core.run_git
            expensive_calls: list[str] = []

            def spy_run_git(r: Path, args: list[str], **kwargs):
                if args and args[0] in ("ls-tree", "merge-tree"):
                    expensive_calls.append(args[0])
                return real_run_git(r, args, **kwargs)

            with patch.object(mesh_core, "run_git", side_effect=spy_run_git):
                state2 = mesh_core.load_mesh_state(repo)
                self.assertEqual(len(state2.open_requests), 1)
                self.assertEqual(expensive_calls, [])

            # Commit a second request on agent/bob -> ref SHA changes -> cache invalidates automatically
            subprocess.run(["git", "-C", str(repo), "checkout", "agent/bob"], check=True, capture_output=True)
            mesh_core.ensure_mesh_dirs(repo)
            mesh_core.write_immutable_record(
                dirs["requests"],
                "bob",
                {"type": "CHANGE_REQUEST", "title": "Second fresh request", "target_agent": "alice-agent"},
            )
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-m", "bob req2"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "checkout", "main"], check=True, capture_output=True)
            if (repo / ".antigravity-mesh").exists():
                import shutil
                shutil.rmtree(repo / ".antigravity-mesh")

            state3 = mesh_core.load_mesh_state(repo)
            self.assertEqual(len(state3.open_requests), 2)
            self.assertEqual({r["title"] for r in state3.open_requests}, {"First cached request", "Second fresh request"})

    def test_autopilot_run_forever_survives_transient_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            _init_repo(repo, "alice")
            mesh_core.ensure_mesh_dirs(repo)
            daemon = AutopilotDaemon(repo_root=repo, poll_interval=0.01, dry_run=True)
            daemon.set_enabled(True)

            calls = 0
            recorded_errors: list[Optional[str]] = []
            real_write_status = daemon.write_status

            def capture_write_status(state_label: str, active_item=None, last_error: Optional[str] = None) -> None:
                if last_error:
                    recorded_errors.append(last_error)
                real_write_status(state_label, active_item=active_item, last_error=last_error)

            def flaky_step() -> bool:
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise RuntimeError("transient disk lock")
                daemon.set_enabled(False)
                return False

            with (
                patch.object(daemon, "write_status", side_effect=capture_write_status),
                patch.object(daemon, "run_step", side_effect=flaky_step),
            ):
                rc = daemon.run_forever()

            self.assertEqual(rc, 0)
            self.assertEqual(calls, 2)
            self.assertTrue(any("Transient error: transient disk lock" in err for err in recorded_errors))

    def test_resolve_workspace_file_path_and_setup_warnings(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir(parents=True, exist_ok=True)
            subprocess.run(["git", "init", "-b", "main", str(repo)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "alice"], check=True, capture_output=True)
            src_file = repo / "app.py"
            src_file.write_text("print('ok')\n", encoding="utf-8")

            server = ColabStudioServer(data_dir=Path(tmp) / "data")
            resolved = server.resolve_workspace(str(src_file))
            self.assertEqual(resolved, repo.resolve())

            with patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": "nul" if os.name == "nt" else "/dev/null"}):
                snap = server.build_snapshot(repo)
                self.assertTrue(any("user.email" in w for w in snap["setup_warnings"]))

                res = server.call_tool("colab_get_snapshot", {"workspace": str(repo), "action": "run_doctor"})
                self.assertFalse(res.get("isError", False))
                doctor = res["structuredContent"].get("doctor")
                self.assertIsNotNone(doctor)
                self.assertTrue(any(c["name"] == "git_user_email" for c in doctor["checks"]))


if __name__ == "__main__":
    unittest.main()
