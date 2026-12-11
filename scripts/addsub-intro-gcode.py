#!/usr/bin/env python3
"""
Per-frame G-code for the addsub intro (Houdini /obj/261210_intro): each frame cuts only the
difference from the frame before, with a flat end mill.

The moves are laid out the way Fusion's CAM lays out the files this mill has already run
(`Flat mill 60x80` = Face, `Joint female / male` = Adaptive with a helical entry), and the
cutting conditions are the ones of those files:

  flat face   = Fusion "Face": lines along mill Y joined by half circles outside the block,
                entered outside the block. F600 (the Face file: F600 at 1 mm deep; here a
                frame takes 0.16 mm).
  dimple      = Fusion pocket: the tool never goes straight down into material.
                1. roughing in levels of at most `--stepdown` (0.5, the joints' "0.5 down").
                   A level whose centre is solid is entered on a helix at `--ramp` degrees
                   (2, Fusion's ramp angle) and cleared from there outwards on a spiral at a
                   constant height. A level the dimple of the frame before already opened is
                   entered through that opening, in air.
                2. finishing: strokes from the floor up the wall to the rim. The tool comes
                   back down the stroke it has just cut, so it only ever cuts going up.
                F300 (the joints' cutting feed), S10000.
  heights     = every rapid is at the clearance height; from there down it is a feed move.

A dimple is a sphere with a flat floor. The tool never cuts into the sphere: its bottom rim
follows the sphere, so the tool centre at radius p from the dimple's axis sits at the height
of the sphere at p + tool radius.

Mill work coordinates (G54), the same as the Fusion files of this project:
  origin = a top corner of the uncut 60 mm block, Z0 = the uncut top face, Z negative down
  mill X = world Z + 30, mill Y = world X + 30 (world = Houdini, origin at the block's centre)

Input: the JSON exported from Houdini (flat level per frame, dimples). Output: one .nc per
frame that cuts, named <koma frame>_<name>.nc (koma frame = Houdini frame: the scene starts at frame 0 since 2026-12-11), and a
summary on stdout. `--check` replays every file on a height field, compares it with the
shape Houdini draws, and measures how the tool meets the material (depth of cut, the
steepest descent while cutting, the fastest sink while cutting, rapids and straight plunges
into material).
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


def reach(fun, z, p_hi):
    """Largest p in [0, p_hi] with fun(p) <= z, for a fun that rises with p (-1: none)."""
    if fun(0.0) > z + 1e-9:
        return -1.0
    if fun(p_hi) <= z + 1e-9:
        return p_hi
    lo, hi = 0.0, p_hi
    for _ in range(40):
        mid = (lo + hi) / 2
        if fun(mid) <= z + 1e-9:
            lo = mid
        else:
            hi = mid
    return lo


class Writer:
    def __init__(self, feed, plunge, clear):
        self.lines = []
        self.feed, self.plunge, self.clear = feed, plunge, clear
        self.pos = None
        self.modal = None  # the feed the controller has
        self.length = 0.0
        self.seconds = 0.0

    def _move(self, x, y, z, feed, length=None):
        if self.pos is not None:
            d = math.dist(self.pos, (x, y, z)) if length is None else length
            self.length += d
            self.seconds += d / feed * 60
        self.pos = (x, y, z)

    def _f(self, feed):
        if feed == self.modal:
            return ''
        self.modal = feed
        return f' F{feed:g}'

    def rapid_to(self, x, y):
        """Lift to the clearance height, go over (x, y)."""
        z = self.clear
        if self.pos is not None:
            self.lines.append(f'G0 Z{z:.3f}')
            self._move(self.pos[0], self.pos[1], z, 1500)
        self.lines.append(f'G0 X{x:.3f} Y{y:.3f}')
        self._move(x, y, z, 1500)

    def down(self, z):
        """Straight down at the plunge feed. Only where there is no material under the tool."""
        x, y, _ = self.pos
        self.lines.append(f'G1 Z{z:.3f}{self._f(self.plunge)}')
        self._move(x, y, z, self.plunge)

    def cut(self, x, y, z, feed=None):
        """
        A straight cutting move. Going down, the tool never sinks faster than the plunge
        feed, whatever the feed asked for (a 60 degree descent at F300 becomes F346).
        """
        f = feed or self.feed
        x, y, z = round(x, 3), round(y, 3), round(z, 3)
        if self.pos is not None:
            d = math.dist(self.pos, (x, y, z))
            if d < 5e-4:
                return  # nothing left of it at the three decimals written
            drop = self.pos[2] - z
            if d > 1e-9 and drop > 1e-9 and f * drop / d > self.plunge:
                f = max(1, round(self.plunge * d / drop))
        self.lines.append(f'G1 X{x:.3f} Y{y:.3f} Z{z:.3f}{self._f(f)}')
        self._move(x, y, z, f)

    def half_circle(self, x, y, cw, feed=None):
        """Half a circle in XY from where the tool is to (x, y), at the same height."""
        f = feed or self.feed
        x0, y0, z = self.pos
        i, j = (x - x0) / 2, (y - y0) / 2
        self.lines.append(f'{"G2" if cw else "G3"} X{x:.3f} Y{y:.3f} I{i:.3f} J{j:.3f}{self._f(f)}')
        self._move(x, y, z, f, length=math.pi * math.hypot(i, j))


def to_mill(wx, wz):
    return wz + HALF, wx + HALF


def flat_pass(w, z, tool_r, stepover, angle=0.0, depth=None, ceiling=None):
    """
    Fusion's Face: parallel lines joined by half circles. The lines run past the block until
    the tool is wholly off it, so the tool comes down, and turns, in air.

    `angle` (degrees, Houdini's `flat_angle`, a turn about the vertical) is the direction of
    the lines: 0 = along mill Y (world X, the horizontal of the picture), stepping in mill X.
    At 180 the lines are the same and the pass starts from the opposite corner.

    `depth(v, x)`, if given, is the height at v mm from the middle line and world X = x
    instead of `z` (the valley and the tilt), never above `ceiling`: linear along a line
    under the ceiling. The tool changes height between lines where it turns, off the block.
    """
    depth = depth or (lambda v, x: z)

    def at(u, v):
        mx, my = xy(u, v)
        return max(ceiling, depth(v, my - HALF)) if ceiling is not None else depth(v, my - HALF)

    def line_to(u, v):
        """Along the line at v to u, breaking where the depth meets the ceiling."""
        u0 = here[0]
        if ceiling is not None:
            d0, d1 = depth(v, xy(u0, v)[1] - HALF) - ceiling, depth(v, xy(u, v)[1] - HALF) - ceiling
            if d0 * d1 < 0:
                um = u0 + (u - u0) * d0 / (d0 - d1)
                w.cut(*xy(um, v), at(um, v))
        w.cut(*xy(u, v), at(u, v))
        here[0] = u
    t = math.radians(angle)
    sx, sy = math.cos(t), math.sin(t)  # the step between lines
    dx, dy = -sy, sx  # along a line
    reach = HALF + tool_r  # the tool touches the block inside this square about its centre

    def span(v):
        """Where along the line at v the tool is over the block: (from, to), or None."""
        lo, hi = -1e9, 1e9
        for s_k, d_k in ((sx, dx), (sy, dy)):
            if abs(d_k) < 1e-9:
                if abs(v * s_k) > reach:
                    return None
                continue
            u0, u1 = sorted(((-reach - v * s_k) / d_k, (reach - v * s_k) / d_k))
            lo, hi = max(lo, u0), min(hi, u1)
        return (lo, hi) if lo < hi else None

    def xy(u, v):
        return HALF + u * dx + v * sx, HALF + u * dy + v * sy

    half = HALF * (abs(sx) + abs(sy)) - (tool_r - 1)  # the outermost lines, from the centre
    n = math.ceil(2 * half / stepover) + 1
    vs = [v for v in (-half + i * 2 * half / (n - 1) for i in range(n)) if span(v)]
    side = 1  # which way along the line the tool is going
    here = [span(vs[0])[0] - 1]
    w.rapid_to(*xy(here[0], vs[0]))
    w.down(at(here[0], vs[0]))
    for i, v in enumerate(vs):
        if i + 1 < len(vs):
            # Turn where the tool is off the block all the way round the half circle.
            between = [span(v + (vs[i + 1] - v) * k / 6) for k in range(7)]
            u = side * (max(side * b[0 if side < 0 else 1] for b in between if b) + 1)
            line_to(u, v)
            w.half_circle(*xy(u, vs[i + 1]), cw=side > 0)
            w.cut(*xy(u, vs[i + 1]), at(u, vs[i + 1]))  # in air: to the next line's height
            side = -side
        else:
            b = span(v)
            line_to(b[1] + 1 if side > 0 else b[0] - 1, v)


class Valley:
    """
    Houdini's `valley` / `valley_shape`: a flat pass whose middle lines are `valley` mm below
    the frame's flat level and whose outer lines are above it, the average staying on the
    level. `shape` is the ramp sampled from the middle line (0) to 30 mm out (1).
    """

    def __init__(self, data):
        self.shape = data['params'].get('valley_shape') or [0.0, 1.0]
        k = len(self.shape) - 1
        self.mean = max(1e-3, sum((self.shape[i] + self.shape[i + 1]) / 2 for i in range(k)) / k)
        self.frames = {int(f['f']): f for f in data['frames']}

    def ramp(self, x):
        k = len(self.shape) - 1
        t = min(1.0, max(0.0, x)) * k
        i = min(k - 1, int(t))
        return self.shape[i] + (self.shape[i + 1] - self.shape[i]) * (t - i)

    def amount(self, f):
        return max(0.0, self.frames.get(f, {}).get('valley', 0.0))

    def tilt(self, f):
        """Houdini's `tilt`: the +X edge of the block this far below the flat level, the -X edge above."""
        return self.frames.get(f, {}).get('tilt', 0.0)

    def shaped(self, f):
        return bool(self.amount(f) or self.tilt(f))

    def at(self, f, v, x):
        """The pass of frame f, from its flat level: v mm from the middle line, world X = x."""
        return self.offset(f, v) - self.tilt(f) * x / HALF

    def offset(self, f, v):
        a = self.amount(f)
        return -a * (self.mean - self.ramp(abs(v) / HALF)) / self.mean if a else 0.0

    def highest(self, f):
        """The highest any line of frame f's pass is, above its flat level."""
        return max(self.offset(f, HALF * i / 32) for i in range(33)) + abs(self.tilt(f))

    def lowest(self, f):
        return min(self.offset(f, HALF * i / 32) for i in range(33)) - abs(self.tilt(f))

    def top(self, f):
        """Nothing of the block is above this after frame f's pass: no pass puts material back."""
        if not hasattr(self, '_top'):
            self._top, t = {}, 0.0
            for g in sorted(self.frames):
                t = min(t, self.frames[g]['flat'] + self.highest(g))
                self._top[g] = t
        return self._top.get(f, 0.0)


class Dimple:
    """The cut of one dimple in one frame. Radii are of the tool centre from the dimple's axis."""

    def __init__(self, w, dimple, grow_prev, grow, flat, tool_r, floor_r, a):
        self.w, self.a = w, a
        self.cx, self.cy = to_mill(dimple['x'], dimple['z'])
        self.flat, self.tool_r = flat, tool_r
        self.p_floor = max(0.0, floor_r - tool_r)
        self.target = lambda p: min(flat, bowl(p + tool_r, dimple, grow, floor_r))
        # Where the tool first touches what the frame before left.
        self.stock = (lambda p: min(flat, bowl(p + tool_r, dimple, grow_prev, floor_r))) \
            if grow_prev > 0 else (lambda p: flat)
        self.th = 0.0
        self.at = None  # (p, z) of the tool, None while it is not in the dimple yet
        self.p_max = None

    def xy(self, p):
        return self.cx + p * math.cos(self.th), self.cy + p * math.sin(self.th)

    def cut(self, p, z, feed=None):
        self.w.cut(*self.xy(p), z, feed or self.a.pocket_feed)
        self.at = (p, z)

    def turn(self, p):
        """How far to turn per segment at radius p: chords of 0.35 mm, 12 degrees at most."""
        return min(math.radians(12), 0.35 / max(p, 0.2))

    def circle(self, p, z):
        if p < 0.02:
            return
        n = max(12, math.ceil(2 * math.pi / self.turn(p)))
        th0 = self.th
        for i in range(1, n + 1):
            self.th = th0 + 2 * math.pi * i / n
            self.cut(p, z)

    def enter(self, p, z):
        """Bring the tool to radius p at height z through space that is already empty."""
        if self.at is None:
            self.w.rapid_to(*self.xy(p))
            self.w.down(z)
        else:
            self.cut(p, self.at[1])  # across the level it has just cleared
            if z < self.at[1] - 1e-6:
                self.w.down(z)
        self.at = (p, z)

    def helix(self, z_to, p_max):
        """
        Down to z_to on a helix of the ramp angle. Its radius is the helix radius, or what
        the target leaves room for where that is less: at the floor it closes to the axis.
        """
        tan_a = math.tan(math.radians(self.a.ramp))
        sink = self.a.pocket_feed * tan_a  # mm/min the tool goes down while ramping
        helix_r = self.a.helix * self.tool_r
        z = self.at[1]
        while z > z_to + 1e-6:
            p = self.at[0]
            dth = self.turn(p)
            # Close to the axis the circle is too short to ramp along: the tool sinks as if
            # it were at 0.1 mm, and the feed is lowered to keep the same sink rate.
            z = max(z_to, z - max(p, 0.1) * tan_a * dth)
            self.th += dth
            p = min(helix_r, max(0.0, reach(self.target, z, p_max)))
            x, y = self.xy(p)
            d = math.dist(self.w.pos, (x, y, z))
            drop = self.w.pos[2] - z
            feed = self.a.pocket_feed
            if drop > 1e-9 and d * tan_a < drop * 0.98:
                feed = max(1, round(sink * d / drop))
            self.cut(p, z, feed)

    def spiral_out(self, p_to, z):
        """From where the tool is out to p_to at a constant height, then once around."""
        p0 = self.at[0]
        if p_to - p0 > 0.01:
            turns = math.ceil((p_to - p0) / self.a.pocket_stepover - 1e-6)
            per_rad = (p_to - p0) / (2 * math.pi * turns)
            p = p0
            while p < p_to - 1e-6:
                dth = self.turn(p)
                p = min(p_to, p + per_rad * dth)
                self.th += dth
                self.cut(p, z)
        self.circle(p_to, z)

    def rough(self):
        a = self.a
        if self.target(0.0) >= self.flat - 1e-4:
            return 0
        # Outermost radius at which the tool still cuts below the flat.
        p_max = 0.0
        while p_max < 60 and self.target(p_max + 0.01) < self.flat - 1e-4:
            p_max += 0.01
        p_max += 0.01
        self.p_max = p_max
        z_floor = self.target(0.0)
        depth = self.flat - z_floor
        n = max(1, math.ceil(depth / a.stepdown - 1e-6))
        helix_r = a.helix * self.tool_r
        levels = 0
        for j in range(1, n + 1):
            z = z_floor if j == n else self.flat - depth * j / n
            p_out = max(0.0, reach(self.target, z, p_max))
            p_in = reach(self.stock, z, p_max)
            if p_in >= p_out - 0.01:
                continue  # the frame before already cut this level
            levels += 1
            if p_in >= 0:
                # Open at the centre: go down inside the opening, start a little inside its wall.
                self.enter(max(0.0, p_in - 0.3), z)
            else:
                # Solid at the centre: down to just above where the tool would touch, ramp from there.
                z_prev = self.at[1] if self.at else self.flat + 1
                p0 = min(helix_r, max(0.0, reach(self.target, z_prev, p_max)))
                self.enter(p0, min(z_prev, self.stock(p0) + a.ramp_clear))
                self.helix(z, p_max)
                self.circle(self.at[0], z)
            self.spiral_out(p_out, z)
        return levels

    def finish(self):
        """
        Take the levels' steps off the wall: strokes from the floor up to the rim. Along a
        stroke the tool follows the sphere exactly; what is left is a ridge between
        neighbouring strokes, highest at the rim, and the number of strokes keeps it under
        `--scallop`. The tool returns to the floor down the stroke it has just cut.
        """
        if self.at is None:
            return 0
        p_max, tool_r = self.p_max, self.tool_r
        h = 0.01
        slope = max(abs(self.target(p) - self.target(p - h)) / h
                    for p in [h + i * (p_max - h) / 200 for i in range(201)])
        D = p_max + tool_r
        beta = math.sqrt(2 * self.a.scallop / max(1e-6, slope * D * (D / tool_r - 1)))
        rays = max(12, math.ceil(2 * math.pi / beta))
        n = max(2, math.ceil((p_max - self.p_floor) / 0.2))
        ps = [self.p_floor + (p_max - self.p_floor) * j / n for j in range(n + 1)]
        z_floor = self.target(0.0)
        for i in range(rays):
            self.th = 2 * math.pi * i / rays
            self.cut(self.p_floor, z_floor)  # at the floor, to the foot of the stroke
            for p in ps[1:]:
                self.cut(p, self.target(p))
            for p in reversed(ps[:-1]):
                self.cut(p, self.target(p))
        return rays


def dimple_cut(w, dimple, grow_prev, grow, flat, tool_r, floor_r, a):
    d = Dimple(w, dimple, grow_prev, grow, flat, tool_r, floor_r, a)
    levels = d.rough()
    rays = d.finish() if a.scallop else 0
    return levels, rays


def generate(data, args):
    P = data['params']
    tool_r = P['tool_d'] / 2
    floor_r = max(P['tool_d'], P['floor_d']) / 2
    g = max(1, int(P['grow_frames']))
    flat_at = {int(f['f']): f['flat'] for f in data['frames']}
    angle_at = {int(f['f']): f.get('angle', 0.0) for f in data['frames']}
    valley = Valley(data)
    # The first frame in which a dimple is cut.
    first_dimple = min((int(d['frame']) for d in data['dimples']), default=10 ** 9)
    out = []
    for f in range(args.first, args.last + 1):
        flat, prev = flat_at[f], flat_at.get(f - 1, 0.0)
        w = Writer(args.feed, args.plunge, args.clear)
        notes = []
        # Before the first dimple there is only the flat face: a wider tool, fewer lines.
        wide = args.wide_tool_d > 0 and f < first_dimple
        flat_r = args.wide_tool_d / 2 if wide else tool_r
        flat_stepover = args.wide_stepover if wide else args.stepover
        stock = valley.top(f - 1)
        low = flat + valley.lowest(f)
        above = stock  # the passes start from here
        if not valley.amount(f) and not valley.amount(f - 1):
            # Two planes: the most this pass takes off is at one of the edges.
            above = min(stock, low + (prev - flat) + abs(valley.tilt(f) - valley.tilt(f - 1)))
        if low < stock - 1e-5:
            # Never more than a stepdown at once: the valley is cut in passes from the top.
            passes = max(1, math.ceil((above - low - 1e-6) / args.flat_stepdown)) if valley.shaped(f) or valley.shaped(f - 1) else 1
            for j in range(1, passes + 1):
                ceiling = None if j == passes else above - j * (above - low) / passes
                flat_pass(w, flat, flat_r, flat_stepover, angle_at[f],
                          lambda v, x: flat + valley.at(f, v, x), ceiling)
            notes.append(f'flat {prev:.3f} -> {flat:.3f}' + (f' at {angle_at[f]:g} deg' if angle_at[f] % 180 else '')
                         + (f', valley {valley.amount(f):.3f}' if valley.amount(f) else '')
                         + (f', tilt {valley.tilt(f):+.3f}' if valley.tilt(f) else '')
                         + (f' in {passes} passes' if passes > 1 else ''))
        for i, d in enumerate(data['dimples']):
            grow = min(1.0, max(0.0, (f - d['frame'] + 1) / g))
            grow_prev = min(1.0, max(0.0, (f - d['frame']) / g))
            if grow <= grow_prev:
                continue
            # Around a dimple the block is no higher than the highest line of the passes.
            top = min(stock, flat + valley.highest(f)) if valley.shaped(f) or valley.shaped(f - 1) else flat
            levels, rays = dimple_cut(w, d, grow_prev, grow, top, tool_r, floor_r, args)
            if levels or rays:
                notes.append(f'dimple {i} d{d["r"] * 2:.1f} at world ({d["x"]:.1f}, {d["z"]:.1f}) '
                             f'{"full" if grow >= 1 else f"{grow:.0%}"} in {levels} level(s)'
                             + (f' + {rays} strokes up the wall' if rays else ''))
        if not w.lines:
            continue
        koma = f
        head = [
            f'({args.name} frame {koma})',
            f'({"; ".join(notes)})',
            f'(T1 D={flat_r * 2:g} CR=0 flat end mill)',
            '(G54: origin = top corner of the uncut 60 mm block, Z0 = uncut top face)',
            '(mill X = world Z + 30, mill Y = world X + 30)',
            'G90 G94', 'G17', 'G21',
            'G28 G91 Z0', 'G90',
            'T1', f'S{args.spindle:g} M3', 'G17 G90 G94', 'G54', 'M8',
        ]
        tail = [f'G0 Z{args.clear:.3f}', 'M9', 'G28 G91 Z0', 'G90', 'M5', 'M30']
        name = f'{koma:04d}_{args.name}.nc'
        out.append(dict(frame=f, koma=koma, name=name, lines=head + w.lines + tail,
                        seconds=w.seconds, length=w.length, notes=notes, tool_r=flat_r))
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
    k = disk = None

    def mount(r):
        nonlocal k, disk
        k = int(math.ceil(r / res))
        oy, ox = np.mgrid[-k:k + 1, -k:k + 1]
        disk = (ox * ox + oy * oy) * res * res <= r * r
    # The tool counts as cutting when it goes more than this below a cell.
    TOUCH = 0.02
    report = dict(max_doc=0.0, max_doc_at=None, gouge=0.0, gouge_at=None, left=0.0, left_at=None,
                  steepest_descent_cutting=0.0, steepest_at=None,
                  fastest_sink_cutting=0.0, fastest_sink_at=None,
                  plunge_into_stock=0.0, plunge_at=None, rapid_into_stock=0.0, rapid_at=None)

    def stamp(x, y, z, where):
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

    valley = Valley(data)
    angle_at = {int(fr['f']): fr.get('angle', 0.0) for fr in data['frames']}
    base = {}  # frame -> the lowest of the flat passes up to it

    def pass_field(f):
        if not valley.shaped(f):
            return np.full((n, n), flat_at[f])
        t = math.radians(angle_at[f])
        v = (axis[:, None] - HALF) * math.cos(t) + (axis[None, :] - HALF) * math.sin(t)
        wx = (axis[None, :] - HALF) + 0 * axis[:, None]
        return flat_at[f] + np.vectorize(lambda x: valley.offset(f, x))(v) - valley.tilt(f) * wx / HALF

    def base_field(f):
        if f not in base:
            T = pass_field(f)
            if f - 1 in flat_at and (valley.shaped(f) or valley.shaped(f - 1)):
                T = np.minimum(T, base_field(f - 1))
            base[f] = T
        return base[f]

    def target_field(f):
        wx = axis[None, :] - HALF  # mill Y -> world X
        wz = axis[:, None] - HALF  # mill X -> world Z
        T = base_field(f).copy()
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

    def worse(key, at_key, value, where):
        if value > report[key]:
            report[key], report[at_key] = value, where

    for file in files:
        mount(file['tool_r'])
        pos = [None, None, 50.0]
        feed = None
        for line in file['lines']:
            if line.startswith('(') or 'G28' in line or 'G91' in line:
                continue
            m = dict((a, float(v)) for a, v in re.findall(r'([XYZIJF])(-?\d+\.?\d*)', line))
            if 'F' in m:
                feed = m['F']
            kind = line[:2]
            if kind not in ('G0', 'G1', 'G2', 'G3') or not any(a in m for a in 'XYZ'):
                continue
            new = [m.get('X', pos[0]), m.get('Y', pos[1]), m.get('Z', pos[2])]
            rapid = kind == 'G0'
            if pos[0] is None:
                pos = new
                continue
            where = (file['koma'], line)
            if kind in ('G2', 'G3'):
                cx, cy = pos[0] + m.get('I', 0), pos[1] + m.get('J', 0)
                r = math.hypot(m.get('I', 0), m.get('J', 0))
                t0 = math.atan2(pos[1] - cy, pos[0] - cx)
                t1 = math.atan2(new[1] - cy, new[0] - cx)
                sweep = (t0 - t1) % (2 * math.pi) if kind == 'G2' else (t1 - t0) % (2 * math.pi)
                sweep = sweep or 2 * math.pi
                steps = max(2, int(math.ceil(r * sweep / 0.05)))
                sign = -1 if kind == 'G2' else 1
                pts = [(cx + r * math.cos(t0 + sign * sweep * s / steps),
                        cy + r * math.sin(t0 + sign * sweep * s / steps),
                        pos[2] + (new[2] - pos[2]) * s / steps) for s in range(1, steps + 1)]
                d_xy = r * sweep
            else:
                d_xy = math.hypot(new[0] - pos[0], new[1] - pos[1])
                steps = max(1, int(math.ceil(max(d_xy, abs(new[2] - pos[2])) / 0.05)))
                pts = [(pos[0] + (new[0] - pos[0]) * s / steps, pos[1] + (new[1] - pos[1]) * s / steps,
                        pos[2] + (new[2] - pos[2]) * s / steps) for s in range(1, steps + 1)]
            dz = new[2] - pos[2]
            worst = max(stamp(x, y, z, where) for x, y, z in pts)
            if worst > TOUCH:
                if rapid:
                    worse('rapid_into_stock', 'rapid_at', worst, where)
                elif dz < -1e-9:
                    if d_xy < 1e-6:
                        worse('plunge_into_stock', 'plunge_at', worst, where)
                    else:
                        worse('steepest_descent_cutting', 'steepest_at',
                              math.degrees(math.atan2(-dz, d_xy)), where)
                    worse('fastest_sink_cutting', 'fastest_sink_at',
                          feed * -dz / math.hypot(d_xy, dz), where)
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
    ap.add_argument('--first', type=int, default=1, help='first frame (koma = Houdini)')
    ap.add_argument('--last', type=int, default=154, help='last frame')
    ap.add_argument('--spindle', type=float, default=10000)
    ap.add_argument('--clear', type=float, default=5, help='clearance height above the uncut top')
    ap.add_argument('--plunge', type=float, default=300,
                    help='straight down, in air only; also the fastest any cutting move may sink')
    ap.add_argument('--feed', type=float, default=600, help='flat pass')
    ap.add_argument('--stepover', type=float, default=3.75, help='flat pass, most between lines, mm')
    ap.add_argument('--wide-tool-d', type=float, default=0,
                    help='diameter of a wider flat end mill for the frames before the first dimple '
                         '(0: the same tool throughout). Z0 has to be set again when the tool is changed')
    ap.add_argument('--wide-stepover', type=float, default=6.0, help='its stepover, mm')
    ap.add_argument('--flat-stepdown', type=float, default=0.25,
                    help='flat pass with a valley: most one pass goes down, mm (0.25 at F600 loads the '
                         'tool like the 0.5 at F300 of the dimples)')
    ap.add_argument('--pocket-feed', type=float, default=300, help='dimple: every cutting move')
    ap.add_argument('--stepdown', type=float, default=0.5, help='dimple: most a level goes down, mm')
    ap.add_argument('--pocket-stepover', type=float, default=1.5,
                    help='dimple: most the spiral widens per turn, mm')
    ap.add_argument('--ramp', type=float, default=2, help='dimple: angle of the helix into material, degrees')
    ap.add_argument('--helix', type=float, default=0.89,
                    help='dimple: radius of the helix, as a share of the tool radius (under 1, or a pin is left)')
    ap.add_argument('--ramp-clear', type=float, default=0.1,
                    help='dimple: the helix starts this far above where the tool would touch, mm')
    ap.add_argument('--scallop', type=float, default=0.02,
                    help='dimple finish: ridge left between strokes, mm (0: no finish)')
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
