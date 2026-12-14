"""Run with python3 -B tests/test_controller.py. No SDL device is opened."""

import json
import os
from pathlib import Path
import select
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "browser"))
import controller


def gamepad():
    sdl = Mock()
    sdl.SDL_NumJoysticks.return_value = 1
    sdl.SDL_JoystickGetDeviceInstanceID.return_value = 7
    sdl.SDL_GameControllerGetButton.return_value = 0
    sdl.SDL_GameControllerGetAxis.return_value = 0
    return sdl


class ControllerTest(unittest.TestCase):
    def test_focus_pipe(self):
        sdl = gamepad()
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        output = []

        # Each step asserts the requested timeout and the amount of SDL work
        # completed before the next focus change. No wall-clock race is needed.
        steps = iter([
            (None, 0, b"0"),
            (None, 0, b"1"),
            (0.012, 1, None),  # A normal active tick.
            (0.012, 2, b"10"),
            (None, 2, b"00"),
            (None, 2, b"1"),
            (0.012, 3, b"01"),  # Blur and focus in the same pipe read.
            (0.012, 4, b"0"),
            (None, 4, b""),  # EOF while hidden.
        ])

        def wait(read, write, errors, timeout):
            expected, ticks, command = next(steps)
            self.assertEqual(timeout, expected)
            self.assertEqual(sdl.SDL_GameControllerUpdate.call_count, ticks)
            if command is None:
                return [], [], []
            if ticks == 2:
                sdl.SDL_GameControllerGetButton.return_value = 1
            if command:
                os.write(writer, command)
            else:
                os.close(writer)
            return select.select(read, write, errors, 0)

        with (
            patch.object(controller, "load_sdl", return_value=sdl) as load,
            patch.object(controller, "select", select=wait),
            patch.object(controller, "time", monotonic=lambda: 1),
            patch.object(controller, "print", lambda line, **kw: output.append(json.loads(line))),
        ):
            controller.run(reader)

        load.assert_called_once()
        self.assertEqual(sdl.SDL_NumJoysticks.call_count, 3)
        self.assertEqual(len(output), 5)
        self.assertFalse(output[0][0][0])
        self.assertIsNone(output[1])
        self.assertTrue(output[2][0][0])
        self.assertIsNone(output[3])
        self.assertEqual(output[4], output[2])

    def test_standalone_does_not_read_stdin(self):
        sdl = gamepad()
        sdl.SDL_NumJoysticks.return_value = 0
        with (
            patch.object(controller, "load_sdl", return_value=sdl),
            patch.object(controller, "select") as poll,
            patch.object(controller, "time", sleep=Mock(side_effect=StopIteration), monotonic=lambda: 0) as clock,
            patch.object(controller, "print") as output,
            self.assertRaises(StopIteration),
        ):
            controller.run()
        poll.select.assert_not_called()
        output.assert_called_once_with("null", flush=True)
        clock.sleep.assert_called_once_with(0.1)


if __name__ == "__main__":
    unittest.main()
