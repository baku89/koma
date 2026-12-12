#!/usr/bin/env python3
"""Replay one intro frame's G-code on a height field and render it as a video.
usage: cutsim.py export.json file.nc frame out.mp4 [seconds]"""
import json
import math
import re
import subprocess
import textwrap
import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection
from matplotlib.colors import LightSource

export, nc, frame, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
LENGTH = float(sys.argv[5]) if len(sys.argv) > 5 else 45.0
FPS = 30
RAPID = 1500.0
RES = 0.2
HALF = 30.0

data = json.load(open(export))
P = data['params']
tool_r = P['tool_d'] / 2
floor_r = max(P['tool_d'], P['floor_d']) / 2
g = max(1, int(P['grow_frames']))
flat_at = {int(f['f']): f['flat'] for f in data['frames']}

n = int(round(60 / RES)) + 1
axis = np.arange(n) * RES  # mill X (rows) and mill Y (columns)


def field(f):
    """The shape Houdini draws after frame f (no valley / tilt in these frames)."""
    wx = axis[None, :] - HALF  # mill Y -> world X
    wz = axis[:, None] - HALF  # mill X -> world Z
    T = np.full((n, n), flat_at[f])
    for d in data['dimples']:
        grow = min(1.0, max(0.0, (f - d['frame'] + 1) / g))
        if grow <= 0:
            continue
        dist = np.maximum(np.hypot(wx - d['x'], wz - d['z']), floor_r)
        cy = d['flat'] - d['depth'] * grow + d['r']
        b = cy - np.sqrt(np.maximum(d['r'] ** 2 - dist ** 2, 0))
        T = np.where(dist < d['r'], np.minimum(T, b), T)
    return T


H = field(frame - 1)
before = H.copy()
target = field(frame)

k = int(math.ceil(tool_r / RES))
yy, xx = np.mgrid[-k:k + 1, -k:k + 1]
disk = np.hypot(xx, yy) * RES <= tool_r + 1e-9

# --- the tool's way: points (x, y, z, t, cutting, line index)
pts = []
pos = [None, None, 5.0]
feed = 300.0
t = 0.0
lines = [l.strip() for l in open(nc)]
for li, line in enumerate(lines):
    if line.startswith('(') or 'G28' in line or 'G91' in line:
        continue
    m = dict((a, float(v)) for a, v in re.findall(r'([XYZIJF])(-?\d+\.?\d*)', line))
    if 'F' in m:
        feed = m['F']
    kind = line[:2]
    if kind not in ('G0', 'G1', 'G2', 'G3') or not any(a in m for a in 'XYZ'):
        continue
    new = [m.get('X', pos[0]), m.get('Y', pos[1]), m.get('Z', pos[2])]
    if pos[0] is None:
        pos = new
        pts.append((pos[0], pos[1], pos[2], t, 0, li))
        continue
    rate = RAPID if kind == 'G0' else feed
    if kind in ('G2', 'G3'):
        cx, cy = pos[0] + m.get('I', 0), pos[1] + m.get('J', 0)
        r = math.hypot(m.get('I', 0), m.get('J', 0))
        t0 = math.atan2(pos[1] - cy, pos[0] - cx)
        t1 = math.atan2(new[1] - cy, new[0] - cx)
        sweep = (t0 - t1) % (2 * math.pi) if kind == 'G2' else (t1 - t0) % (2 * math.pi)
        sweep = sweep or 2 * math.pi
        steps = max(2, int(math.ceil(r * sweep / RES)))
        sign = -1 if kind == 'G2' else 1
        seg = [(cx + r * math.cos(t0 + sign * sweep * s / steps), cy + r * math.sin(t0 + sign * sweep * s / steps),
                pos[2] + (new[2] - pos[2]) * s / steps) for s in range(1, steps + 1)]
        length = math.hypot(r * sweep, new[2] - pos[2])
    else:
        length = math.dist(pos, new)
        steps = max(1, int(math.ceil(length / RES)))
        seg = [tuple(pos[i] + (new[i] - pos[i]) * s / steps for i in range(3)) for s in range(1, steps + 1)]
    dt = length / rate * 60
    for s, p in enumerate(seg, 1):
        pts.append((p[0], p[1], p[2], t + dt * s / steps, 0 if kind == 'G0' else 1, li))
    t += dt
    pos = new
