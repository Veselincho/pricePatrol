#!/usr/bin/env python3
"""Derive VPNGate preflight smoke URLs from tracked products.

Writes up to 3 unique homepages (https://<host>/) to the output file:
hosts of active targets that need the proxy route, preferring targets
whose latest attempt errored, then targets set to Always. Products
that last ran fine (direct or via proxy) are not smoked — the monitor
itself is the real per-product test. Prints nothing; always exits 0
so callers can fall back to generic tunnel checks when there are no
relevant hosts or the data file is unreadable.
"""
import json
import sys
from urllib.parse import urlparse


def main() -> int:
    if len(sys.argv) != 3:
        return 0
    input_path, output_path = sys.argv[1], sys.argv[2]
    try:
        with open(input_path, encoding="utf-8") as f:
            state = json.load(f)
    except (OSError, ValueError, TypeError, AttributeError):
        state = {}

    targets = state.get("watchTargets") or []
    snapshots = state.get("snapshots") or []

    latest_by_target = {}
    for snap in snapshots:
        tid = snap.get("watchTargetId")
        if not tid:
            continue
        prev = latest_by_target.get(tid)
        if prev is None or str(snap.get("capturedAt", "")) > str(prev.get("capturedAt", "")):
            latest_by_target[tid] = snap

    def proxy_mode(target):
        mode = str(target.get("proxyMode") or "auto").strip().lower()
        return mode if mode in ("auto", "always", "never") else "auto"

    def is_error(target):
        latest = latest_by_target.get(target.get("id"))
        return target.get("lastStatus") == "error" or (latest or {}).get("status") == "error"

    ordered = []
    for want_error in (True, False):
        for target in targets:
            if target.get("active") is False:
                continue
            mode = proxy_mode(target)
            if mode == "never":
                continue
            if want_error:
                if not is_error(target):
                    continue
            elif mode != "always" or is_error(target):
                continue
            host = urlparse(str(target.get("productUrl") or "")).hostname
            if host and host not in ordered:
                ordered.append(host)

    with open(output_path, "w", encoding="utf-8") as f:
        for host in ordered[:3]:
            f.write(f"https://{host}/\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
