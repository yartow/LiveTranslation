#!/usr/bin/env python3
"""Claude Code PreToolUse hook for the development folder (see docs/two-environments.md).

While the live server (port 3000) is running, it blocks tool calls that could disturb it.
When nothing listens on that port it allows everything. It guards against accidents; it is
not a security boundary. Exit code 2 = blocked, with the reason on stderr.
"""
import json
import re
import subprocess
import sys

LIVE_PORT = 3000
LIVE_DIR = "LiveTranslation-live"

COMMAND_RULES = [
    (re.escape(LIVE_DIR), "it touches the live folder"),
    (r"\b(pkill|killall)\b", "pkill/killall match by name and can hit the live server"),
    (r"(?<![\d.])%d(?!\d).*\bkill\b|\bkill\b.*(?<![\d.])%d(?!\d)" % (LIVE_PORT, LIVE_PORT),
     "it would kill something on the live port"),
    (r":%d/api/(stop|restart|mac)" % LIVE_PORT, "it controls the live server"),
    (r"\bPORT=['\"]?%d(?!\d)" % LIVE_PORT, "development runs on port 5002"),
    (r"\b(eval:asr|draft:asr)\b|scripts/(asr-eval|asr-draft|asr-replay)\b",
     "a second Whisper model would compete with the live one"),
    (r"install-launcher\.sh", "it replaces the CTT.AY app"),
    (r"\bosascript\b.*\bvolume\b", "microphone volume is shared with the live server"),
    (r"\b(shutdown|reboot)\b\s+(-\w|now)|\blaunchctl\b", "it affects the whole Mac"),
]


def run(args):
    return subprocess.run(args, capture_output=True, text=True, timeout=5).stdout.split()


def live_pids():
    """The live server's process ids and its children (the Whisper worker)."""
    pids = run(["/usr/sbin/lsof", "-nP", "-t", "-iTCP:%d" % LIVE_PORT, "-sTCP:LISTEN"])
    for pid in list(pids):
        pids += run(["/usr/bin/pgrep", "-P", pid])
    return set(pids)


def kill_problem(command, pids):
    """`kill` is allowed only for plain process ids (or %jobs) that are not the live server's."""
    for part in re.split(r"&&|\|\||[;|\n]", command):
        match = re.match(r"\s*(?:sudo\s+|xargs\s+(?:-\S+\s+)*)?(?:/bin/)?kill\b(.*)", part)
        if not match:
            continue
        targets = [t for t in match.group(1).split() if not re.match(r"-[A-Za-z0-9]+$|\d?>", t)]
        if not targets or any(not re.match(r"%\d+$|\d+$", t) for t in targets):
            return "use `kill <pid>` with a number you have checked; computed targets could be the live server"
        if pids.intersection(targets):
            return "that process id belongs to the live server"
    return None


def reason_to_block(tool, tool_input, pids):
    if tool in ("Edit", "Write", "NotebookEdit"):
        path = tool_input.get("file_path") or tool_input.get("notebook_path") or ""
        return "it edits the live folder" if "/%s/" % LIVE_DIR in path else None
    command = tool_input.get("command", "")
    for pattern, why in COMMAND_RULES:
        if re.search(pattern, command):
            return why
    return kill_problem(command, pids)


def main():
    event = json.load(sys.stdin)
    pids = live_pids()
    if not pids:
        return 0
    why = reason_to_block(event.get("tool_name", ""), event.get("tool_input") or {}, pids)
    if not why:
        return 0
    print(
        "Blocked: the live server is running on port %d and %s. Do not work around this. "
        "Tell the user; they can stop the live server (Settings > Advanced > Server) when it is safe."
        % (LIVE_PORT, why),
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    sys.exit(main())
