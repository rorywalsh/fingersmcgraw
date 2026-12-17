#!/usr/bin/env python3
"""Run PianoPlayer's right-hand fingering on a monophonic note list.

Reads JSON from stdin:
  {"notes": [{"midi": 64, "duration": 0.25}, ...], "barNoteCounts": [...],
   "handSize": "M", "depth": 0}

Writes JSON to stdout:
  {"fingers": [1, 2, ...], "handSize": "M", "depth": ...}
"""

from __future__ import annotations

import json
import logging
import sys


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"error": f"invalid input: {exc}"}))
        return 1

    try:
        from pianoplayer.hand import Hand
        from pianoplayer.models import INote, keypos
    except Exception as exc:  # noqa: BLE001
        print(
            json.dumps(
                {
                    "error": (
                        "pianoplayer is not installed in this Python environment "
                        f"({exc}). Run: python3 -m venv .venv && "
                        ".venv/bin/pip install pianoplayer"
                    )
                }
            )
        )
        return 1

    # Keep stdout clean for the JSON result.
    logging.disable(logging.CRITICAL)

    notes = payload.get("notes") or []
    bar_counts = payload.get("barNoteCounts") or []
    hand_size = payload.get("handSize") or "M"
    depth = int(payload.get("depth") or 0)

    pitch_names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    seq = []
    time = 0.0
    measure = 1
    bar_index = 0
    bar_left = int(bar_counts[0]) if bar_counts else len(notes)

    for index, note in enumerate(notes):
        midi = int(note["midi"])
        # MusicXML/PianoPlayer durations are in quarter-note beats.
        duration = float(note.get("duration", 0.125)) * 4.0
        item = INote()
        item.noteID = index
        item.pitch = midi
        item.name = pitch_names[midi % 12]
        item.octave = midi // 12 - 1
        # Use the same keyboard x-position function as the MusicXML reader
        # (keypos_midi has a discontinuity at octave boundaries).
        item.x = keypos(item)
        item.time = time
        item.duration = duration
        item.isBlack = (midi % 12) in (1, 3, 6, 8, 10)
        item.measure = measure
        seq.append(item)
        time += duration

        if bar_counts:
            bar_left -= 1
            if bar_left <= 0:
                bar_index += 1
                bar_left = int(bar_counts[bar_index]) if bar_index < len(bar_counts) else len(notes)
                measure += 1

    hand = Hand(seq, side="right", size=hand_size)
    hand.verbose = False
    if depth:
        hand.autodepth = False
        hand.depth = depth
    hand.generate(0, 1000, None)

    fingers = [int(note.fingering) for note in seq]
    print(json.dumps({"fingers": fingers, "handSize": hand_size, "depth": depth}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
