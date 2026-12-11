"""
KomaJoint — the joint between two stacked blocks, modelled parametrically.

Makes two bodies in the active design (in a component "Koma Joint", or in the
root of a Part Design document, which holds one component only), Z up, mm, driven by user
parameters (Modify > Change Parameters, all named koma_*):

  "block upper (female)"  koma_block cube, top at Z 0, with round pockets in
                          its underside
  "block lower (male)"    the next block below it, also a koma_block cube:
                          its top koma_boss_h is cut away around four round
                          bosses, which go into the pockets

Both are cuts into a koma_block cube, so each body can be machined from a cube
of stock. Every sketch is dimensioned with the parameters, so changing one in
Fusion updates the whole model. Running the script again only writes the values below back into
the parameters; it does not build the bodies twice.

Run from Utilities > Scripts and Add-Ins.
"""

import traceback

import adsk.core
import adsk.fusion

# ------------------------------------------------------------------------------
# Settings: name -> (value, comment). Written into the user parameters.

PARAMETERS = [
    ('koma_block', '60 mm', 'Block edge'),
    ('koma_boss_d', '16 mm', 'Boss diameter'),
    ('koma_boss_offset', '13 mm', 'Boss centre from the block centre, in X and in Y'),
    ('koma_boss_h', '6 mm', 'Boss height'),
    ('koma_clearance', '0.05 mm', 'Pocket is this much wider than the boss, on the radius'),
    ('koma_pocket_extra', '0.25 mm', 'Pocket is this much deeper than the boss'),
]

COMPONENT = 'Koma Joint'

# ------------------------------------------------------------------------------

H = adsk.fusion.DimensionOrientations.HorizontalDimensionOrientation
V = adsk.fusion.DimensionOrientations.VerticalDimensionOrientation


def expr(text):
    return adsk.core.ValueInput.createByString(text)


def point(x_mm, y_mm):
    return adsk.core.Point3D.create(x_mm / 10.0, y_mm / 10.0, 0)


def set_parameters(design):
    params = design.userParameters
    for name, value, comment in PARAMETERS:
        existing = params.itemByName(name)
        if existing:
            existing.expression = value
        else:
            params.add(name, expr(value), 'mm', comment)


def dimension(sketch, a, b, orientation, text_at, expression):
    dim = sketch.sketchDimensions.addDistanceDimension(a, b, orientation, text_at)
    dim.parameter.expression = expression


def square_sketch(comp, plane, name):
    """koma_block square centred on the origin."""
    sketch = comp.sketches.add(plane)
    sketch.name = name
    lines = sketch.sketchCurves.sketchLines.addTwoPointRectangle(point(-30, -30), point(30, 30))
    # Keep it a rectangle when the dimensions change. The API may already have
    # constrained the lines; a second constraint of the same kind is refused.
    constraints = sketch.geometricConstraints
    for i in range(lines.count):
        line = lines.item(i)
        s, e = line.startSketchPoint.geometry, line.endSketchPoint.geometry
        try:
            if abs(s.y - e.y) < abs(s.x - e.x):
                constraints.addHorizontal(line)
            else:
                constraints.addVertical(line)
        except Exception:
            pass
    # The corner at (-30, -30) and the one opposite it.
    corners = []
    for i in range(lines.count):
        for p in (lines.item(i).startSketchPoint, lines.item(i).endSketchPoint):
            corners.append(p)
    low = min(corners, key=lambda p: p.geometry.x + p.geometry.y)
    high = max(corners, key=lambda p: p.geometry.x + p.geometry.y)
    origin = sketch.originPoint
    dimension(sketch, low, high, H, point(0, -40), 'koma_block')
    dimension(sketch, low, high, V, point(40, 0), 'koma_block')
    dimension(sketch, low, origin, H, point(-15, -36), 'koma_block / 2')
    dimension(sketch, low, origin, V, point(-36, -15), 'koma_block / 2')
    return sketch


def circle_sketch(comp, plane, name, diameter):
    """One circle at (-koma_boss_offset, -koma_boss_offset); the feature made from it is patterned."""
    sketch = comp.sketches.add(plane)
    sketch.name = name
    circle = sketch.sketchCurves.sketchCircles.addByCenterRadius(point(-13, -13), 0.8)
    diameter_dim = sketch.sketchDimensions.addDiameterDimension(circle, point(-24, -24))
    diameter_dim.parameter.expression = diameter
    origin = sketch.originPoint
    dimension(sketch, circle.centerSketchPoint, origin, H, point(-6, 6), 'koma_boss_offset')
    dimension(sketch, circle.centerSketchPoint, origin, V, point(6, -6), 'koma_boss_offset')
    return sketch


def around_bosses_sketch(comp, plane, name):
    """The square with the four boss circles in it: its outer profile is what gets cut."""
    sketch = square_sketch(comp, plane, name)
    origin = sketch.originPoint
    for sx in (-1, 1):
        for sy in (-1, 1):
            circle = sketch.sketchCurves.sketchCircles.addByCenterRadius(point(sx * 13, sy * 13), 0.8)
            diameter_dim = sketch.sketchDimensions.addDiameterDimension(
                circle, point(sx * 22, sy * 22)
            )
            diameter_dim.parameter.expression = 'koma_boss_d'
            centre = circle.centerSketchPoint
            dimension(sketch, centre, origin, H, point(sx * 6, sy * 18), 'koma_boss_offset')
            dimension(sketch, centre, origin, V, point(sx * 18, sy * 6), 'koma_boss_offset')
    return sketch


