# Cabinet reveal: homepage hero film

Eight-second, silent, 24 fps loop. The cut is a photographic composite, not a recording of an installation or an operating procedure. It uses no external runtime requests, text, third-party logos, sound, or telemetry. The site serves the prebuilt WebM (VP9) and MP4 (H.264) plus the WebP first frame.

## Source and motion

- `cabinet-plate.webp`: photographic concept recovered from frame 0 of the previously delivered cabinet film. The enclosing cabinet, wiring, rails, PLC bank and relay cases are photographic pixels from that plate.
- `door-face.webp`: original, independently generated frontal material photograph of an unbranded charcoal enclosure front, recessed latch and louvers. No reference photo or game asset was used.
- `render-reveal.py` projects the new face onto a leaf hinged on the photographed cabinet stile. As it passes edge-on, the visible material becomes the original inside face. The free edge has modeled depth, a contact shadow and directional reflections. Separate light envelopes are registered to the existing relay windows and PLC indicators, never flashing as a full screen. All transforms and emissions return continuously to the start.
- This is a visual concept. The timing and signals do not describe the behaviour of actual electrical equipment.

## Re-render offline

Python 3 with NumPy and Pillow, and FFmpeg with libx264 and libvpx-vp9. No application dependency or CI installation is required for playback. From the repository root:

```sh
python3 scripts/home-film/render-reveal.py --poster apps/web/public/images/engineering/hero-control-cinematic.webp
python3 scripts/home-film/verify-reveal.py apps/web/public/images/engineering
```

For a quick contact sheet without encoding, pass `--preview-only --board /tmp/cabinet-reveal.jpg`. The verifier inspects each actual encoded output: 192 decoded frames, no audio, duration, resolution, movement within the first second, a substantial change between two phases, and no discontinuity at the loop join. Bitstream checksums can vary with FFmpeg libraries and encoder versions.
