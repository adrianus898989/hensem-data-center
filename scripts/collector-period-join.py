"""Offline v1 join. Never contacts a service or writes an input file."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

PERIOD = ("taskId", "platform", "business", "periodKey")
WINDOW = ("zone", "start", "end")
METRICS = ("count", "amounts")
REASONS = {"auth", "timeout", "rate_limit", "network", "rejected", "missing_source",
           "no_receipt", "low_disk", "unknown"}
ID = r"[A-Za-z0-9][A-Za-z0-9._:-]{0,79}"
SENSITIVE = re.compile(r"[0-9]{6,}:[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]+\.|^WD[0-9]{14}", re.I)
STAMP = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))"
MAX_BYTES = 2 * 1024 * 1024


class Invalid(Exception):
    """Messages are constant labels and row numbers, never upstream text."""


def require(condition, code):
    if not condition:
        raise Invalid(code)


def fields(obj, names):
    require(isinstance(obj, dict) and obj.keys() == set(names), "unexpected_fields")


def identifier(value, pattern=ID):
    require(type(value) is str and re.fullmatch(pattern, value) and not SENSITIVE.search(value), "unsafe_alias")


def instant(value):
    require(type(value) is str and re.fullmatch(STAMP, value), "invalid_time")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise Invalid("invalid_time") from None


def metrics(data):
    n, amounts = data["count"], data["amounts"]
    require(n is None or type(n) is int and 0 <= n <= 2**53 - 1, "invalid_count")
    if amounts is None:
        return
    require(isinstance(amounts, dict) and len(amounts) <= 16, "invalid_amounts")
    for currency, amount in amounts.items():
        require(re.fullmatch(r"[A-Z]{3,8}", currency), "invalid_currency")
        require(amount is None or (type(amount) is str and
                re.fullmatch(r"(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,8})?", amount)), "invalid_amount")


def receipt(value, cutoff, m8=False):
    if value is None:
        return
    fields(value, ("status", "at", "reason", "proof") + (METRICS if m8 else ()))
    if m8:
        metrics(value)
    status, at, reason, proof = (value[k] for k in ("status", "at", "reason", "proof"))
    require(status in ("confirmed", "failed", "partial", "pending"), "invalid_status")
    if at is not None:
        require(instant(at) <= cutoff, "future_evidence")
    if proof is not None:
        identifier(proof)
    require(reason is None or (type(reason) is str and reason in REASONS), "invalid_reason")
    if status == "confirmed":
        require(at and proof and reason is None, "missing_confirmation")
    if status == "failed":
        require(at and reason, "missing_failure_evidence")


def snapshot(data, m8=False):
    fields(data, ("version", "asOf", "partial", "records"))
    require(type(data["version"]) is int and data["version"] == 1 and type(data["partial"]) is bool,
            "invalid_version_or_scope")
    cutoff = instant(data["asOf"])
    records = data["records"]
    require(isinstance(records, list) and len(records) <= 500, "invalid_snapshot_size")
    rows, periods, proofs = {}, {}, {}
    for i, row in enumerate(records, 1):
        try:
            fields(row, PERIOD + WINDOW + ("m8",) + (() if m8 else ("source", "group", "dueAt", "delivery")))
            identifier(row["taskId"], r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
            identifier(row["platform"], r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
            identifier(row["business"], r"[a-z][a-z0-9_]{0,47}")
            identifier(row["periodKey"])
            identifier(row["zone"], r"[A-Za-z][A-Za-z0-9_+/-]{0,63}")
            try:
                ZoneInfo(row["zone"])
            except (ZoneInfoNotFoundError, ValueError):
                raise Invalid("invalid_timezone") from None
            start, end = instant(row["start"]), instant(row["end"])
            require(start < end, "invalid_window")
            period = tuple(row[k] for k in PERIOD)
            window = (row["zone"], start, end)
            if m8:
                receipt(row["m8"], cutoff, m8=True)
                key = period
            else:
                require(row["m8"] is None, "collector_cannot_attest_m8")
                if row["source"] is not None:
                    fields(row["source"], METRICS)
                    metrics(row["source"])
                group, due, event = row["group"], row["dueAt"], row["delivery"]
                if group is None:
                    require(due is None and event is None, "no_group")
                else:
                    identifier(group, r"[a-zA-Z][a-zA-Z0-9_-]{0,47}")
                    if due is not None:
                        instant(due)
                    receipt(event, cutoff)
                    if event and event["status"] == "confirmed":
                        proof_key = period + (event["proof"],)
                        require(proofs.setdefault(proof_key, group) == group, "shared_group_proof")
                key = period + (group,)
            detail = (window, row.get("source"))
            require(periods.setdefault(period, detail) == detail, "conflicting_period")
            require(rows.setdefault(key, row) == row, "conflicting_record")
        except Invalid as exc:
            raise Invalid(f"{'m8' if m8 else 'source'}[{i}] {exc}") from None
    return cutoff, rows, periods


def join(source, evidence=None):
    cutoff, rows, periods = snapshot(source)
    receipts = {}
    partial = source["partial"]
    if evidence is not None:
        second, receipts, windows = snapshot(evidence, m8=True)
        cutoff = max(cutoff, second)
        partial = partial or evidence["partial"]
        for key, (window, _) in windows.items():
            require(key in periods and periods[key][0] == window, "unmatched_m8_period")
    result = [{**row, "m8": receipts.get(key[:-1], {}).get("m8")} for key, row in rows.items()]
    return {"version": 1, "partial": partial, "asOf": cutoff.isoformat().replace("+00:00", "Z"),
            "records": result}


def unique(pairs):
    value = dict(pairs)
    require(len(pairs) == len(value), "duplicate_json_field")
    return value


def read(path):
    # Refuse pipes, special files and final-component symlinks.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        require(stat.S_ISREG(os.fstat(fd).st_mode), "not_regular")
        raw = file.read(MAX_BYTES + 1)
    require(raw.strip() and len(raw) <= MAX_BYTES, "empty_or_oversize")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    require(isinstance(value, dict), "invalid_snapshot")
    return value


def write(path, value):
    # Atomic no-clobber publication, including when the output names an input.
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        out = Path(directory) / "joined.json"
        with out.open("x", encoding="utf-8") as stream:
            os.fchmod(stream.fileno(), 0o600)
            json.dump(value, stream, allow_nan=False, separators=(",", ":"))
            stream.write("\n")
        os.link(out, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--m8", type=Path, help="Independent trusted M8 export, scoped to the source periods")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        source = read(args.source)
        result = join(source, read(args.m8) if args.m8 else None)
        write(args.out, result)
    except Invalid as exc:
        print(f"Rejected: {exc}", file=sys.stderr)
        return 2
    except (OSError, ValueError, RecursionError):
        print("Rejected: invalid JSON, inaccessible file or output already exists", file=sys.stderr)
        return 2
    print(f"rows={len(result['records'])} exact_duplicates_removed={len(source['records']) - len(result['records'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
