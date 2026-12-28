#!/usr/bin/env python3
"""Supplemental test-process timing diagnostic. Never a merge/coverage gate.

Run only on an independently admitted isolated Linux runner at an exact reviewed commit.
The normal Verify and monolithic coverage remain mandatory and untouched.
No raw logs, test names, XML, environment properties, or fixture values are published.
"""
import argparse
import collections
import hashlib
import json
import os
import pathlib
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

BUN_VERSION = "1.4.4"
TEST_TIMEOUT = "60000"
SUITE_TIMEOUT = 20 * 60
MAX_REPORT_BYTES = 32 * 1024 * 1024
MAX_LOG_BYTES = 32 * 1024 * 1024
MAX_TESTS = 100000
TEST_FILE = re.compile(r"(^|/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|__tests__/[^/]+\.[cm]?[jt]sx?)$")
HEX40 = re.compile(r"[a-f0-9]{40}$")
COUNT = re.compile(r"\d+$")


class DiagnosticRefusal(Exception):
    pass


class CleanupRefusal(DiagnosticRefusal):
    pass


INTERRUPTED = False


def require(condition, reason):
    if not condition:
        raise DiagnosticRefusal(reason)


def command(root, argv):
    completed = subprocess.run(argv, cwd=root, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, timeout=30, check=False)
    require(not INTERRUPTED, "diagnostic-interrupted")
    require(completed.returncode == 0, "preflight-command")
    return completed.stdout


def number(value):
    require(isinstance(value, str) and COUNT.fullmatch(value) is not None, "report-count")
    result = int(value)
    require(0 <= result <= MAX_TESTS, "report-count")
    return result


def tracked_tests(root, revision):
    raw = command(root, ["git", "ls-tree", "-r", "-z", "--name-only", revision])
    paths = raw.decode("utf-8").split("\0")
    result = {p for p in paths if p and TEST_FILE.search(p)}
    require(0 < len(result) <= MAX_TESTS, "tracked-inventory")
    require(all(not p.startswith("/") and ".." not in pathlib.PurePosixPath(p).parts and
                "\n" not in p and "\r" not in p for p in result), "tracked-path")
    return result


def private_bytes(path, limit):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit, "report-custody")
    return path.read_bytes()


def normalize_file(root, value, expected):
    require(isinstance(value, str) and value, "report-file")
    path = pathlib.PurePosixPath(value)
    require(".." not in path.parts, "report-file")
    if path.is_absolute():
        try:
            relative = pathlib.Path(value).relative_to(root).as_posix()
        except ValueError:
            raise DiagnosticRefusal("report-file") from None
    else:
        relative = path.as_posix()
    require(relative in expected, "report-file")
    return relative


def parse_junit(root, path, expected):
    raw = private_bytes(path, MAX_REPORT_BYTES)
    require(b"<!DOCTYPE" not in raw.upper() and b"<!ENTITY" not in raw.upper(), "report-xml")
    try:
        doc = ET.fromstring(raw)
    except ET.ParseError:
        raise DiagnosticRefusal("report-xml") from None
    require(doc.tag == "testsuites", "report-schema")
    suites = doc.findall("testsuite")
    require(bool(suites) and all(child.tag in {"testsuite", "properties"} for child in doc),
            "report-schema")
    identities = collections.Counter()
    files = set()
    total = collections.Counter()
    for suite in suites:
        file = normalize_file(root, suite.get("file"), expected)
        require(file not in files and not suite.findall(".//testsuite"), "report-flat")
        files.add(file)
        require(all(child.tag in {"testcase", "properties", "system-out", "system-err"}
                    for child in suite), "report-schema")
        counts = collections.Counter()
        for case in suite.findall("testcase"):
            require(normalize_file(root, case.get("file"), expected) == file and
                    normalize_file(root, case.get("classname"), expected) == file, "report-case-file")
            name = case.get("name")
            line = case.get("line")
            require(isinstance(name, str) and 0 < len(name) <= 4096 and
                    name not in {"(unhandled error)", "(aborted)"} and
                    isinstance(line, str) and COUNT.fullmatch(line) is not None and int(line) > 0,
                    "report-case-identity")
            require(all(child.tag in {"skipped", "failure", "error", "system-out", "system-err"}
                        for child in case), "report-schema")
            status = [child.tag for child in case if child.tag in {"skipped", "failure", "error"}]
            require(len(status) <= 1 and status not in [["failure"], ["error"]], "test-failure")
            outcome = "skip" if status == ["skipped"] else "pass"
            identities[(file, int(line), name, outcome)] += 1
            counts[outcome] += 1
        require(number(suite.get("tests")) == sum(counts.values()) and
                number(suite.get("failures")) == 0 and number(suite.get("errors")) == 0 and
                number(suite.get("skipped")) == counts["skip"], "report-suite-count")
        total.update(counts)
    require(files == expected and 0 < sum(total.values()) <= MAX_TESTS, "report-inventory")
    require(number(doc.get("tests")) == sum(total.values()) and
            number(doc.get("failures")) == 0 and number(doc.get("errors")) == 0 and
            number(doc.get("skipped")) == total["skip"], "report-root-count")
    return identities, total