def extrude(comp, sketch, distance, operation, name, body=None, profile=None):
    """Along the sketch plane's normal (+Z here); a negative distance goes down."""
    extrudes = comp.features.extrudeFeatures
    feature_input = extrudes.createInput(profile or sketch.profiles.item(0), operation)
    feature_input.setDistanceExtent(False, expr(distance))
    if body:
        feature_input.participantBodies = [body]
    feature = extrudes.add(feature_input)
    feature.name = name
    return feature


def pattern_2x2(comp, feature, name):
    entities = adsk.core.ObjectCollection.create()
    entities.add(feature)
    patterns = comp.features.rectangularPatternFeatures
    pattern_input = patterns.createInput(
        entities,
        comp.xConstructionAxis,
        expr('2'),
        expr('2 * koma_boss_offset'),
        adsk.fusion.PatternDistanceType.SpacingPatternDistanceType,
    )
    pattern_input.setDirectionTwo(comp.yConstructionAxis, expr('2'), expr('2 * koma_boss_offset'))
    pattern = patterns.add(pattern_input)
    pattern.name = name
    return pattern


UPPER = 'block upper (female)'
LOWER = 'block lower (male)'


def already_built(design):
    for comp in design.allComponents:
        for body in comp.bRepBodies:
            if body.name == UPPER:
                return True
    return False


def build(design):
    root = design.rootComponent
    try:
        comp = root.occurrences.addNewComponent(adsk.core.Matrix3D.create()).component
        comp.name = COMPONENT
    except RuntimeError:
        # A Part Design document holds one component only: build in it.
        comp = root

    ops = adsk.fusion.FeatureOperations
    top = comp.xYConstructionPlane

    # The plane the two blocks meet on.
    plane_input = comp.constructionPlanes.createInput()
    plane_input.setByOffset(top, expr('-koma_block'))
    seam = comp.constructionPlanes.add(plane_input)
    seam.name = 'seam'

    # Upper block, with the pockets cut up into it from the seam.
    upper = extrude(
        comp, square_sketch(comp, top, 'upper block'), '-koma_block',
        ops.NewBodyFeatureOperation, 'upper block',
    ).bodies.item(0)
    upper.name = UPPER
    pocket = extrude(
        comp,
        circle_sketch(comp, seam, 'pocket', 'koma_boss_d + 2 * koma_clearance'),
        'koma_boss_h + koma_pocket_extra',
        ops.CutFeatureOperation, 'pocket', upper,
    )
    pattern_2x2(comp, pocket, 'pockets 2 x 2')

    # Lower block: a koma_block cube too, with everything around the bosses cut away
    # from its top face, koma_boss_h deep. Its top is the bosses' top, inside the pockets.
    plane_input = comp.constructionPlanes.createInput()
    plane_input.setByOffset(top, expr('-(koma_block - koma_boss_h)'))
    lower_top = comp.constructionPlanes.add(plane_input)
    lower_top.name = 'lower block top'
    lower = extrude(
        comp, square_sketch(comp, lower_top, 'lower block'), '-koma_block',
        ops.NewBodyFeatureOperation, 'lower block',
    ).bodies.item(0)
    lower.name = LOWER
    around = around_bosses_sketch(comp, lower_top, 'around the bosses')
    extrude(
        comp, around, '-koma_boss_h', ops.CutFeatureOperation, 'cut around the bosses', lower,
        profile=max(around.profiles, key=lambda p: p.profileLoops.count),
    )


def run(context):
    app = adsk.core.Application.get()
    ui = app.userInterface
    try:
        design = adsk.fusion.Design.cast(
            app.activeDocument.products.itemByProductType('DesignProductType')
        )
        if not design:
            ui.messageBox('Open a design first.')
            return
        if design.designType != adsk.fusion.DesignTypes.ParametricDesignType:
            ui.messageBox('KomaJoint needs a parametric design (turn on Capture Design History).')
            return

        set_parameters(design)
        made = not already_built(design)
        if made:
            build(design)

        value = {p.name: p.value * 10 for p in design.userParameters if p.name.startswith('koma_')}
        wall = (
            value['koma_block'] / 2 - value['koma_boss_offset']
            - value['koma_boss_d'] / 2 - value['koma_clearance']
        )
        gap = 2 * value['koma_boss_offset'] - value['koma_boss_d']
        ui.messageBox(
            '%s %s.\n4 bosses d%.1f x %.1f mm at +-%.1f mm.\n'
            'Wall outside the pockets %.2f mm, gap between bosses %.2f mm.'
            % (
                COMPONENT, 'built' if made else 'updated from the script',
                value['koma_boss_d'], value['koma_boss_h'], value['koma_boss_offset'], wall, gap,
            )
        )
    except Exception:
        ui.messageBox('KomaJoint failed:\n' + traceback.format_exc())
