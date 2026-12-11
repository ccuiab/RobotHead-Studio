"""Unit checks for converter diagnostics and the PTY acceptance criteria."""
import os
import unittest
from unittest.mock import patch

import convert_cad_to_glb as cad
from check_virtual_serial import verify_stream


class SimplifierTests(unittest.TestCase):
    def test_missing_library(self):
        env = os.environ.copy()
        env.pop("MESHOPTIMIZER_LIBRARY", None)
        with patch.dict(os.environ, env, clear=True), patch.object(cad, "find_library", return_value=None), \
             patch.object(cad.Path, "is_file", return_value=False):
            cad.mesh_simplifier.cache_clear()
            with self.assertRaisesRegex(RuntimeError, "not found.*MESHOPTIMIZER_LIBRARY"):
                cad.mesh_simplifier()

    def test_unusable_library(self):
        with patch.dict(os.environ, {"MESHOPTIMIZER_LIBRARY": "/missing/meshoptimizer"}):
            cad.mesh_simplifier.cache_clear()
            for failure in (OSError("wrong architecture"), AttributeError("meshopt_simplify")):
                with self.subTest(failure=failure), patch.object(cad.ctypes, "CDLL", side_effect=failure):
                    with self.assertRaisesRegex(RuntimeError, "MESHOPTIMIZER_LIBRARY.*architecture") as raised:
                        cad.mesh_simplifier()
                    self.assertIs(raised.exception.__cause__, failure)
            with patch.object(cad.ctypes, "CDLL", return_value=object()):
                with self.assertRaisesRegex(RuntimeError, "exporting meshopt_simplify"):
                    cad.mesh_simplifier()


class StreamTests(unittest.TestCase):
    def setUp(self):
        self.frames = [(i * .04, f"F,{b}:0={90+i}") for i in range(51) for b in range(2)]
        self.reference = {"duration": 2000, "first": [s for _, s in self.frames[:2]],
                          "last": [s for _, s in self.frames[-2:]]}

    def test_cadence_and_endpoints(self):
        count, median, longest = verify_stream(self.frames, self.reference)
        self.assertEqual(count, 51)
        self.assertAlmostEqual(median, .04)
        self.assertAlmostEqual(longest, .04)

    def test_faults_are_detected(self):
        for label, frames in {
            "count": self.frames[:2] + self.frames[-2:],
            "first pose": self.frames[2:],
            "last pose": self.frames[:-2],
            "one missing board": self.frames[:4] + self.frames[5:],
            "stall with healthy median": self.frames[:20] + self.frames[26:],
            "wrong median": [(i*.06, s) for i, (_, s) in enumerate(self.frames)],
            "one board stalled": [((stamp+.13 if i == 29 else stamp), s)
                                   for i, (stamp, s) in enumerate(self.frames)],
        }.items():
            with self.subTest(label=label), self.assertRaises(AssertionError):
                verify_stream(frames, self.reference)


if __name__ == "__main__":
    unittest.main()