def console_order(root, lines, expected):
    ordered = []
    seen = set()
    mode = None
    active = None

    def file_header(value):
        p = pathlib.PurePosixPath(value)
        require(".." not in p.parts, "console-file-order")
        if p.is_absolute():
            try:
                candidate = pathlib.Path(value).relative_to(root).as_posix()
            except ValueError:
                require(not TEST_FILE.search(value), "console-file-order")
                return None
        else:
            candidate = p.as_posix()
        if candidate in expected:
            return candidate
        require(not TEST_FILE.search(candidate), "console-file-order")
        return None

    for line in lines:
        if line.startswith("::group") or line.startswith("::endgroup"):
            if line == "::endgroup::":
                require(mode == "grouped" and active is not None, "console-file-order")
                active = None
                continue
            require(line.startswith("::group::") and line.endswith(":") and
                    mode in {None, "grouped"} and active is None, "console-file-order")
            path = file_header(line[len("::group::"):-1])
            require(path is not None and path not in seen, "console-file-order")
            mode = "grouped"
            active = path
            seen.add(path)
            ordered.append(path)
            continue
        if not line.endswith(":"):
            continue
        path = file_header(line[:-1])
        if path is not None:
            require(mode in {None, "bare"} and path not in seen, "console-file-order")
            mode = "bare"
            seen.add(path)
            ordered.append(path)
    require(active is None and len(ordered) == len(expected) and seen == expected, "console-file-order")
    return ordered


def parse_console(root, log, expected, counts):
    raw = private_bytes(log, MAX_LOG_BYTES).decode("utf-8", errors="strict")
    ordered = console_order(root, raw.splitlines(), expected)
    # The last structured footer, not loose per-test console records (Bun can duplicate skip lines).
    footer = re.search(r"(?m)^Ran (\d+) tests? across (\d+) files?\. \[[\d.]+(?:ms|s)\]\s*\Z", raw)
    require(footer is not None and int(footer.group(1)) == sum(counts.values()) and
            int(footer.group(2)) == len(expected), "console-footer")
    preceding = raw[:footer.start()].splitlines()[-12:]
    found = {}
    for line in preceding:
        m = re.fullmatch(r"\s*(\d+) (pass|fail|skip)\s*", line)
        if m:
            require(m.group(2) not in found, "console-footer")
            found[m.group(2)] = int(m.group(1))
    require(found.get("pass") == counts["pass"] and found.get("fail") == 0 and
            found.get("skip", 0) == counts["skip"], "console-footer")
    return ordered


def cpu_snapshot():
    parts = pathlib.Path("/proc/stat").read_text(encoding="ascii").splitlines()[0].split()
    require(parts[0] == "cpu" and len(parts) >= 6, "cpu-metrics")
    numbers = [int(p) for p in parts[1:]]
    return (sum(numbers[:8]), numbers[4])


def time_metrics(path):
    text = private_bytes(path, 16384).decode("ascii", errors="strict")
    metrics = {}
    for label, key in [("User time (seconds)", "userSeconds"), ("System time (seconds)", "systemSeconds"),
                       ("Maximum resident set size (kbytes)", "maxRssKiB")]:
        matches = re.findall(r"(?m)^\s*" + re.escape(label) + r": (\d+(?:\.\d+)?)\s*$", text)
        require(len(matches) == 1, "time-metrics")
        metrics[key] = float(matches[0])
    return metrics


