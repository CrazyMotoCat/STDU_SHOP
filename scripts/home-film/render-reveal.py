"""Render the 8 s STDU hero reveal. Offline authoring only: Python, NumPy, Pillow and FFmpeg.
The native browser video player does not depend on these authoring tools. No audio or live equipment.
The cabinet plate and latch texture are original photographic concepts, not installation footage.
"""

from __future__ import annotations

import argparse
import contextlib
import math
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

SIZE = (1280, 720)
W, H = SIZE
FPS = 24
FRAMES = 192
LOCAL = Path(__file__).resolve().parent
OUT = LOCAL.parents[1] / "apps/web/public/images/engineering"
RES = Image.Resampling
TAU = math.tau


def photo(path):
    im = Image.open(path).convert("RGB")
    return ImageOps.fit(im, SIZE, method=RES.LANCZOS)


def smooth(v):
    v = max(0.0, min(1.0, v))
    return v * v * (3.0 - 2.0 * v)


def pulse(t, on, off, fade=0.45):
    return smooth((t - on) / fade) * (1.0 - smooth((t - off) / fade))


def u8(a):
    return np.uint8(np.clip(a, 0, 255))


def projected(phi):
    """Hinge-registered quadrilateral, front/back determined by signed projected area."""
    ang = math.radians(phi)
    z = 1.0 - 0.17 * math.sin(ang) - 0.09 * math.cos(ang)
    far_x = 640 + (-117 + 714 * math.cos(ang)) / z
    top = 350 + (39 - 350) / z
    bottom = 350 + (684 - 350) / z
    return np.array([[523, 39], [far_x, top], [far_x - 1, bottom], [522, 684]], float)


def coeffs(dst, src):
    m = []
    b = []
    for (x, y), (u, v) in zip(dst, src, strict=True):
        m.extend(
            [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        )
        b.extend([u, v])
    return np.linalg.solve(np.asarray(m), np.asarray(b))


def rect(w, h):
    return np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], float)


def insert(plate, texture, quad):
    """Map the photographic texture onto a real plane; retain the scene outside its silhouette."""
    x0 = max(0, int(np.floor(quad[:, 0].min())) - 2)
    y0 = max(0, int(np.floor(quad[:, 1].min())) - 2)
    x1 = min(W, int(np.ceil(quad[:, 0].max())) + 2)
    y1 = min(H, int(np.ceil(quad[:, 1].max())) + 2)
    if x1 <= x0 or y1 <= y0:
        return
    q = quad - np.array([x0, y0])
    if abs(q[1, 0] - q[0, 0]) < 0.8:
        return
    w, h = x1 - x0, y1 - y0
    im = texture.transform(
        (w, h), Image.Transform.PERSPECTIVE, coeffs(q, rect(*texture.size)), RES.BICUBIC
    )
    alpha = Image.new("L", (2 * w, 2 * h))
    ImageDraw.Draw(alpha).polygon([tuple(x) for x in (2 * q)], fill=255)
    alpha = alpha.resize((w, h), RES.LANCZOS)
    plate.paste(im, (x0, y0), alpha)


