#!/usr/bin/env python3

import os
import pty
import re
import sys

DEBUG = os.environ.get("DEBUG_CODEX_SUMMARY") == "1"


def sanitize_output(raw_text: str) -> str:
    text = raw_text.replace("\r", "\n")
    text = re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", "", text)
    lines = [line.strip() for line in text.split("\n")]

    filtered = []
    for line in lines:
        if not line:
            continue
        if line.startswith("OpenAI Codex"):
            continue
        if line.startswith("Warning:"):
            continue
        if line.startswith("Skipping update check"):
            continue
        if line.startswith("Reading prompt from stdin"):
            continue
        if line.startswith("Reading additional input from stdin"):
            continue
        if line.startswith("workdir:"):
            continue
        if line.startswith("model:"):
            continue
        if line.startswith("provider:"):
            continue
        if line.startswith("approval:"):
            continue
        if line.startswith("sandbox:"):
            continue
        if line.startswith("reasoning"):
            continue
        if line.startswith("session id:"):
            continue
        if line == "user":
            continue
        if re.match(r"^20\d{2}-\d{2}-\d{2}T", line):
            continue
        if re.match(r"^-{4,}$", line):
            continue
        filtered.append(line)

    last_codex_index = -1
    for index, line in enumerate(filtered):
        if line == "codex":
            last_codex_index = index

    if last_codex_index >= 0:
        message_lines = []
        for line in filtered[last_codex_index + 1 :]:
            if line == "tokens used":
                break
            if re.match(r"^[\d,]+$", line):
                continue
            message_lines.append(line)
        return "\n".join(message_lines).strip()

    return ""


def main() -> int:
    prompt = sys.argv[1] if len(sys.argv) > 1 else sys.stdin.read()
    if not prompt.strip():
        if DEBUG:
            print("debug: empty prompt", file=sys.stderr)
        return 2

    argv = [
        "codex",
        "exec",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--color",
        "never",
        prompt,
    ]

    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(argv[0], argv)
        return 127

    chunks = bytearray()
    while True:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break

        if not chunk:
            break

        chunks.extend(chunk)

    _, status = os.waitpid(pid, 0)
    if DEBUG:
        print(f"debug: raw wait status={status}", file=sys.stderr)
    if status != 0:
        return os.waitstatus_to_exitcode(status)

    raw_output = chunks.decode("utf-8", "replace")
    if DEBUG:
        print(f"debug: raw output start\n{raw_output}\ndebug: raw output end", file=sys.stderr)

    summary = sanitize_output(raw_output)
    if not summary:
        if DEBUG:
            print("debug: summary extraction returned empty", file=sys.stderr)
        return 3

    sys.stdout.write(summary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