pts = np.array(pts)
total = pts[-1, 3]
print(f'{len(pts)} points, {total / 60:.1f} min of moves')


def stamp(x, y, z):
    ix, iy = int(round(x / RES)), int(round(y / RES))
    x0, x1, y0, y1 = ix - k, ix + k + 1, iy - k, iy + k + 1
    cx0, cx1, cy0, cy1 = max(x0, 0), min(x1, n), max(y0, 0), min(y1, n)
    if cx0 >= cx1 or cy0 >= cy1:
        return
    sub = H[cx0:cx1, cy0:cy1]
    msk = disk[cx0 - x0:cx1 - x0, cy0 - y0:cy1 - y0]
    np.minimum(sub, np.where(msk, z, np.inf), out=sub)


# --- the picture
d2 = max((d for d in data['dimples'] if d['frame'] in (frame, frame - 1)), key=lambda d: d['frame'], default=None)
sec_y = (d2['x'] + HALF) if d2 else 30.0  # section along mill X through the dimple
sec_x = (d2['z'] + HALF) if d2 else 30.0
jy = int(round(sec_y / RES))
zmin, zmax = float(target.min()) - 0.5, float(before.max()) + 0.8

plt.rcParams.update({'font.family': 'Helvetica Neue', 'font.size': 11, 'text.color': '#ddd', 'axes.labelcolor': '#aaa',
                     'xtick.color': '#888', 'ytick.color': '#888', 'axes.edgecolor': '#555'})
fig = plt.figure(figsize=(12.8, 7.2), dpi=100, facecolor='#161616')
ax = fig.add_axes([0.05, 0.085, 0.46, 0.46 * 12.8 / 7.2])
sx = fig.add_axes([0.60, 0.56, 0.37, 0.30])
ax.set_facecolor('#161616')
sx.set_facecolor('#161616')
ls = LightSource(azdeg=315, altdeg=40)
cmap = plt.get_cmap('copper')


def shade():
    # rows = mill X, columns = mill Y -> picture x = mill X, y = mill Y
    return ls.shade(H.T, cmap=cmap, vmin=zmin, vmax=zmax, blend_mode='soft', vert_exag=6, dx=RES, dy=RES)


M = 9
img = ax.imshow(shade(), origin='lower', extent=(-RES / 2, 60 + RES / 2, -RES / 2, 60 + RES / 2), zorder=1)
ax.set_xlim(-M, 60 + M)
ax.set_ylim(-M, 60 + M)
ax.set_xlabel('mill X (mm)')
ax.set_ylabel('mill Y (mm)')
ax.plot([0, 60, 60, 0, 0], [0, 0, 60, 60, 0], color='#666', lw=0.8, zorder=2)
ax.axhline(sec_y, color='#6cf', lw=0.6, ls=(0, (4, 4)), alpha=0.6, zorder=2)
segs = np.stack([pts[:-1, :2], pts[1:, :2]], axis=1)
cutting = pts[1:, 4] > 0
ahead = LineCollection(segs[cutting][::2], colors='#ffffff', linewidths=0.3, alpha=0.10, zorder=3)
ax.add_collection(ahead)
done = LineCollection([], colors='#7fd4ff', linewidths=0.5, alpha=0.55, zorder=4)
ax.add_collection(done)
recent = LineCollection([], colors='#ffffff', linewidths=1.4, zorder=5)
ax.add_collection(recent)
tool = plt.Circle((0, 0), tool_r, fc='#ff5a4d55', ec='#ff5a4d', lw=1.4, zorder=6)
ax.add_patch(tool)
title = fig.text(0.05, 0.965, '', fontsize=15, color='#fff', va='top')
info = fig.text(0.60, 0.46, '', fontsize=12, va='top', linespacing=1.7, family='Menlo')
note = lines[1].strip('()') if len(lines) > 1 else ''
fig.text(0.60, 0.965, f'Section along mill X at Y {sec_y:.1f}', fontsize=12, color='#6cf', va='top')