class Shot:
    def __init__(self, source, door):
        base = photo(source)
        self.x = np.arange(W, dtype=np.float32)[None, :]
        self.y = np.arange(H, dtype=np.float32)[:, None]
        # Extend only the featureless workshop behind the real door; preserve cabinet/hardware at x>=522.
        arr = np.array(base)
        replacement = base.crop((302, 0, 426, H)).resize((122, H), RES.BICUBIC)
        mask = np.clip((np.arange(122) - 2) / 12, 0, 1) * np.clip(
            (122 - np.arange(122)) / 5, 0, 1
        )
        arr[:, 402:524] = u8(
            arr[:, 402:524] * (1 - mask[None, :, None])
            + np.array(replacement) * mask[None, :, None]
        )
        self.base = arr
        # The narrow real return/inside surface remains visible beyond the edge-on angle.
        padded = Image.fromarray(
            np.pad(np.array(base), ((180, 180), (0, 0), (0, 0)), mode="edge")
        )
        self.back = padded.transform(
            (512, 640),
            Image.Transform.PERSPECTIVE,
            coeffs(rect(512, 640), projected(95) + np.array([0, 180])),
            RES.BICUBIC,
        )
        tx = Image.open(door).convert("RGB")
        self.surface = np.array(
            ImageOps.fit(tx, (640, 640), method=RES.LANCZOS), dtype=np.float32
        )
        self.tx = np.linspace(0, 1, 640, dtype=np.float32)[None, :]
        self.ty = np.linspace(0, 1, 640, dtype=np.float32)[:, None]
        self.edge = base.crop((1188, 0, 1203, H)).resize((32, 512), RES.LANCZOS)
        # Work in small, anchored local crops for lower memory and emissive preservation.
        self.relay_xy = [(875, 386), (904, 386), (934, 386)]
        self.relays = []
        self.banks = []
        for cx, cy in self.relay_xy:
            box = (cx - 36, cy - 37, cx + 37, cy + 38)
            a = self.base[box[1] : box[3], box[0] : box[2]].astype(np.float32)
            x = np.arange(a.shape[1], dtype=np.float32)[None, :] + box[0] - cx
            y = np.arange(a.shape[0], dtype=np.float32)[:, None] + box[1] - cy
            warm = np.clip((a[:, :, 0] - a[:, :, 2] - 8) / 72, 0, 1) * np.exp(
                -0.5 * ((x / 11) ** 2 + (y / 13) ** 2)
            )
            grey = (a[:, :, 0] * 0.23 + a[:, :, 1] * 0.59 + a[:, :, 2] * 0.18) * 0.58
            self.base[box[1] : box[3], box[0] : box[2]] = u8(
                a * (1 - warm[:, :, None])
                + np.stack([grey * 0.94, grey, grey * 1.04], axis=2) * warm[:, :, None]
            )
            core = np.exp(-0.5 * ((x / 5.2) ** 2 + (y / 5.8) ** 2))
            halo = np.exp(-0.5 * ((x / 10.8) ** 2 + (y / 10.3) ** 2))
            bounce = np.exp(-0.5 * ((x / 22) ** 2 + (y / 19) ** 2))
            tint = (
                core[:, :, None] * [126, 85, 36]
                + halo[:, :, None] * [37, 19, 3]
                + bounce[:, :, None] * [16, 6, 1]
                + warm[:, :, None] * [82, 48, 8]
            )
            self.relays.append((box, tint.astype(np.float32)))
        # Retain exact factory LED loci: derive an orange emitter mask in the PLC bank from the plate.
        for x0, x1, y0, y1 in [
            (881, 914, 112, 160),
            (922, 971, 95, 141),
            (970, 1019, 82, 126),
            (1018, 1075, 72, 115),
        ]:
            region = self.base[y0:y1, x0:x1].astype(np.float32)
            hot = np.clip((region[:, :, 0] - region[:, :, 2] - 6) / 54, 0, 1) * np.clip(
                (region[:, :, 0] - 115) / 75, 0, 1
            )
            glow = (
                np.asarray(
                    Image.fromarray(u8(hot * 255)).filter(
                        ImageFilter.GaussianBlur(2.4)
                    ),
                    dtype=np.float32,
                )
                / 255
            )
            self.base[y0:y1, x0:x1] = u8(region * (1 - 0.46 * hot[:, :, None]))
            self.banks.append(
                (
                    (x0, y0, x1, y1),
                    (
                        hot[:, :, None] * [113, 77, 18]
                        + glow[:, :, None] * [76, 51, 13]
                    ).astype(np.float32),
                )
            )
        self.mask_inside = (
            np.clip((self.x - 524) / 56, 0, 1) * np.clip((1210 - self.x) / 60, 0, 1)
        ).astype(np.float32)

    def frame(self, n):
        t = (n % FRAMES) / FPS
        angle = TAU * (t + 1.85) / 8
        opening = smooth(0.5 - 0.5 * math.cos(angle))
        phi = 54.0 + 41.0 * opening
        q = projected(phi)
        edge_x = q[1, 0]
        # Interior is lit by a real-looking soft source uncovered by the moving leaf.
        # The leaf casts a narrow soft shadow on the occupied side, independent of global exposure.
        interior = 0.87 + 0.13 * opening
        mod = 1.0 - self.mask_inside * (1.0 - interior)
        if edge_x > 523:
            shadow = np.exp(
                -0.5 * ((self.x - edge_x - 6) / (12 + 15 * (1 - opening))) ** 2
            ).astype(np.float32)
            mod = mod - 0.29 * shadow * self.mask_inside
        f = self.base.astype(np.float32) * mod[:, :, None]
        for j, (box, tint) in enumerate(self.relays):
            x0, y0, x1, y1 = box
            value = 0.12 + 0.88 * pulse(t, 1.08 + j * 0.47, 5.63 + j * 0.39, 0.34)
            f[y0:y1, x0:x1] += value * tint
        for j, (box, tint) in enumerate(self.banks):
            x0, y0, x1, y1 = box
            value = 0.23 + 0.77 * pulse(t, 1.15 + j * 0.36, 5.34 + j * 0.34, 0.40)
            f[y0:y1, x0:x1] += value * tint
        # A soft source reflected by real metallic pixels of the DIN rail, not a graphics overlay.
        metal = np.exp(-0.5 * ((self.y - (492 - 0.010 * (self.x - 640))) / 9.0) ** 2)
        glint = (
            np.exp(-0.5 * ((self.x - (695 + 390 * opening)) / 72.0) ** 2)
            * metal
            * self.mask_inside
        )
        f += glint[:, :, None] * np.array([16, 21, 20], np.float32)
        plate = Image.fromarray(u8(f))
        dx = 5.0 + 4.4 * math.sin(math.radians(phi))
        side = q[[1, 1, 2, 2]].copy()
        side[1, 0] += dx
        side[2, 0] += dx
        side[1, 1] += 1
        side[2, 1] -= 1
        if edge_x > 523:
            # Solid bevel lit along its grazing edge; modeled depth (not an outline).
            insert(plate, self.edge, side)
            pos = -0.20 + 1.50 * opening
            ripple = np.exp(
                -0.5 * ((self.tx - (pos + 0.08 * (self.ty - 0.5))) / 0.14) ** 2
            )
            soft = np.exp(
                -0.5 * ((self.tx - (pos + 0.12 + 0.06 * self.ty)) / 0.30) ** 2
            )
            tex = (
                self.surface * (0.78 + 0.14 * opening + 0.11 * soft[:, :, None])
                + ripple[:, :, None] * [16, 22, 22]
                + soft[:, :, None] * [4, 6, 6]
            )
            tex = Image.fromarray(u8(tex))
            if edge_x - 523 < 90:
                tex = tex.resize((max(24, int(edge_x - 523) * 2), 640), RES.LANCZOS)
            insert(plate, tex, q)
        else:
            insert(plate, self.back, q)
            insert(plate, self.edge, side)
        # Slow off-axis dolly after the reveal; the cabinet stays readable behind the site copy.
        # All components, the camera phase and the hinge are periodic.
        zoom = 1.018 + 0.056 * opening
        inv = 1 / zoom
        x = (W - W * inv) * 0.66 + 3.4 * math.sin(angle)
        y = (H - H * inv) * 0.46 + 1.6 * math.sin(angle)
        return plate.transform(
            SIZE, Image.Transform.AFFINE, (inv, 0, x, 0, inv, y), RES.BICUBIC
        )