def leader_exited(proc):
    # WNOWAIT reserves the process/session leader PID until cleanup is proven. Never poll()
    # or wait() before checking/settling the exact owned session.
    observed = os.waitid(os.P_PID, proc.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    return observed is not None and observed.si_pid == proc.pid


def process_stat(pid):
    try:
        raw = (pathlib.Path("/proc") / str(pid) / "stat").read_bytes()
    except (FileNotFoundError, ProcessLookupError):
        return None
    split = raw.rfind(b") ")
    require(split >= 0, "process-custody")
    fields = raw[split + 2:].split()
    require(len(fields) >= 4, "process-custody")
    return fields[0].decode("ascii"), int(fields[2]), int(fields[3])


def session_members(session):
    # Only the exact independently reserved session is eligible. Other processes are never signaled.
    members = []
    for entry in pathlib.Path("/proc").iterdir():
        if not entry.name.isdecimal():
            continue
        pid = int(entry.name)
        observed = process_stat(pid)
        if observed is not None and observed[2] == session and observed[0] not in {"Z", "X"}:
            members.append(pid)
    return members


def verified_session(proc):
    require(proc.returncode is None and os.getsid(proc.pid) == proc.pid and
            os.getpgid(proc.pid) == proc.pid, "process-custody")
    return proc.pid


def signal_member(pid, session, sig):
    # A pidfd targets one process instance, not a possibly reused numeric PID. Recheck its
    # observed session after opening before sending a signal.
    try:
        fd = os.pidfd_open(pid, 0)
    except ProcessLookupError:
        return
    try:
        observed = process_stat(pid)
        if observed is None or observed[2] != session or observed[0] in {"Z", "X"}:
            return
        try:
            signal.pidfd_send_signal(fd, sig)
        except ProcessLookupError:
            pass
    finally:
        os.close(fd)


def settle_owned(proc):
    # The leader remains unreaped, reserving the exact session ID throughout this cleanup.
    # No arbitrary PGID or recycled PID is signaled. Detached descendants outside that
    # session are outside this proof; this diagnostic requires ephemeral-runner teardown.
    try:
        session = verified_session(proc)
        for sig in [signal.SIGTERM, signal.SIGKILL]:
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                members = session_members(session)
                if not members and leader_exited(proc):
                    proc.wait(timeout=1)
                    return
                for pid in members:
                    signal_member(pid, session, sig)
                time.sleep(0.1)
        raise CleanupRefusal("worker-cleanup-unverified")
    except CleanupRefusal:
        raise
    except Exception:
        raise CleanupRefusal("worker-cleanup-unverified") from None


def run_set(root, scratch, label, groups):
    jobs = []
    start = time.monotonic()
    cpu_before = cpu_snapshot()
    try:
        for name, expected, order in groups:
            require(not INTERRUPTED, "diagnostic-interrupted")
            owned = scratch / (label + "-" + name)
            owned.mkdir(mode=0o700)
            temp = owned / "tmp"
            temp.mkdir(mode=0o700)
            log = owned / "console"
            report = owned / "junit"
            metrics = owned / "time"
            argv = ["/usr/bin/time", "-v", "-o", str(metrics), "bun", "test", "--timeout", TEST_TIMEOUT,
                    "--reporter=junit", "--reporter-junit-suites=flat", "--reporter-outfile=" + str(report)]
            if order is not None:
                require(len(order) == len(expected) and set(order) == expected, "planned-inventory")
                argv.extend("./" + p for p in order)
            env = {**os.environ, "TMPDIR": str(temp)}
            with log.open("xb") as output:
                proc = subprocess.Popen(argv, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                        stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
            jobs.append((proc, expected, order, log, report, metrics, name))
            verified_session(proc)
        deadline = start + SUITE_TIMEOUT
        # All workers must actually exit. Polling never substitutes a partial result.
        while any(not leader_exited(proc) for proc, *_ in jobs):
            require(not INTERRUPTED, "diagnostic-interrupted")
            require(time.monotonic() < deadline, "diagnostic-timeout")
            for _, _, _, log, report, _, _ in jobs:
                require(log.stat().st_size <= MAX_LOG_BYTES and
                        (not report.exists() or report.stat().st_size <= MAX_REPORT_BYTES), "report-limit")
            time.sleep(0.1)
        require(not INTERRUPTED, "diagnostic-interrupted")
        wall = time.monotonic() - start
        cpu_after = cpu_snapshot()
        merged = collections.Counter()
        merged_counts = collections.Counter()
        observed_order = []
        details = []
        for proc, expected, order, log, report, metrics, name in jobs:
            session = verified_session(proc)
            require(not session_members(session), "worker-group-leaked")
            require(proc.wait(timeout=1) == 0, "test-process-red")
            identities, counts = parse_junit(root, report, expected)
            actual = parse_console(root, log, expected, counts)
            if order is not None:
                require(actual == order, "serial-order-drift")
            require(not (set(merged) & set(identities)), "identity-overlap")
            merged.update(identities)
            merged_counts.update(counts)
            observed_order.extend(actual)
            details.append({"group": name, "files": len(expected), "pass": counts["pass"],
                            "skip": counts["skip"], **time_metrics(metrics)})
        elapsed_ticks = cpu_after[0] - cpu_before[0]
        require(elapsed_ticks > 0 and cpu_after[1] >= cpu_before[1], "cpu-metrics")
        return {"wallSeconds": round(wall, 2), "iowaitPercent": round(100 * (cpu_after[1] - cpu_before[1]) / elapsed_ticks, 2),
                "identities": merged, "counts": merged_counts, "order": observed_order, "groups": details}
    finally:
        # SIGINT/SIGTERM only set a flag, so a second signal cannot interrupt cleanup.
        # Retain the leader's PID until each exact session is settled, even after it exited.
        cleanup_failed = False
        for proc, *_ in jobs:
            if proc.returncode is None:
                try:
                    settle_owned(proc)
                except CleanupRefusal:
                    cleanup_failed = True
        if cleanup_failed:
            raise CleanupRefusal("worker-cleanup-unverified")


def qualify_reporter(scratch):
    # First qualify the exact pinned reporter and explicit argument order on tiny synthetic
    # files, before spending a full suite. No project, provider, or manuscript code is loaded.
    root = scratch / "reporter-probe"
    root.mkdir(mode=0o700)
    fixture = ('import { describe, test, expect } from "bun:test";\n'
               'describe("synthetic outer", () => {\n'
               '  test("same label", () => expect(1).toBe(1));\n'
               '  test.skip("skipped label", () => {});\n'
               '});\n')
    order = ["z.test.ts", "a.test.ts"]
    expected_files = set(order)
    bare = ["z.test.ts:", "synthetic console line", "a.test.ts:"]
    grouped = ["::group::z.test.ts:", "synthetic console line", "::endgroup::",
               "::group::a.test.ts:", "::endgroup::"]
    require(console_order(root, bare, expected_files) == order and
            console_order(root, grouped, expected_files) == order, "console-parser-probe")
    for malformed in [
        ["z.test.ts:", "::group::a.test.ts:", "::endgroup::"],
        ["::group::z.test.ts:", "::group::a.test.ts:", "::endgroup::"],
        ["::group::z.test.ts:", "::endgroup::", "::group::a.test.ts:"],
        grouped + ["::endgroup::"],
        grouped + ["z.test.ts:"],
        grouped + ["::group::unknown.test.ts:", "::endgroup::"],
        grouped + ["::group:malformed"],
        bare + ["unknown.test.ts:"],
        bare + ["a.test.ts:"],
    ]:
        try:
            console_order(root, malformed, expected_files)
        except DiagnosticRefusal:
            continue
        raise DiagnosticRefusal("console-parser-probe")
    for name in order:
        (root / name).write_text(fixture, encoding="utf-8")
    probe = run_set(root, scratch, "probe", [("tiny", set(order), order)])
    expected = collections.Counter((file, line, label, outcome)
        for file in order for (line, label, outcome) in [
            (3, "synthetic outer > same label", "pass"),
            (4, "synthetic outer > skipped label", "skip")])
    require(probe["identities"] == expected and probe["counts"] == {"pass": 2, "skip": 2},
            "reporter-fixture-unqualified")


def identity_digest(identities):
    records = sorted((list(identity), count) for identity, count in identities.items())
    return hashlib.sha256(json.dumps(records, ensure_ascii=True, separators=(",", ":")).encode("ascii")).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--commit", required=True)
    parser.add_argument("--tree", required=True)
    args = parser.parse_args()
    root = pathlib.Path.cwd().resolve()
    require(HEX40.fullmatch(args.commit) and HEX40.fullmatch(args.tree), "source-identity")
    require(command(root, ["git", "rev-parse", "HEAD"]).decode().strip() == args.commit and
            command(root, ["git", "rev-parse", "HEAD^{tree}"]).decode().strip() == args.tree and
            not command(root, ["git", "status", "--porcelain", "--untracked-files=all"]), "source-identity")
    # This is a necessary host shape, not proof of admission. The coordinator must separately
    # admit an isolated ephemeral GitHub-hosted run with final teardown and no provider keys.
    require(os.environ.get("GITHUB_ACTIONS") == "true" and
            os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "ephemeral-runner-required")
    require(sys.platform.startswith("linux") and hasattr(os, "waitid") and hasattr(os, "WNOWAIT") and
            hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"), "process-custody-unqualified")
    require(command(root, ["bun", "--version"]).decode().strip() == BUN_VERSION, "bun-version")
    help_text = command(root, ["bun", "test", "--help"]).decode()
    require("--reporter-junit-suites" in help_text and "--reporter-outfile" in help_text and
            "--reporter" in help_text, "reporter-unqualified")
    expected = tracked_tests(root, args.commit)
    desktop = {p for p in expected if p.startswith("apps/desktop/tests/")}
    other = expected - desktop
    require(bool(desktop) and bool(other), "group-inventory")
    # Keep the real Verify scratch parent, with a private invocation and per-process subdirectories.
    parent = pathlib.Path.home() / ".open-book-studio" / "verify-tmp"
    require(not parent.is_symlink() and parent.resolve() == parent.absolute(), "scratch-custody")
    parent.mkdir(parents=True, exist_ok=True)
    require(not parent.is_symlink() and parent.resolve() == parent.absolute(), "scratch-custody")
    scratch = pathlib.Path(tempfile.mkdtemp(prefix="diagnostic-grouping-", dir=parent))
    cleanup_safe = True
    try:
        qualify_reporter(scratch)
        a1 = run_set(root, scratch, "A1", [("all", expected, None)])
        d_order = [p for p in a1["order"] if p in desktop]
        o_order = [p for p in a1["order"] if p in other]
        groups = [("desktop", desktop, d_order), ("other", other, o_order)]
        b1 = run_set(root, scratch, "B1", groups)
        b2 = run_set(root, scratch, "B2", groups)
        a2 = run_set(root, scratch, "A2", [("all", expected, None)])
        for result in [b1, b2, a2]:
            require(result["identities"] == a1["identities"] and result["counts"] == a1["counts"],
                    "identity-drift")
        require(a2["order"] == a1["order"], "serial-order-drift")
        require(command(root, ["git", "rev-parse", "HEAD"]).decode().strip() == args.commit and
                not command(root, ["git", "status", "--porcelain", "--untracked-files=all"]), "source-drift")
        baseline = min(a1["wallSeconds"], a2["wallSeconds"])
        grouped = max(b1["wallSeconds"], b2["wallSeconds"])
        receipt = {"commit": args.commit, "tree": args.tree, "bun": BUN_VERSION,
                   "diagnosticOnly": True, "mergeGateChanged": False, "monolithicCoverageRequired": True,
                   "files": len(expected), "desktopFiles": len(desktop), "otherFiles": len(other),
                   "pass": a1["counts"]["pass"], "skip": a1["counts"]["skip"],
                   "identitySha256": identity_digest(a1["identities"]),
                   "groupingCandidate": grouped <= 270 and grouped <= baseline * 0.9,
                   "runs": [{key: r[key] for key in ["wallSeconds", "iowaitPercent", "groups"]}
                            for r in [a1, b1, b2, a2]]}
    except CleanupRefusal:
        # No receipt, and never erase files that an unverified worker might still be using.
        # The mandatory isolated ephemeral runner teardown removes this private scratch.
        cleanup_safe = False
        raise
    finally:
        if cleanup_safe:
            shutil.rmtree(scratch)
    require(not INTERRUPTED, "diagnostic-interrupted")
    print(json.dumps(receipt, separators=(",", ":")))


def interrupted(_signum, _frame):
    global INTERRUPTED
    INTERRUPTED = True


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        main()
    except DiagnosticRefusal as error:
        # Refusal labels are internal fixed strings only. Do not emit arbitrary logs/errors.
        print(json.dumps({"diagnosticOnly": True, "groupingCandidate": False, "refused": str(error)}))
        raise SystemExit(1) from None
    except Exception:
        print('{"diagnosticOnly":true,"groupingCandidate":false,"refused":"unexpected-diagnostic-error"}')
        raise SystemExit(1) from None
