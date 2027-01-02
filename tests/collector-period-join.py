"""Run with python3 -ISB tests/collector-period-join.py."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/collector-period-join.py"
spec = importlib.util.spec_from_file_location("period_join", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

PERIOD = dict(taskId="ar", platform="TEST_A", business="deposit_created",
              periodKey="20270102-1500", zone="Asia/Kolkata",
              start="2027-01-02T14:30:00+05:30", end="2027-01-02T15:00:00+05:30")
SOURCE = dict(count=5, amounts={"INR": "625.25", "USD": None})
ACK = dict(status="confirmed", at="2027-01-02T09:36:05Z", proof="sent_01", reason=None)
ROW = dict(PERIOD, dueAt="2027-01-02T15:05:00+05:30", group="IN_A", source=SOURCE,
           m8=None, delivery=ACK)
DBROW = dict(PERIOD, m8=dict(ACK, proof="ack_01", **SOURCE))


def pack(*rows):
    return dict(version=1, asOf="2027-01-02T09:40:00Z", partial=False, records=deepcopy(list(rows)))


class PeriodTests(unittest.TestCase):
    def test_confirmations_are_independent(self):
        self.assertIsNone(mod.join(pack(ROW))["records"][0]["m8"])
        out = mod.join(pack(dict(ROW, delivery=None)), pack(DBROW))["records"][0]
        self.assertEqual(out["m8"], DBROW["m8"])
        self.assertIsNone(out["delivery"])
        with self.assertRaises(mod.Invalid):
            mod.join(pack(dict(ROW, m8=DBROW["m8"])))

    def test_duplicate_and_many_groups(self):
        b = dict(ROW, group="IN_B", delivery=dict(ACK, proof="sent_02"))
        src = pack(ROW, ROW, b)
        db = pack(DBROW, DBROW)
        db.update(asOf="2027-01-02T09:41:00Z", partial=True)
        output = mod.join(src, db)
        self.assertEqual(len(output["records"]), 2)
        self.assertTrue(output["partial"])
        self.assertEqual(output["asOf"], db["asOf"])
        for actual in output["records"]:
            self.assertEqual(actual["source"], SOURCE)
            self.assertEqual(actual["m8"], DBROW["m8"])
        self.assertIsNone(src["records"][0]["m8"])
        for conflict in (dict(b, delivery=ACK), dict(b, source=None), dict(b, end=ACK["at"]),
                         dict(ROW, delivery=None), dict(ROW, source=dict(SOURCE, count=9))):
            with self.assertRaises(mod.Invalid):
                mod.join(pack(ROW, conflict))
        with self.assertRaises(mod.Invalid):
            mod.join(src, pack(DBROW, dict(DBROW, m8=None)))

    def test_exact_period(self):
        for field, value in dict(taskId="newar", platform="TEST_B", business="deposit_completed",
                                 periodKey="20270102-1530", zone="UTC", start="2027-01-02T09:01:00Z",
                                 end="2027-01-02T09:31:00Z").items():
            with self.subTest(field=field), self.assertRaises(mod.Invalid):
                mod.join(pack(ROW), pack(dict(DBROW, **{field: value})))
        row = dict(DBROW, start="2027-01-02T09:00:00.000000Z")
        self.assertEqual(mod.join(pack(ROW), pack(row))["records"][0]["m8"], DBROW["m8"])

    def test_unknowns_zeros_and_failures(self):
        failure = dict(ACK, status="failed", proof=None, reason="timeout")
        unknown = dict(ROW, group=None, dueAt=None, source=None, delivery=None)
        zero = dict(ROW, source=dict(count=0, amounts={"USD": "0.00"}), delivery=failure)
        pending = dict(ROW, dueAt=None, delivery=dict(status="pending", reason=None, proof=None, at=None))
        partial = dict(DBROW, m8=dict(status="partial", at=None, proof=None, reason="no_receipt",
                                      count=None, amounts=None))
        for case in (unknown, zero, pending):
            actual = mod.join(pack(case), pack(partial))["records"][0]
            self.assertEqual(actual["m8"], partial["m8"])
            self.assertEqual(actual["delivery"], case["delivery"])
            self.assertEqual(actual["source"], case["source"])

    def test_decimal_and_count(self):
        for amount in (True, 0, 1.23, "-1", "+1", "1e6", "0.", ".10", "001", "1.123456789", "1"*21, "7\n"):
            with self.subTest(amount=amount), self.assertRaises(mod.Invalid):
                mod.join(pack(dict(ROW, source=dict(count=1, amounts={"INR": amount}))))
        for invalid in ({"count": True}, {"count": -1}, {"count": 2**53}, {"amounts": {"a": "2"}},
                        {"amounts": {f"AA{chr(65+i)}": "1" for i in range(17)}}):
            with self.assertRaises(mod.Invalid):
                mod.join(pack(ROW), pack(dict(DBROW, m8=dict(DBROW["m8"], **invalid))))
        amount = "12345678901234567890.12345678"
        row = dict(ROW, source=dict(count=1, amounts={"VND": amount}))
        self.assertEqual(mod.join(pack(row))["records"][0]["source"]["amounts"]["VND"], amount)

    def test_unverified_and_unsafe_data(self):
        for extra in (dict(proof=None), dict(at=None), dict(at="2027-01-02T09:40:01Z"),
                      dict(status="failed", reason=None), dict(status="failed", reason="raw error"),
                      dict(reason="timeout"), dict(status="sent"), dict(proof="123456:" + "x"*25),
                      dict(proof="WD20261204000645921048321d"), dict(text="raw")):
            with self.subTest(extra=extra), self.assertRaises(mod.Invalid):
                mod.join(pack(dict(ROW, delivery=dict(ACK, **extra))))
            with self.assertRaises(mod.Invalid):
                mod.join(pack(ROW), pack(dict(DBROW, m8=dict(DBROW["m8"], **extra))))
        for extra in (dict(group="-1234"), dict(group=None), dict(periodKey="../path"),
                      dict(platform="secret host"), dict(zone="X/Missing"),
                      dict(end=PERIOD["start"]), dict(end="2027-02-29T10:11:12Z"),
                      dict(end="2027-01-02T15:00:00"), dict(end="2027-01-02T15:00:00+16:00")):
            with self.assertRaises(mod.Invalid):
                mod.join(pack(dict(ROW, **extra)))

    def test_snapshot(self):
        self.assertEqual(mod.join(pack())["records"], [])
        for data in (dict(pack(), version=True), dict(pack(), extra=True), pack(*([ROW]*501))):
            with self.assertRaises(mod.Invalid):
                mod.join(data)
        with self.assertRaises(mod.Invalid):
            mod.join(dict(pack(ROW), asOf="2027-01-02T09:35:00Z"), pack(DBROW))

    def test_file_only_no_clobber(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            src, db, dest = (root / f"{name}.json" for name in ("src", "db", "out"))
            db.write_text(json.dumps(pack(DBROW)))
            def run():
                return subprocess.run([sys.executable, "-ISB", SCRIPT, src, "--m8", db, "--out", dest],
                                      capture_output=True, text=True)
            for content in ("", " ", '{"id":"DO_NOT_ECHO","id":0}', "{DO_NOT_ECHO", "X"*(2**21+1)):
                src.write_text(content)
                result = run()
                self.assertEqual(result.returncode, 2)
                self.assertNotIn("DO_NOT_ECHO", result.stderr)
                self.assertFalse(dest.exists())
            src.write_text(json.dumps(pack(ROW)))
            db.write_text("null")
            self.assertEqual(run().returncode, 2)
            self.assertFalse(dest.exists())
            db.write_text(json.dumps(pack(DBROW)))
            self.assertEqual(run().returncode, 0)
            self.assertEqual(json.loads(dest.read_text()), mod.join(pack(ROW), pack(DBROW)))
            self.assertEqual(dest.stat().st_mode & 0o777, 0o600)
            dest.write_text("preserve")
            self.assertEqual(run().returncode, 2)
            self.assertEqual(dest.read_text(), "preserve")
            self.assertEqual(json.loads(src.read_text()), pack(ROW))


if __name__ == "__main__":
    unittest.main()