sx.plot(axis, before[:, jy], color='#777', lw=1, label='before')
sx.plot(axis, target[:, jy], color='#6cf', lw=1, ls=(0, (3, 3)), label='target')
now_line, = sx.plot(axis, H[:, jy], color='#fff', lw=1.6, label='now')
tool_sec = plt.Rectangle((0, 0), tool_r * 2, 30, fc='#ff5a4d55', ec='#ff5a4d', lw=1.0, visible=False)
sx.add_patch(tool_sec)
if d2:
    sx.set_xlim(sec_x - d2['r'] - 6, sec_x + d2['r'] + 6)
    sx.set_ylim(float(target[:, jy].min()) - 0.8, float(before[:, jy].max()) + 1.6)
else:
    sx.set_xlim(0, 60)
    sx.set_ylim(zmin, zmax + 1)
sx.set_aspect('equal', adjustable='box')
sx.set_xlabel('mill X (mm)')
sx.set_ylabel('Z (mm)')
sx.legend(loc='lower left', bbox_to_anchor=(0, 1.0), frameon=False, fontsize=9, ncol=3, labelcolor='#bbb')
for a in (ax, sx):
    a.tick_params(length=3)

frames = int(LENGTH * FPS)
w, h = fig.canvas.get_width_height()
ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', f'{w}x{h}', '-r', str(FPS),
                       '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', out],
                      stdin=subprocess.PIPE)
speed = total / LENGTH
i = 0
HOLD = FPS * 2
for fr in range(frames + HOLD):
    tt = min(total, (fr + 1) * total / frames)
    j = int(np.searchsorted(pts[:, 3], tt, side='right'))
    for p in pts[i:j]:
        stamp(p[0], p[1], p[2])
    i = max(i, j)
    cur = pts[min(i, len(pts)) - 1]
    img.set_data(shade())
    c = cutting[:max(0, i - 1)]
    done.set_segments(segs[:max(0, i - 1)][c][::2])
    lo = max(0, i - 1 - 250)
    recent.set_segments(segs[lo:max(0, i - 1)][cutting[lo:max(0, i - 1)]])
    tool.center = (cur[0], cur[1])
    now_line.set_ydata(H[:, jy])
    near = abs(cur[1] - sec_y) <= tool_r
    tool_sec.set_visible(bool(near))
    if near:
        half = math.sqrt(max(0.0, tool_r ** 2 - (cur[1] - sec_y) ** 2))
        tool_sec.set_bounds(cur[0] - half, cur[2], half * 2, 30)
    left = float(np.maximum(H - target, 0).max())
    title.set_text(f'{frame}F  ·  {nc.split("/")[-1]}')
    info.set_text(
        f'time     {int(tt // 60):d}:{int(tt % 60):02d} / {int(total // 60):d}:{int(total % 60):02d}   (×{speed:.0f})\n'
        f'line     {int(cur[5]) + 1} / {len(lines)}\n'
        f'tool     X {cur[0]:6.2f}  Y {cur[1]:6.2f}  Z {cur[2]:7.3f}\n'
        f'{"cutting" if cur[4] else "rapid  "}  φ{tool_r * 2:g} flat end mill\n'
        f'left     {left:.2f} mm above the target (max)\n\n'
        + '\n'.join(textwrap.wrap(note, 46)))
    fig.canvas.draw()
    ff.stdin.write(fig.canvas.buffer_rgba().tobytes())
ff.stdin.close()
ff.wait()
gouge = float(np.maximum(target - H, 0).max())
print(f'wrote {out}: left {float(np.maximum(H - target, 0).max()):.3f} gouge {gouge:.3f}')
