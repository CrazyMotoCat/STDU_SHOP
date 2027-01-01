"""Check encoded scene change and loop wrap, not just container metadata, on both exports."""

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np


def probe(path):
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v",
            "-count_frames",
            "-show_entries",
            "stream=codec_name,width,height,avg_frame_rate,nb_read_frames:format=duration",
            "-of",
            "json",
            str(path),
        ]
    )
    return json.loads(out)


def measure(path):
    info = probe(path)
    streams = json.loads(
        subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "json",
                str(path),
            ]
        )
    )["streams"]
    assert [s["codec_type"] for s in streams] == ["video"]
    stream = info["streams"][0]
    assert (stream["width"], stream["height"]) == (1280, 720)
    assert stream["avg_frame_rate"] == "24/1" and int(stream["nb_read_frames"]) == 192
    assert abs(float(info["format"]["duration"]) - 8) < 0.03
    pixels = subprocess.check_output(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-i",
            str(path),
            "-vf",
            "scale=320:180",
            "-pix_fmt",
            "gray",
            "-f",
            "rawvideo",
            "-an",
            "pipe:1",
        ]
    )
    imgs = (
        np.frombuffer(pixels, dtype=np.uint8).reshape((192, 180, 320)).astype(np.int16)
    )
    d = np.abs(np.roll(imgs, -1, axis=0) - imgs)
    seam = d[-1].mean()
    assert seam <= np.percentile(d.mean(axis=(1, 2)), 95) * 1.6 + 0.1, (
        path,
        "seam jump",
    )
    area = (np.abs(imgs[50] - imgs[135]) > 15).mean()
    assert area > 0.12, (path, "scene is too static", area)
    assert np.abs(imgs[0] - imgs[24]).mean() > 3, (
        path,
        "no action in the first second",
    )
    return {
        "codec": stream["codec_name"],
        "size_bytes": path.stat().st_size,
        "duration_s": float(info["format"]["duration"]),
        "frames": 192,
        "resolution": "1280x720",
        "silent": True,
        "wrap_mean_luma_delta": round(float(seam), 3),
        "p95_step_mean_luma_delta": round(
            float(np.percentile(d.mean(axis=(1, 2)), 95)), 3
        ),
        "changed_area_two_phases_percent": round(float(area) * 100, 1),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(
        json.dumps(
            {
                f.name: measure(f)
                for f in [
                    args.directory / ("hero-control-film." + ext)
                    for ext in ["mp4", "webm"]
                ]
            },
            indent=2,
        )
    )
