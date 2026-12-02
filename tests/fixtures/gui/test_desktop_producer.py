"""Run the sample's actual stdout child without a display or a 90-second wait."""
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import unittest


ROOT = Path(__file__).resolve().parents[3]
EXTRACT = """
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const sample = readFileSync('site/samples/gui.linux.mjs', 'utf8');
const start = sample.indexOf('const child = spawn(');
const end = sample.indexOf('const logDecoder', start);
if (start < 0 || end < 0) throw new Error('missing sample child boundary');
runInNewContext(sample.slice(start, end), {
    process: {pid: Number(process.argv[1])},
    spawn: (command, args) => console.log(JSON.stringify({command, args})),
});
"""

# Only the slow clock and parent identity are controlled. The embedded code
# still formats, prints and flushes every real record to the subprocess pipe.
CONTROLLED = """
import os, sys, time
source = sys.argv.pop(1)
mode = sys.argv.pop()
owner = os.getppid()
slept = 0
output = sys.stdout
class Output:
    flushes = 0
    def write(self, value):
        if mode == 'broken-pipe' and slept == 3:
            raise BrokenPipeError()
        return output.write(value)
    def flush(self):
        self.flushes += 1
        output.flush()
sys.stdout = Output()
def sleep(seconds):
    global slept
    assert seconds == 0.1, seconds
    slept += 1
    assert slept <= 905, 'producer outlived its parent'
    assert sys.stdout.flushes == slept, 'record was not explicitly flushed'
time.sleep = sleep
os.getppid = lambda: owner if mode in ['loss', 'broken-pipe'] and slept < 905 else owner + 1
try:
    exec(compile(source, '<sample producer>', 'exec'))
finally:
    sys.stdout = output
assert slept == (905 if mode == 'loss' else 0), slept
"""


class Producer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        extracted = subprocess.run(
            ["node", "--input-type=module", "-e", EXTRACT, str(os.getpid())],
            cwd=ROOT, check=True, capture_output=True, text=True, timeout=5)
        invocation = json.loads(extracted.stdout)
        if invocation["command"] != "/usr/bin/python3" or invocation["args"][:2] != ["-u", "-c"]:
            raise AssertionError(invocation)
        cls.args = invocation["args"]

    def child(self, controlled=None):
        args = self.args if controlled is None else [
            "-u", "-c", CONTROLLED, *self.args[2:], controlled]
        child = subprocess.Popen([sys.executable, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        # Also bound readline(): a live but silent producer must fail and be
        # reaped rather than preventing the test from reaching communicate().
        expiry = threading.Timer(5, child.kill)
        expiry.daemon = True
        expiry.start()
        def cleanup():
            expiry.cancel()
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
            expiry.join()
            for pipe in [child.stdout, child.stderr]:
                pipe.close()
            self.assertIsNotNone(child.returncode, "producer was not reaped")
        self.addCleanup(cleanup)
        return child

    def test_numbered_flushed_records_continue_past_900_until_parent_loss(self):
        child = self.child("loss")
        stdout, stderr = child.communicate(timeout=5)
        records = stdout.splitlines(keepends=True)
        self.assertEqual(len(records), 905)
        for i, record in enumerate(records):
            self.assertEqual(record, ("service stdout %d%s" % (i, os.linesep)).encode())
        self.assertEqual((child.returncode, stderr), (0, b""))

    def test_parent_lost_before_startup_emits_nothing(self):
        child = self.child("startup-loss")
        stdout, stderr = child.communicate(timeout=5)
        self.assertEqual(stdout, b"")
        self.assertEqual((child.returncode, stderr), (0, b""))

    def test_broken_pipe_stops_the_producer_cleanly(self):
        child = self.child("broken-pipe")
        stdout, stderr = child.communicate(timeout=5)
        self.assertEqual(stdout, "".join("service stdout %d%s" % (i, os.linesep)
                                       for i in range(3)).encode())
        self.assertEqual((child.returncode, stderr), (0, b""))

    def test_owner_can_terminate_and_reap_the_real_child(self):
        child = self.child()
        try:
            self.assertEqual(child.stdout.readline(), ("service stdout 0" + os.linesep).encode())
            self.assertEqual(child.stdout.readline(), ("service stdout 1" + os.linesep).encode())
            self.assertIsNone(child.poll())
        finally:
            child.terminate()
        _, stderr = child.communicate(timeout=5)
        self.assertIsNotNone(child.returncode)
        self.assertEqual(stderr, b"")

    @unittest.skipUnless(sys.platform == "linux", "sample uses Linux pipe error semantics")
    def test_closed_reader_stops_and_reaps_the_real_child(self):
        child = self.child()
        self.assertEqual(child.stdout.readline(), ("service stdout 0" + os.linesep).encode())
        child.stdout.close()
        child.wait(timeout=5)
        self.assertEqual((child.returncode, child.stderr.read()), (0, b""))


if __name__ == "__main__": unittest.main()
