#!/usr/bin/env python3
"""
Per-frame G-code for the addsub intro (Houdini /obj/261210_intro): each frame cuts only the
difference from the frame before, with a flat end mill.

  frame's file = (1) one zigzag pass that lowers the flat face to that frame's level
                 (2) for a dimple that grows at that frame, spirals from its rim inwards, then
                     straight strokes through its centre that clean the wall

A dimple is a sphere with a flat floor. The tool never cuts into the sphere: its bottom rim
follows the sphere, so the tool centre at radius p from the dimple's axis sits at the height
of the sphere at p + tool radius. It goes down in layers of at most `--stepdown`, always on a
spiral (no straight plunge into material). The spirals leave small steps on the wall; the
radial strokes after them (full-size dimples only) take those off.

Mill work coordinates (G54), the same as the Fusion files of this project:
  origin = a top corner of the uncut 60 mm block, Z0 = the uncut top face, Z negative down
  mill X = world Z + 30, mill Y = world X + 30 (world = Houdini, origin at the block's centre)

Input: the JSON exported from Houdini (flat level per frame, dimples). Output: one .nc per
frame that cuts, named <koma frame>_<name>.nc (koma frame = Houdini frame - 1), and a
summary on stdout. `--check` replays every file on a height field and compares it with the
shape Houdini draws.
"""
import argparse
import json
import math
import os

HALF = 30.0  # half the block, mm


def bowl(d, dimple, grow, floor_r):
    """Height of a dimple's surface at distance d from its axis (inf outside the sphere)."""
    r = dimple['r']
    d = max(d, floor_r)
    if d >= r:
        return math.inf
    cy = dimple['flat'] - dimple['depth'] * grow + r
    return cy - math.sqrt(r * r - d * d)


class Writer:
    def __init__(self, feed, plunge, clear):
        self.lines = []
        self.feed, self.plunge, self.clear = feed, plunge, clear
        self.pos = None
        self.length = 0.0
        self.seconds = 0.0

    def raw(self, s):
        self.lines.append(s)

    def _move(self, x, y, z, feed):
        if self.pos is not None:
            d = math.dist(self.pos, (x, y, z))
            self.length += d
            self.seconds += d / feed * 60
        self.pos = (x, y, z)

    def rapid_to(self, x, y):
        """Lift to the clearance height, go over (x, y)."""
        z = self.clear
        if self.pos is not None:
            self.lines.append(f'G0 Z{z:.3f}')
            self._move(self.pos[0], self.pos[1], z, 1500)
        self.lines.append(f'G0 X{x:.3f} Y{y:.3f}')
        self._move(x, y, z, 1500)

    def down(self, z):
        x, y, _ = self.pos
        self.lines.append(f'G1 Z{z:.3f} F{self.plunge:g}')
        self._move(x, y, z, self.plunge)
        self.lines.append(f'F{self.feed:g}')

    def cut(self, x, y, z):
        self.lines.append(f'G1 X{x:.3f} Y{y:.3f} Z{z:.3f}')
        self._move(x, y, z, self.feed)


def to_mill(wx, wz):
    return wz + HALF, wx + HALF


def flat_pass(w, z, tool_r, stepover):
    """Zigzag along mill Y (world X, the horizontal of the picture), stepping in mill X."""
    n = math.ceil((2 * HALF - 2 * tool_r + 2) / stepover) + 1
    first = tool_r - 1
    xs = [first + i * (2 * HALF - 2 * first) / (n - 1) for i in range(n)]
    lo, hi = -tool_r - 1, 2 * HALF + tool_r + 1
    w.rapid_to(xs[0], lo)
    w.down(z)
    for i, x in enumerate(xs):
        a, b = (lo, hi) if i % 2 == 0 else (hi, lo)
        if i:
            w.cut(x, a, z)
        w.cut(x, b, z)