def encode(shot, out):
    out.mkdir(parents=True, exist_ok=True)
    # One shared raw input/two video outputs. Both files are silent and self-hosted.
    ff = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "3",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        "1280x720",
        "-r",
        str(FPS),
        "-i",
        "pipe:0",
        "-filter_complex_threads",
        "2",
        "-filter_complex",
        "[0:v]format=yuv420p,split[a][b]",
        "-map",
        "[a]",
        "-an",
        "-c:v",
        "libx264",
        "-threads",
        "3",
        "-preset",
        "medium",
        "-crf",
        "24",
        "-movflags",
        "+faststart",
        str(out / "hero-control-film.mp4"),
        "-map",
        "[b]",
        "-an",
        "-c:v",
        "libvpx-vp9",
        "-threads",
        "3",
        "-row-mt",
        "1",
        "-deadline",
        "good",
        "-cpu-used",
        "4",
        "-b:v",
        "0",
        "-crf",
        "34",
        str(out / "hero-control-film.webm"),
    ]
    proc = subprocess.Popen(ff, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for i in range(FRAMES):
            proc.stdin.write(shot.frame(i).tobytes())
        proc.stdin.close()
        if proc.wait():
            raise RuntimeError("FFmpeg failed")
    except BaseException:
        with contextlib.suppress(BrokenPipeError):
            proc.stdin.close()
        if proc.poll() is None:
            proc.kill()
        proc.wait()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plate", type=Path, default=LOCAL / "cabinet-plate.webp")
    parser.add_argument("--door", type=Path, default=LOCAL / "door-face.webp")
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--board", type=Path)
    parser.add_argument("--poster", type=Path)
    parser.add_argument("--preview-only", action="store_true")
    a = parser.parse_args()
    shot = Shot(a.plate, a.door)
    if a.poster:
        a.poster.parent.mkdir(parents=True, exist_ok=True)
        shot.frame(0).save(a.poster, quality=90, method=6)
    if a.board:
        keys = [0, 24, 48, 80, 112, 145]
        board = Image.new("RGB", (1440, 540))
        for k, n in enumerate(keys):
            # Three columns by two rows, preserving 16:9 thumbnails.
            img = shot.frame(n).resize((480, 270), RES.LANCZOS)
            board.paste(img, ((k % 3) * 480, (k // 3) * 270))
        board.save(a.board)
    if not a.preview_only:
        encode(shot, a.out)


if __name__ == "__main__":
    main()