def spiral(w, cx, cy, zfun, p_from, p_to, pitch, drop):
    """
    Spiral inwards from radius p_from to p_to around (cx, cy), tool height zfun(p). The
    radius shrinks by at most `pitch` per turn, and by less where the tool height falls
    steeply, so that it descends at most `drop` per turn. Ends with a full circle.
    """
    h = 0.01
    p, th = p_from, 0.0
    w.rapid_to(cx + p, cy)
    w.down(zfun(p))
    while p > p_to + 1e-6:
        slope = abs(zfun(p) - zfun(max(p_to, p - h))) / h
        per_turn = min(pitch, drop / slope) if slope > 1e-6 else pitch
        per_turn = max(per_turn, 0.03)
        dth = min(math.radians(12), 0.35 / max(p, 0.2))
        p = max(p_to, p - per_turn * dth / (2 * math.pi))
        th += dth
        w.cut(cx + p * math.cos(th), cy + p * math.sin(th), zfun(p))
    n = 24
    for i in range(1, n + 1):
        a = th + 2 * math.pi * i / n
        w.cut(cx + p * math.cos(a), cy + p * math.sin(a), zfun(p))


def radial_finish(w, cx, cy, zfun, p_max, tool_r, scallop):
    """
    Clean the spiral's steps off the wall: straight strokes from the rim, down through the
    centre and up to the opposite rim, turning a little at each rim. Along a stroke the tool
    height follows the sphere exactly; what is left is a ridge between neighbouring strokes,
    highest at the rim, and the number of strokes keeps it under `scallop`.
    """
    h = 0.01
    slope = max(abs(zfun(p) - zfun(p - h)) / h for p in [h + i * (p_max - h) / 200 for i in range(201)])
    D = p_max + tool_r
    beta = math.sqrt(2 * scallop / max(1e-6, slope * D * (D / tool_r - 1)))
    rays = max(12, 2 * math.ceil(math.pi / beta / 2) * 2 // 2)
    rays += rays % 2
    step = 0.2
    n = max(2, math.ceil(2 * p_max / step))
    w.rapid_to(cx + p_max, cy)
    w.down(zfun(p_max))
    for i in range(rays // 2):
        a = 2 * math.pi * i / rays
        ux, uy = math.cos(a), math.sin(a)
        sign = 1 if i % 2 == 0 else -1
        for j in range(n + 1):
            s = sign * (p_max - 2 * p_max * j / n)
            w.cut(cx + s * ux, cy + s * uy, zfun(abs(s)))
    return rays


def dimple_cut(w, dimple, grow_prev, grow, flat, tool_r, floor_r, stepdown, scallop):
    cx, cy = to_mill(dimple['x'], dimple['z'])
    p_floor = max(0.0, floor_r - tool_r)

    def target(p):
        return min(flat, bowl(p + tool_r, dimple, grow, floor_r))

    def stock(p):
        return min(flat, bowl(p + tool_r, dimple, grow_prev, floor_r)) if grow_prev > 0 else flat

    # Outermost radius at which the tool still cuts below the flat.
    p_max = dimple['r']
    while p_max > p_floor and target(p_max) >= flat - 1e-4:
        p_max -= 0.01
    if p_max <= p_floor:
        return 0
    p_max += 0.01
    deepest = max(stock(p) - target(p) for p in [p_floor + i * (p_max - p_floor) / 200 for i in range(201)])
    layers = max(1, math.ceil(deepest / stepdown - 1e-6))
    for k in range(1, layers + 1):
        last = k == layers

        def z(p, k=k, last=last):
            return target(p) if last else max(target(p), stock(p) - k * stepdown)

        def z_before(p, k=k):
            return max(target(p), stock(p) - (k - 1) * stepdown)

        start = p_max
        if not last:
            # Skip the outer part this layer does not cut (already at the target).
            while start > p_floor + 0.3 and z(start - 0.3) >= z_before(start - 0.3) - 1e-3:
                start -= 0.05
        spiral(w, cx, cy, z, start, p_floor, pitch=2.0 if not last else 1.2, drop=0.25)
    rays = radial_finish(w, cx, cy, target, p_max, tool_r, scallop) if scallop else 0
    return layers, rays


def generate(data, args):
    P = data['params']
    tool_r = P['tool_d'] / 2
    floor_r = max(P['tool_d'], P['floor_d']) / 2
    g = max(1, int(P['grow_frames']))
    flat_at = {int(f['f']): f['flat'] for f in data['frames']}
    out = []
    for f in range(args.first, args.last + 1):
        flat, prev = flat_at[f], flat_at.get(f - 1, 0.0)
        w = Writer(args.feed, args.plunge, args.clear)
        notes = []
        if flat < prev - 1e-5:
            flat_pass(w, flat, tool_r, args.stepover)
            notes.append(f'flat {prev:.3f} -> {flat:.3f}')
        for i, d in enumerate(data['dimples']):
            grow = min(1.0, max(0.0, (f - d['frame'] + 1) / g))
            grow_prev = min(1.0, max(0.0, (f - d['frame']) / g))
            if grow <= grow_prev:
                continue
            full = grow >= 1
            cut = dimple_cut(w, d, grow_prev, grow, flat, tool_r, floor_r, args.stepdown,
                             args.scallop if full else 0)
            layers, rays = cut if cut else (0, 0)
            if layers:
                notes.append(f'dimple {i} d{d["r"] * 2:.1f} at world ({d["x"]:.1f}, {d["z"]:.1f}) '
                             f'{"full" if full else f"{grow:.0%}"} in {layers} spiral layer(s)'
                             + (f' + {rays} radial strokes' if rays else ''))
        if not w.lines:
            continue
        koma = f - 1
        head = [
            f'({args.name} koma frame {koma} / Houdini frame {f})',
            f'({"; ".join(notes)})',
            f'(T1 D={P["tool_d"]:g} CR=0 flat end mill)',
            '(G54: origin = top corner of the uncut 60 mm block, Z0 = uncut top face)',
            '(mill X = world Z + 30, mill Y = world X + 30)',
            'G90 G94', 'G17', 'G21',
            'G28 G91 Z0', 'G90',
            'T1', f'S{args.spindle:g} M3', 'G54', 'M8',
        ]
        tail = [f'G0 Z{args.clear:.3f}', 'M9', 'G28 G91 Z0', 'G90', 'M5', 'M30']
        name = f'{koma:04d}_{args.name}.nc'
        out.append(dict(frame=f, koma=koma, name=name, lines=head + w.lines + tail,
                        seconds=w.seconds, length=w.length, notes=notes))
    return out


# ---------------------------------------------------------------------------------------
# Check: replay the files on a height field


def check(data, files, args):
    import re

    import numpy as np

    P = data['params']
    tool_r = P['tool_d'] / 2
    floor_r = max(P['tool_d'], P['floor_d']) / 2
    g = max(1, int(P['grow_frames']))
    flat_at = {int(f['f']): f['flat'] for f in data['frames']}
    res = 0.1
    n = int(2 * HALF / res) + 1
    axis = np.arange(n) * res  # mill coordinate of a cell
    H = np.zeros((n, n))  # [ix (mill X), iy (mill Y)]
    k = int(math.ceil(tool_r / res))
    oy, ox = np.mgrid[-k:k + 1, -k:k + 1]
    disk = (ox * ox + oy * oy) * res * res <= tool_r * tool_r
    report = dict(max_doc=0.0, max_doc_at=None, gouge=0.0, gouge_at=None, left=0.0, left_at=None,
                  max_ramp=0.0, plunge_into_stock=0.0)

    def stamp(x, y, z, cutting, where):
        ix, iy = int(round(x / res)), int(round(y / res))
        x0, x1, y0, y1 = ix - k, ix + k + 1, iy - k, iy + k + 1
        cx0, cx1, cy0, cy1 = max(x0, 0), min(x1, n), max(y0, 0), min(y1, n)
        if cx0 >= cx1 or cy0 >= cy1:
            return 0.0
        sub = H[cx0:cx1, cy0:cy1]
        m = disk[cx0 - x0:cx1 - x0, cy0 - y0:cy1 - y0]
        if not m.any():
            return 0.0
        doc = float((sub[m] - z).max())
        if doc > report['max_doc']:
            report['max_doc'], report['max_doc_at'] = doc, where
        np.minimum(sub, np.where(m, z, np.inf), out=sub)
        return doc

    def target_field(f):
        wx = axis[None, :] - HALF  # mill Y -> world X
        wz = axis[:, None] - HALF  # mill X -> world Z
        T = np.full((n, n), flat_at[f])
        for d in data['dimples']:
            grow = min(1.0, max(0.0, (f - d['frame'] + 1) / g))
            if grow <= 0:
                continue
            dist = np.maximum(np.hypot(wx - d['x'], wz - d['z']), floor_r)
            inside = dist < d['r']
            cy = d['flat'] - d['depth'] * grow + d['r']
            b = cy - np.sqrt(np.maximum(d['r'] ** 2 - dist ** 2, 0))
            T = np.where(inside, np.minimum(T, b), T)
        return T

    for file in files:
        pos = [None, None, 50.0]
        for line in file['lines']:
            if line.startswith('(') or 'G28' in line or 'G91' in line:
                continue
            m = dict((a, float(v)) for a, v in re.findall(r'([XYZ])(-?\d+\.?\d*)', line))
            if not m or not (line.startswith('G0') or line.startswith('G1')):
                continue
            new = [m.get('X', pos[0]), m.get('Y', pos[1]), m.get('Z', pos[2])]
            rapid = line.startswith('G0')
            if pos[0] is None:
                pos = new
                continue
            d_xy = math.hypot(new[0] - pos[0], new[1] - pos[1])
            dz = new[2] - pos[2]
            steps = max(1, int(math.ceil(max(d_xy, abs(dz)) / 0.05)))
            before = report['max_doc']
            worst = 0.0
            for s in range(1, steps + 1):
                t = s / steps
                doc = stamp(pos[0] + (new[0] - pos[0]) * t, pos[1] + (new[1] - pos[1]) * t,
                            pos[2] + dz * t, not rapid, (file['koma'], line))
                worst = max(worst, doc)
            if worst > 0.02:
                if rapid:
                    report['plunge_into_stock'] = max(report['plunge_into_stock'], worst)
                elif d_xy < 1e-6:
                    report['plunge_into_stock'] = max(report['plunge_into_stock'], worst)
                elif dz < 0:
                    report['max_ramp'] = max(report['max_ramp'], math.degrees(math.atan2(-dz, d_xy)))
            pos = new
        T = target_field(file['frame'])
        diff = H - T
        gouge, left = float(-diff.min()), float(diff.max())
        if gouge > report['gouge']:
            report['gouge'], report['gouge_at'] = gouge, file['koma']
        if left > report['left']:
            report['left'], report['left_at'] = left, file['koma']
        file['left'] = left
        file['gouge'] = gouge
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('export', help='JSON exported from Houdini')
    ap.add_argument('--out', help='folder to write the .nc files to (omit for a dry run)')
    ap.add_argument('--name', default='intro')
    ap.add_argument('--first', type=int, default=2, help='first Houdini frame')
    ap.add_argument('--last', type=int, default=155, help='last Houdini frame')
    ap.add_argument('--feed', type=float, default=600)
    ap.add_argument('--plunge', type=float, default=300)
    ap.add_argument('--spindle', type=float, default=10000)
    ap.add_argument('--clear', type=float, default=5, help='clearance height above the uncut top')
    ap.add_argument('--stepover', type=float, default=4, help='flat pass, mm between lines')
    ap.add_argument('--stepdown', type=float, default=0.8, help='most a dimple layer goes down, mm')
    ap.add_argument('--scallop', type=float, default=0.02, help='radial finish: ridge left between strokes, mm')
    ap.add_argument('--check', action='store_true', help='replay on a height field')
    args = ap.parse_args()
    data = json.load(open(args.export))
    files = generate(data, args)
    if args.check:
        rep = check(data, files, args)
    for f in files:
        extra = f'  left {f["left"]:.3f} gouge {f["gouge"]:.3f}' if 'left' in f and len(f['notes']) > 1 else ''
        if len(f['notes']) > 1 or f is files[0] or f is files[-1]:
            print(f'{f["name"]}  {len(f["lines"])} lines  {f["seconds"] / 60:.1f} min  {"; ".join(f["notes"])}{extra}')
    total = sum(f['seconds'] for f in files)
    print(f'{len(files)} files, koma frames {files[0]["koma"]}-{files[-1]["koma"]}, '
          f'{total / 3600:.2f} h of cutting moves, flat-only file {files[0]["seconds"] / 60:.1f} min')
    if args.check:
        print('check:', json.dumps(rep, default=str, indent=1))
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        for f in files:
            with open(os.path.join(args.out, f['name']), 'w') as fh:
                fh.write('\n'.join(f['lines']) + '\n')
        print('wrote', len(files), 'files to', args.out)


if __name__ == '__main__':
    main()
