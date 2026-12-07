# ADDSUB.md — context for koma's `addsub` branch (Addition and Subtraction)

This branch (`addsub`) is the artwork branch of [baku89/koma](https://github.com/baku89/koma), used as the shooting system for the work "積層と切削 (Addition and Subtraction / addsub)". koma on `main` is a general-purpose stop-motion app. On this branch, for each stop-motion frame, koma controls **cutting by a mill**, **camera movement by a 6-axis motion control rig (Box Rig)**, and **the surrounding LED lighting**.

Project knowledge for koma as a whole (Tethr, asset storage, Preview, performance, Popover, etc.) is in `CLAUDE.md`. On this branch, one line `@ADDSUB.md` is added at the top of `CLAUDE.md` to load this file (do not carry that line over when merging into `main`). This file adds to that: context on the artwork, exhibition and hardware side.

- Replies and explanations are in Japanese. Code, commands, paths and identifiers stay as they are
- tweeq / tethr: edit the vendored submodules under `dev_modules/` directly (same as `main`)

---

## 1. The work and the exhibition

- Work: stop motion in which a block is cut by CNC one frame at a time and shot each time. In the lineage of Strata-cut Animation (Fischinger, David Daniels, Usami (宇佐美毅))
- Exhibition: Tokyo Photographic Art Museum, "Contemporary Japanese Photography vol.23" (日本の新進作家 vol.23). The exhibit is titled "Milling Stop-Motion"
- Period: **2026-09-30 – 2027-01-17**. Production happens in public at the venue for the whole period
- Shooting style: straight-ahead (in order from the start, one continuous shot). Finally compressed into a short film
- Target length: 2.5–3 min @ **18fps** → roughly 2,700–3,240 frames
- Music: Max Cooper. 124 BPM. Structure: the first ~40 s is ambient, then the rhythm comes in. Footage is shared as shooting progresses, refined back and forth with the sound
- Work page (devlog): https://baku89.com/assembling-anew

### Operating conditions (those that affect software design)

- **3.5 months of continuous operation**. The artist or a helper is always at the venue (not unattended operation). While the artist is away (early to late 2026-11) helpers run it
  - → needs a UI where someone other than the artist can "resume", "stop" and "recover from a fault"
- Shoot within the museum's opening hours. Assume recovery from power loss, browser restart and PC sleep
- It runs in front of visitors. Safety during operation (emergency stop, hands entering the enclosure) is handled within the scope agreed with the exhibition engineer
- Prioritize **repeatability** over accuracy. Target ~0.0015° per rotary axis
- Main reliability strategy: **park frame (a reference frame shot in the same reference pose every frame) + fiducial markers**. Rather than chasing mechanical accuracy, keep things in a state where errors can be detected and corrected afterwards

---

## 2. Flow of one frame (planned)

The implementation is not settled yet. The currently planned procedure:

1. Cut one frame's worth on the mill (stream that frame's G-code exported from CAM to FluidNC. Dust collection on/off is also written in the G-code). Box Rig moves are not exported as G-code; koma computes them from the camera pose by inverse kinematics (§10) and sends them
2. Confirm spindle stop and spindle retract
3. Extend the mill's X axis to the shooting position, bringing the block out away from the machine body (mill +X = world +Z, F-face side)
4. Move the Box Rig to that frame's camera pose
5. Set the LEDs to that frame's state (wait for the SHOW ACK)
6. Wait for the shake to settle, then shoot (Tethr / Sigma fp). Start with a fixed wait; ideally judge by whether the difference between live view frames has settled
7. If needed, a reference shot in the park pose
8. Return the X axis to the cutting position, on to the next frame

Principle for each step: "confirm completion before moving on" (FluidNC `Idle` state, LED ACK, capture-complete event). When it stops midway, leave state in the project that shows which step to resume from.

**About the shooting position (X extension)**

- The shooting position is fixed at the same coordinates every frame. (2026-10-16) The value is Work X 0 / Y 100 / Z 0, held in `MILL_SHOOT_POSITION` in `config.ts` (not a project setting)
- The block's position as seen from the camera also depends on the repeatability of this X move. Keep the offset detectable with the park reference shot and markers
- Step 3 of §12 (aligning the Box Rig and the mill) is done with the table extended to the shooting position
- Keep the mill's motors energized during shooting so the table does not move

---

## 3. Hardware

### 3.0 Coordinate systems

- **The Box Rig's coordinate system is the same Y-up right-handed system as previz (Houdini)**. This is called world coordinates
  - +X = R face, −X = L face, +Y = up, +Z = F face, −Z = B face (same as the LED face names)
  - previz camera position and rotation become Box Rig coordinates with no conversion
- The Box Rig's FluidNC axes match this too: X = gantry travel, Y = vertical axis, Z = carriage travel, A/B/C = rx/ry/rz
  - Mapping from the earlier Z-up names: old Z (vertical) → Y, old Y (carriage) → Z. Old Y and new Z point in opposite directions, so redo the direction-pin inversion and homing direction
  - Need to check that the new +Z side is the F face
- **The mill stays conventional Z-up for both FluidNC and G-code**, because CAM assumes the tool axis is Z
- The mill is placed with its front facing the L face (world −X). In this orientation the mill axes map to world axes as follows
  - mill +X (right as seen from the front) → world +Z (F-face side)
  - mill +Y (back) → world +X
  - mill +Z (up) → world +Y
  - world = (mill Y, mill Z, mill X) + t. Only a cyclic permutation of axes, so still right-handed
- In koma and previz, the mill is treated as rotated to this orientation and placed offset by t, and all coordinates are held in world. Only when exporting G-code are they converted back to mill coordinates (done in the CAM coordinate system setup)
- t is found in step 3 of §12

### 3.1 Box Rig (self-built 6-axis motion control rig)

The camera hangs and moves inside a 1500mm cube.

- Axis layout is "H"-shaped: a 1500mm bridge spans two rails. The bridge moves in X, the carriage moves along the bridge in Z. The vertical axis (Y) extends down from the carriage, with a pan/tilt/roll head at its end, then the camera
- Camera: Sigma fp
- Vertical axis (Y) stroke: ~1250mm
- **The hanging vertical axis has low stiffness and shakes easily**. Especially gantry (X) acceleration/deceleration swings the camera at the tip
  - Set FluidNC `acceleration_mm_per_sec2` quite low (especially X)
  - FluidNC acceleration should be trapezoidal with no S-curve (jerk limit), so lowering acceleration is about all that helps
  - After a move, wait for the shake to settle before shooting (§2)
- Frame: V-Slot 2040 × 1500mm

**Drive and steps_per_mm (1/8 step = 1600 steps/rev)**

| Axis | Mechanism | steps_per_mm |
|---|---|---|
| X | NEMA23, GT2 30T pulley, closed-loop GT2 belt pulls the gantry (2 motors X1/X2, squaring) | 26.667 |
| Z | GT2 20T, belt laid along one side of the V-Slot (not a loop), motor rides on the gantry | 40 |
| Y | SFU1204 ball screw (φ12, lead 4, L=1200mm). Homes at the top, travel is in the negative direction | 400 |
| A/B/C | Rotary axes, unit is degrees. Motor 18T → 96T gear (ratio 5.333). Herringbone gears (PLA-CF) | 23.704 steps/° |

- The vertical axis (Y) is a motor with a power-off brake (24V). The brake is controlled by FluidNC's stepper enable, with `idle_ms: 255`
- Microstepping is 1/8 on all axes. Not finer because speed and torque margin were prioritized
- Rotary axes may rotate continuously, so `hard_limits: false`. Homing uses optical slot sensors

**Controller**

- PiBot FluidNC ESP32 GRBL CNC Controller **V4.96 Pro** (the original V5.88 Ultra failed from a short around the limit terminals; switched to Pro)
- FluidNC required (grblHAL's web builder goes up to 4 axes)
- Engine is `I2S_STREAM`
- Self-made boards
  - `cnctmc-breakout`: distribution from PiBot → LAN (RJ45). One port per motor. pin 1=Vio, 2–4=motor signals, 5–7=GND, 8=LIM. The C channel's STEP/DIR/EN are buffered by an SN74HCT125N
  - `cnctmc-mounter`: driver board for one motor (TMC2208; only the vertical axis (Y) uses a TMC2209 in standalone StepStick mode)
- X1 connects directly to the PiBot onboard socket; X2 onward go breakout → mounter

**PiBot sockets and the real hardware's axes (factory slot assignments rearranged)**

The left column is the PiBot socket name. FluidNC axis names X/Y/Z/A/B/C are assigned to match world, as in 3.0.

| PiBot socket | Real hardware axis | Limit |
|---|---|---|
| X | X1 (motor0) | gpio.33 (N.C. switches at both ends in series) |
| Y | X2 (motor1, squaring) | gpio.32 (+ end only) |
| Z | Z (carriage) | gpio.35 |
| A | Y (vertical axis) | gpio.34 |
| B | A (tilt) | gpio.39 |
| C | B (pan) | gpio.36 |
| (7th axis) | C (roll) | MS3 I2SO lines of the spare Y/Z/A sockets (STEP i2so.6 / DIR i2so.11 / EN i2so.14), limit gpio.2 |

- X homes in the + direction, `mpos_mm: 1000`. Both X1/X2 use `limit_pos_pin`
- N.C. switches on the other axes use `limit_all_pin`. Polarity (`:low`) is decided per pin by looking at `Pn:` after wiring

### 3.2 Mill (Originalmind KitMill AST200, on loan as sponsorship)

- Table: X 425.8mm × Y 134mm, T-slot width 11mm, pitch 65mm, M8 T-slot nuts
- Motors: NU2M-056NS (unipolar 6-wire, 2A/phase, ~1.0A RMS in bipolar series). Built-in 24V/300W supply
- Controller: PiBot FluidNC ESP32 GRBL CNC Controller V4.96 Pro (a separate unit from the Box Rig's), onboard TMC2209
  - **SpreadCycle required when cutting** (StealthChop loses steps under load)
- Spindle: brushed DC 24V/100W. Driven by a Pololu G2 High-Power Motor Driver 24v13
- Dust collection: PiBot MOSFET output → the dust collector kit's J7 optocoupler input. Assigned to FluidNC's coolant output (M8/M9) or user output (M62/M63), turned on/off inside the cutting G-code. Not handled by the shot sequence
- Workholding: self-made vise using Misumi TAKPS8 eccentric clamps
- Collets: Φ4/6/8 (max Φ8)
- Subject: blocks (roughly 60mm tall, need not be uniform). Material is not fixed (styrofoam, resin, wax, aluminum, wood, etc. Not limited to laminations of different materials). Appending blocks is §7
- End mills: cheap carbide upcut for roughing, Japanese-made ball end mills for finishing

### 3.3 LED lighting (4 faces around the Box Rig)

- WS2815 (DC12V, RGB, 30 LEDs/m). Cut to 1400mm, zigzag layout, up to 10 strips per data line
- 8 data lines (2 per face: L1/L2/B1/B2/R1/R2/F1/F2)
- Self-made boards
  - `ws-fanout`: 8-line output from an ESP32 (NodeMCU ESP-32S). Level shifter SN74HCT32N, series 330Ω. GPIO16/17/18/19/21/22/23/25 → L1/L2/B1/B2/R1/R2/F1/F2
  - `ws-uturn`: strip turnaround and 12V injection
- Firmware: PlatformIO/Arduino, FastLED RMT 8ch
- **Communication with koma**: koma imports a framework-independent TypeScript WebSerial sender module
  - Custom binary protocol (`LINE` partial update / `SHOW` latch + ACK after output / `FILL` / `INFO` / `SET`). Adalight is not used
  - 921600 bps, via CP2102. ~9–10fps for full-wall updates (enough for stop motion)
  - If bandwidth runs short, move to an ESP32-S3 or a Wi‑Fi bridge
- The ESP32 and the LED 12V supply share GND

### 3.4 Power

- LED: 12V (Cosel PLA600F-12 + 300W)
- Motors: a separate 24V system. Trunk lines for PiBot (X1), X2, Y/Z/A/B/C branch at the carriage
- The LED ESP32 and FluidNC are separate boards

### 3.5 Connection to the PC

- The 2 FluidNC units and the LED ESP32 all connect by **WebSerial**. The camera is WebUSB (Tethr)
- One tab of the shooting UI on one PC holds all devices (for both WebSerial and WebUSB, one port can be opened by only one tab)
- The 2 PiBots use the same USB-serial chip, so they cannot be told apart by USB VID/PID. After opening the port, query FluidNC (`$I` build info, the config's `name:`, etc.) to determine which machine it is. Set a different config `name:` per machine
- Permitted ports are available from `navigator.serial.getPorts()`, so after a reload or restart it can reconnect without picking again
- G-code is streamed by sending one line and waiting for `ok` (so FluidNC's receive buffer does not overflow). State is fetched periodically with the `?` realtime command
- Uploading config.yaml is done in FluidNC's WebUI as before (§4. XModem over serial corrupts data)

---

## 4. Known pitfalls

### FluidNC (v3.9.9)

- In YAML, an inline comment after a value is a parse error (`#` at line start is fine)
- With the I2S engine (STREAM / STATIC) all step pins are I2SO. gpio step pins are rejected
- The `i2so:` section of the factory YAML is required. Without it, panic at boot
- Unconnected PiBot limit inputs float, so `Pn:` without a switch is unreliable
- If any axis's limit reads as active, all homing is rejected with `ALARM:12` (Ambiguous limit switch touching). Set unwired axes to `NO_PIN`
- Config transfer by XModem over serial corrupts bytes at random (giving cryptic errors like `Key cycl`). Upload config.yaml with the WebUI file manager, and read it back to check before restarting

### Hardware-related

- The Vio polyswitch (0.5A) on cnctmc-breakout tripped when a TMC2208 was inserted backwards and its resistance never recovered (Vio drops to ~3V). Replaced with 1.1A hold. The backwards-inserted TMC2208 was discarded
- cnctmc-mounter v2.1: unless the `ENABLE_HALL` solder bridge is closed, G does not go to GND (it floats). `LIM2` is on the hall IC's GND return side and is not a signal path

---

## 5. Relationship to the `main` branch

- License is GPL-3.0, same as koma
- Changes for the artwork are made on the `addsub` branch. `main` stays general-purpose koma
- Things not specific to the artwork (Tethr fixes, generic UI, generic WebSerial and FluidNC communication layers, the layers and storage structure of §14, etc.) are split into commits in units that can later be brought into `main`. Do not mix them into the same commit as artwork-specific changes
- Artwork-specific things (the shot sequence, axis assignment, LED layout, loading paths from previz, the exhibit screens of §15) stay within the `addsub` branch
- After the exhibition, acquisition of this system (software package and source, rig design data) by the museum as part of the work is under discussion. Keep the `addsub` branch in a state where tags and releases can be cut, so that a version whose identity the artist guarantees can be fixed

---

## 6. Open issues

- The concrete format of the files Houdini writes to `previz/` (13.1)
- Fault handling (lost-step detection, capture failure, LED ACK timeout), and the procedure for a helper to recover while the artist is away
- How much of the detection/correction of positional offset using the park frame and fiducial markers the software should take on

---

## 7. Appending blocks

- The mill's cutting height is limited to 100mm, so at most 2 tiers are ever on the table
- Block heights need not be uniform (roughly 60mm). What matters for coordinates is not the number of blocks but only the **total height = film lift (mm)** of the blocks appended below A. The LED tier shift is also expressed by shifting the sample position from the unfolded image by the lift (§8), so it need not align with the LED pitch (33.3mm) or be a whole number of pixels
- The next block can be loaded once the remainder of the upper tier + the next block's height ≤ 100. The swap threshold is decided in operation (roughly 20–40mm)

### 7.1 Coordinate system

- **film coordinates**: same orientation as world (Y-up), with the origin at a bottom corner of the first block A. As cutting progresses, the working surface moves **down** within film coordinates
- The second block B is below A (Y = −h_B to 0). Later ones are stacked downward in order
- **world Y = film Y + filmLift + height of the film origin**. `filmLift` is the total height (mm) of the blocks appended below A, held in `project.addsub.filmLift`. Seen from the table, each added tier lifts the film world by that block's height. This is why the camera and LEDs rise in world coordinates
- LEDs are shifted by filmLift (§8)
- Cutting paths are also held in film coordinates
  - CAM is Fusion 360. The exported G-code is not edited
  - The WCS origin of the Fusion setup is placed at the film coordinate origin (bottom corner of block A), with axis directions matching the mill (the mapping in 3.0). The G-code contains only WCS-relative coordinates and the `G54` selection
  - Before streaming each frame's G-code, koma sends `G10 L2 P1 X.. Y.. Z..` as a separate command, setting the G54 origin to "where the film origin currently is on the mill" (**only when "Set G54" in the Cut panel is on**. Off by default; see implementation note "cut overwriting G54"). When a tier is appended, this Z rises by filmLift
  - So the G-code does not need re-exporting after appending
  - Confirm that the Fusion post processor does not rewrite the origin with `G10` or the like

### 7.2 Swap procedure

1. Stop when the remainder of the upper tier is under 20mm
2. Put only the whole next block on the table
3. **Replay pass**: automatically reshoot all existing frames with the recorded camera pose, exposure and LEDs, lifted by the filmLift difference
4. Join the remainder of the upper tier on top
5. Resume from the next frame (the camera is higher by the appended block's height)

### 7.3 What koma has to do

- A replay pass is held as 1 block = 1 layer (the "reshoot" layer of §14)
- filmLift is updated by "Append Block…" (enter a height and add it), or by an aim button that measures it by touching the tool tip to the joint surface (= the current film origin) with millOffset calibrated. Measuring absorbs the glue layer and dimensional error better
- Estimate the time a replay pass takes
- Check how many tiers are possible within the stroke of the Box Rig's vertical axis (Y)
- Leave progress in the project so it can resume when stopped midway

---

## 8. Recording and reproducing LED lighting

**(2026-10-02) The feature of specifying lighting by an unfolded image was removed from koma** (implementation note "Removed LED image specification"). Lighting is output by faces / Houdini live / manual fill, and the RGB of every pixel sent is recorded per shot. Below is a record of the original concept.

- Each frame's LEDs are held as **an unfolded image of the 4 faces**. This is the source data for that frame's lighting
- The image is drawn in film coordinates. For the tier shift (§7) it is made longer downward than the physical LED range (the margin is the planned maximum filmLift)
- When sending to the real hardware, the image is shifted vertically by filmLift and the color at each pixel's position is picked
  - Pixel (LED) positions do not align with image pixel centers, so interpolate moderately (bilinear, or an average over an area about the LED pitch)
  - Block height and the LED pitch (33.3mm) do not align, but since colors are picked by interpolation this is not a problem
- **Placement map**: a table of each pixel's coordinates on the unfolded image (face, horizontal position, film Y) in ws-fanout line order. Generated from: strip 1400mm, zigzag at 100mm spacing, 33.3mm pitch, turnaround positions
- The RGB sent can be recomputed from the image, placement map and filmLift, so only the image and the placement map version need saving
  - (changed 2026-10-01) Shots are also taken with lighting that has no image (faces / Houdini live / manual fill), so the RGB of every pixel sent at capture is also recorded per shot (implementation note "LED record of shots")
- The AE composition is made as the 4-face unfolded image and exported as an image per frame

### 8.1 Realtime preview from AE (candidates)

1. Syphon → virtual camera → `getUserMedia`. Easy, but goes through compression and color conversion
2. Receive Syphon in aux-manager and stream over WebSocket. Needs a native module
3. Export an image sequence for the LEDs (non-realtime)

1 for preview; for production, the sequence determined by frame number (3) is reliable. How to output the AE viewer to Syphon (plugin or screen capture) is unverified.

---

## 9. Casting the live view

Show the live view on another device within the museum LAN (outside the museum is postponed).

- For webcam / UVC, the `getUserMedia` MediaStream can be used as is
- For the fp connected directly over PTP, draw the JPEG to a canvas and use `canvas.captureStream()`
  - Draw when a frame arrives (rAF stops in background tabs)
  - PTP bus load does not increase
- WebRTC: `addTrack`, specify `degradationPreference: 'maintain-resolution'` and `maxBitrate`
- For signaling, add a WebSocket to aux-manager. Within the LAN, host candidates alone suffice; no STUN/TURN needed
- The viewer is a static page with just a `<video>`

**Alternative**: relay JPEGs over WebSocket and swap an `<img>`. No re-encoding and a short implementation, so within the LAN this is easier to handle.

Viewing from outside the museum requires TURN, and the latest frame and state are sent in addition to the live view.

---

## 10. Camera head and center of projection

- The motorized head is mounted **upside down** at the end of the vertical axis (Y). FluidNC A/B/C = rx/ry/rz = tilt/pan/roll
- The camera's XY is aligned with the rotation axes. Along the optical axis, the center of projection (entrance pupil) is offset from the center of rotation by distance d (the camera faces −Z, like a Houdini camera)
- The structure is an ordinary 3-axis gimbal turned upside down. From the outside (the side near the vertical axis) in order:
  1. **Pan** (B): about the vertical axis (Y axis)
  2. An L-shaped arm comes down to **roll** (C): about the optical axis (Z axis)
  3. **Tilt** (A) between two arms projecting forward: about the X axis
- So R = R_pan · R_roll · R_tilt (multiplied from outside to inside)
- In terms of Houdini's rotation order (the order applied first, on fixed axes) this is `xzy`. If the previz camera uses this rotation order, the channel values correspond directly to the head angles
- Gimbal lock occurs at roll ±90°. Roll is used only in small amounts, so no practical problem
- Whether each axis's rotation sign matches Houdini (not flipped by the upside-down mounting) is to be checked on the real hardware

### 10.1 Inverse kinematics

- o = (0, 0, −d) (offset of the center of projection in camera coordinates. d > 0 means in front of the center of rotation)
- Center of rotation c = p − R · o (p is the previz center of projection, R is the camera's orientation)
- Box Rig XYZ = c + (0, filmLift, 0) + machine offset (found in step 3 of §12)

How to find o and the machine offset is in §12. The same cube can also be used for detecting park frame positional offset. Analysis is done entirely in the browser with OpenCV.js or similar.

---

## 11. UI

- Do not make custom UI or styles. Match Tweeq's components and overall style as far as possible. Missing parts are added on the Tweeq side (in a form that can go back to `main`)

### 11.1 Overall direction

- Replace `main`'s display around the Vive Tracker (libsurvive / aux-manager) with jogging for the 2 CNCs and a 3D preview
- 3D view
  - Current position of the mill's head (spindle)
  - Current camera pose, and the trail of camera positions of shot frames
- Right pane: status of each CNC (FluidNC state, coordinates, alarms) and ordinary jogging
  - Mill: 3 axes (X/Y/Z)
  - Box Rig: 6 axes (X/Y/Z + camera rotation A/B/C)

### 11.2 Jogging in the 3D view

- Show solid arrows in 6 directions from the target (head / camera); click or drag to move it
- Arrows are drawn rotated to match the view's viewpoint (oriented so they can be pressed from any angle)
- Camera rotation
  - A/B/C can also be turned directly per axis
  - The basic mode is **pan / tilt / roll relative to the current view**. View-relative rotation decomposes the target R in the §10 order (pan → roll → tilt) into A/B/C
  - Ideally the pivot of pan / tilt / roll can be the **center of projection (entrance pupil)** rather than the head's center of rotation. Correcting XYZ at the same time using o from §10 makes the picture swing without parallax

---

## 12. Calibration (wizard)

o and the machine offset used in §10 are found here.

- The wizard is launched from a command (command palette)
- koma automatically proceeds through rig moves, capture and analysis; all a person does is place the target and check the result

### 12.1 Target: a 3D-printed cube

- 60mm per side (same as the blocks). Two-color FDM print (grid of black round dots on white, 4×4 to 5×5 per face)
- Held in the vise for blocks. The vise's fixed-side face and bottom face are the reference, so the cube's result comes out directly in the block's coordinate system
- No dots on the lower part hidden by the vise jaws
- No IDs are embedded in the dots. Project a model of the cube onto the image from the rig's commanded pose and match each to the nearest dot
- Vary the dot count or arrangement slightly per face so that a face mix-up can be detected when the commanded pose is badly off
- Because of print warp and dimensional error, the positional relationship between faces is estimated first by shooting from all directions (bundle adjustment)

### 12.2 Initial values (from specs and CAD)

- Lens: Sigma 105mm macro. Sigma fp is 35.9×23.9mm / 6000×4000px, pixel pitch ~5.98µm → fx ≈ 17,500px at infinity
- A macro lens's effective focal length changes greatly at close range, so the value above is used only as an initial value and for sanity checks
- cx, cy start at the image center, distortion at nearly zero
- d = (head's center of rotation → mount face, from CAD) + (mount face → entrance pupil, measured)

### 12.3 Procedure

0. Preparation: lock MF at the same focus position as production (do not touch the focus ring afterwards), lock exposure, stop down to gain depth of field. Analysis uses full-resolution JPG
1. Intrinsics: 20–30 shots with the cube in the picture at various positions and angles → fx, fy, cx, cy, distortion. Reprojection error of 0.5px or less is the guide
2. Center-of-projection offset o: with XYZ fixed, swing rx / ry through 7 steps each → fit a circle to each image's center of projection C_i → the circle's center is the center of rotation, and center→C_i converted back to camera coordinates is o. Also swing rz and confirm C_i hardly moves
3. Aligning the Box Rig and the mill: with rotation fixed, 10–20 XYZ points → rigid transform (Kabsch) from commanded XYZ and estimated camera positions. Rotation is determined by the placement in 3.0, so what is found is mostly the translation t and the small rotation error from placement. The residuals also show errors in steps_per_mm and squareness
4. Verification: no parallax appears when swinging about the center of projection. Overlay a render at the previz pose by onion skin and the outlines match

- Exclude blurred dots from the centroid calculation
- If an estimate is far from the spec/CAD initial value, suspect a mix-up or detection error and stop
- Redo: 1 and 2 when the lens is changed or focus is changed; 3 after load-in and whenever the rig or mill has moved (also used for periodic checks during the exhibition)

---

## 13. Data tied to one frame, and previz

Each frame holds the following.

- Mill G-code (exported from CAM, the amount newly cut at that frame)
- previz image (for onion skin and comparison)
- Camera pose (film coordinates, §7) and camera settings (focal length etc.)
- LED unfolded image (§8)

### 13.1 Houdini writes directly into the koma project

previz is made in Houdini. Houdini writes the data above directly into the koma project folder.

- Houdini writes only to a dedicated folder inside the project (e.g. `previz/`). It does not touch koma's `project.json`. koma only reads `previz/`, keeping the writer to one side
  - e.g. `previz/frames.json` (camera pose and settings per frame), `previz/led/0001.png`, `previz/gcode/0001.nc`, `previz/render/0001.jpg`
- Back up the existing `previz/` before writing (copy to a date-stamped folder)
- So koma does not read partial writes, write to a temp file then rename
- koma detects changes to `previz/` and reloads (`FileSystemObserver`, otherwise polling. Same mechanism as 15.2)
- A koma project can live in either OPFS or a real folder, but addsub uses a real-folder project (so it is visible from Houdini and Dropbox)

**Direction of the focal length**

The lens is a 105mm prime, so focal length is not a value Houdini tells koma. Instead, koma writes the intrinsics measured in §12 (fx, fy, cx, cy, distortion) to the project, and the Houdini camera is matched to them.

- e.g. `calibration.json` (koma writes, Houdini reads)

### 13.2 Realtime communication between Houdini and koma

Separately from the file hand-off, have a path for checking on the koma side while editing in Houdini.

- Use aux-manager's WebSocket (§9) as a relay to connect Houdini (a Python WebSocket client) and koma
- Example uses
  - Switch koma's onion skin and LED preview to match the frame of Houdini's timeline
  - Make the Box Rig follow the camera being moved in Houdini
- Box Rig following moves the real hardware, so it happens only when explicitly turned on in koma, with limits on speed and travel range

## 14. Layers and storage structure

The content of this section is not specific to the artwork, so it is built in a form that can be brought into `main`.

### 14.1 Giving layers a kind

Until now they were just the sequence 1, 2, 3; give them a purpose.

- Production
- Test shot
- Imported (images brought in from outside koma, for previz and onion skin)
- Reshoot (the replay pass of §7 also goes here)

### 14.2 Storage folders

- (implemented 2026-10-16) A folder per layer: `<layer>/<project>_<layer>_0001.jpg` / `.lv.jpg` / `.dng` (changed from number-only names that same evening, layout 3), that layer's G-code in `<layer>/gcode/`, deletions in `_trash/<layer>/`. The folder name follows the layer name and is moved only when the name is confirmed. Details in CLAUDE.md "Asset storage", "Per-layer folders"
- Migrating existing projects: `scripts/migrate-layer-folders.mjs` (run with koma closed. rename only) or koma's command "Move Images into Layer Folders…"

### 14.3 Handling of `_lv` (resized images) (future)

- Stop saving `_lv` in the project as image files
- Make it a cache that persists resized images in OPFS or similar, keyed by a rough hash of the captured image (file size + the first few tens of KB, etc.; something computable extremely fast)
- Even if the cache is lost it can be rebuilt from the originals, so the project contains only captured images and metadata

---

## 15. Exhibit screens

Provide screens shown on the venue monitors, as a separate URL of koma.

### 15.1 Composition

- Playout machine: Mac mini, 2 monitors
- Screen A: loops the footage shot so far. Early in shooting, test shots are included too
- Screen B: a drawing-like layout of a recursively subdivided grid. Each cell shows the following
  - Metadata of the frame currently on screen A (capture date/time, frame number, layer kind = production / test / reshoot etc.)
  - The G-code currently being sent to the mill (so the executing line is visible)
  - 3D of the Box Rig and the mill (the 3D view of §11, used display-only)
  - Current camera input (live view)
  - QR code of the devlog (https://baku89.com/assembling-anew)
### 15.2 Implementation

- Build it as a separate route of koma
- **Handing over the captured data**: (changed 2026-09-27, see implementation note "koma-relay") the shooting machine's koma pushes a display copy to koma-relay, which lives on the Mac mini, and the exhibit screen reads it over HTTP. The Dropbox + folder picker method below remains as a fallback
- (Old plan) Sync the shooting machine's koma project folder to the Mac mini with Dropbox or similar, and read it directly from the exhibit screen with Chrome's File System Access API (`showDirectoryPicker()`)
  - koma on the shooting side uses a real-folder project (13.1)
  - Save the folder handle in IndexedDB so it can be reopened after a restart. Being asked for permission on every restart makes each morning's startup a chore, so use Chrome's "Allow on every visit" (persistent permission)
  - Set Dropbox to "Available offline" (online-only files can't be read)
  - A half-written file may be read mid-sync, so if JSON parsing fails, wait a little and read again
  - Detect changes with `FileSystemObserver` if available, otherwise poll every few seconds
  - Resized images (14.3) are created in OPFS on the Mac mini side
- When screen A's frame changes, screen B's metadata switches to match that frame
- Playback uses the resized-image cache of 14.3. Frames number in the thousands, so preload only around the playback position
- Hold the grid as data, a split tree (direction, ratio, content), so that pane contents can be swapped
- Generate the QR code in the browser

**Handing over the live view and CNC state**

The synced folder is enough for captured frames, but the live view, the G-code line being sent, and the current positions of the Box Rig and the mill are needed in real time. Dropbox sync is too slow, so they are sent from the shooting machine through the WebSocket relay of §9. A WebUSB camera and WebSerial devices can only be held by one tab, so the exhibit screen never touches them directly.

**Placement on 2 screens**

- Enumerate the screens with Chrome's Window Management API (`getScreenDetails()`), place a window on each monitor and make it fullscreen
- Permission must be granted the first time only

### 15.3 Startup and always-on display

- Powering on alone must bring up the exhibit screen. On the Mac mini, turn on "Start up automatically after a power failure", and a login item launches Chrome in kiosk mode and opens the exhibit screen
- Stop display sleep with both the Wake Lock API and the macOS settings
- The same layout is shown for 3.5 months, so as a burn-in countermeasure shift the whole thing a few px every few minutes (especially with OLED)

### 15.4 Open questions

- Until when test shots are included in screen A (switch by the number of production frames, or manually)
- Screen A's playback speed (18fps as in production?) and the loop range (all frames, or only the most recent)

---

## Implementation notes (as-built, as of the first commit 2026-09-24)

Current state of the `addsub` branch. Records the differences from the spec (the sections above) and the assumptions that need checking on real hardware.

### filmLift (2026-09-28, k_base removed)
- The old `kBase` (number of the bottom block, lift = 60·kBase) only works if block height is constant, so it was replaced with **`project.addsub.filmLift` (mm)**. Coordinates, LED, G54 origin, replay and recall all use only this mm value. Shots record `shot.filmLift` (the old `shot.kBase` is converted to 60·kBase by `migrateAddsubData` on load, `_trash` included).
- `project.addsub.blockHeight` is the default for "height of the next block to add" (initial value of Append Block…, the display cube in 3D).
- The exhibit's relay / project.json reading looks at `filmLift` and, if absent, converts from the old `kBase`.

### How commits are split
- Generic, can go back to `main`: `src/utils/fluidnc/` (WebSerial client, status/`$I` parsing, G-code builder, vitest), `src/utils/serialDiscovery.ts`, `src/stores/machine.ts` (`defineMachineStore` factory), `src/components/MachinePanel.vue`, `TitleBarMachineConnection.vue`, the project store exposing `directoryHandle` and cloneDeep of the defaults on open.
- Work-specific (stays in this branch): `src/addsub/**`, `src/exhibit/**` + `exhibit.html`, the integration in `App.vue`/`TitleBar.vue`, the `dev_modules/ws-fanout` submodule, removal of the Tracker UI.

### Device connection (§3.5)
- The 2 FluidNC boards are identified by `[MSG: Machine: <name>]` in `$I`. **Set `name:` in config.yaml to `AST200` (mill) / `BoxRig` (Box Rig)** (the defaults. Changeable with each panel's config `machine.<id>.fluidncName`).
- **If no name matches, "anything Grbl-like = the mill"** (2026-09-28): `MachineDefinition.fluidncFallback` (set on mill). `findOwner`'s order is name match (wins even if already connected → rejected in that case) → a machine with no name specified → the fallback machine. Unnamed boards, plain Grbl and old config.yaml also land on mill (the log says "Taken as … because "<name>" matches no machine name"). BoxRig is name match only.
- **Whichever Connect… button you pick from, it reaches the right device**: `requestSerialPort(preferred?)` (`utils/serialDiscovery`) probes the chosen port in the order preferred family → all other families (FluidNC / LED Wall) and returns `{status, family}`. If it connected elsewhere, the panel you pressed shows "That port is the LED Wall — connected it there" etc. The command palette has `Connect Serial Device…` (no preferred) and `Rescan Serial Ports` (`discoverSerialPorts()`). Manual selection ignores past rejections and re-probes; background discovery respects rejections. `SerialFamily` requires `label`.
- **Hardening of connection handling (2026-10-01, unverified on real hardware, vitest `serialDiscovery.test.ts` only)**: (1) The ownership table `owners` is checked against `SerialFamily.holder(port)` (name of the device that family currently has open on that port, null if none), and unbacked records are dropped. (2) A probe is cut off after 12 seconds (`port.open()` / `close()` have no timeout, and when one port didn't return, `running` never ended and every later Connect stayed stuck at "Connecting…"). A cutoff is `{status:'rejected', stuck:true}`. (3) If background discovery connected the same port while you were picking it, it is `adopted`, not `owned`. (4) Error text is consolidated in `serialRequestError()` and shows the port's identity (`describeSerialPort` = chip name + VID:PID, e.g. `CP210x 10c4:ea60`) and the name of the device holding it (`Box Rig` / `Mill` / `LED Wall`). (5) `Rescan Serial Ports` clears rejections before rescanning (it can pick up a board whose USB was plugged in first and powered later). (6) ws-fanout's `WebSerialTransport` also closes the port when the read loop ends by itself (unplugging etc., when the readable is gone). Previously it only emitted the disconnect notice and left the port open, so the LED could not be reconnected until a reload (`sender/test/serial.test.ts`). On non-fatal errors such as framing / break / overrun it does not close but reads again (2026-10-02, "The LED board remembers the last frame" below).
- **Connecting to a board in Hold (2026-10-01)**: During Hold / Door, FluidNC only answers realtime characters (`?` `~` `^X` etc.); line commands, `$I` included, are neither executed nor answered with `ok` (v3.9.9 `Protocol.cpp`: the main loop that executes lines is stopped inside `protocol_exec_rt_suspend()`). Sending `!` while Idle also puts it in Hold, so reloading after `stop()` / ESTOP left both machines in Hold, and previously `$I` timed out → rejected as "not FluidNC" → Resume / Reset can't be pressed without connecting, so the only way out was power-cycling.
  - `identify()` does not send `$I` if `?` returns Hold / Door (a held-back line runs after release, and that late `ok` becomes the reply to another line).
  - **When picked from the machine's panel / the title bar's Connect…**: provisionally connect to that machine as "unidentified" (`machine.unidentified`). The panel shows Resume / Reset, and line commands (`send` / `stream`, jog, homing, unlock) are refused. Once out of Hold, wait 300 ms then `$I` (`confirmIdentity`) → confirmed if it is this machine; if it is the other machine, disconnect and discovery hands it over (the picker can't tell the 2 boards apart, so even if mixed up it goes to the right side after release).
  - **Background discovery / a pick from elsewhere**: close without connecting, and the probe returns `{undecided: text}` (the third answer of `SerialProbeResult`). It doesn't count as a rejection, so the next discovery asks again. It is not passed on to the remaining families such as LED. The unconnected machine's panel shows "a board is in Hold, pick it with Connect… and resume / reset".
  - `lastError` is also shown in the title bar popup (previously it silently went back to "Not connected").
  - **Limit alarms (critical alarms) are handled the same way (2026-10-25)**: During a hard / soft limit alarm (`ALARM:1` / `ALARM:2`), FluidNC **processes no line other than reset (Ctrl-X) and `?`** (the critical event loop in `Protocol.cpp`). koma asks the machine type with `$I` on connect, so once the Box Rig alarmed on a soft limit and then disconnected, every reconnect had `$I` unanswered → rejected as "not FluidNC" → entered the rejections so background discovery gave up too, and **it could not be connected until power-cycled** (happened on real hardware. Ordinary Alarms such as a homing failure answer `$I`, so it doesn't happen there). Now, even with `$I` unanswered, if the state is Alarm it becomes the same "unidentified provisional connection" as Hold: picking from the panel / title bar Connect… shows the Reset button (Resume is meaningless but harmless), background discovery is undecided (not counted as a rejection) and shows guidance in the panel. While unidentified + Alarm, `$I` is not repeated (`identityWaitsForReset`); the Reset banner (`reset` event) releases it and `confirmIdentity` → identified → from there it is an ordinary Alarm, so Unlock / homing. **The cause of the disconnect itself** (real-hardware log: koma's "Disconnected" right after `ALARM:2`, no banner) was that `FluidNCClient`'s read loop treated every `reader.read()` rejection as "the device is gone" and called `close()`. Web Serial also rejects `read()` on **non-fatal errors** (framing / parity / break / overrun) and provides a new `readable` (fixed in ws-fanout's `WebSerialTransport` on 2026-10-02). We believe it was caused by the noise of all drivers and the Y brake dropping at once on the limit alarm. Now, as in ws-fanout, if `port.readable` remains it reads again and keeps the connection (`readError` event, log "Serial read error (noise on the line) — still connected"). It closes only when `readable` is gone.
  - **Fix for misjudgment, and automatic provisional connection (2026-11-03, `src/utils/fluidnc/identify.ts`, vitest)**: Previously, during Alarm, `$I` failing **for any reason** was treated as a critical alarm (the banner from the reset on opening the port dropping the in-flight line, `ALARM:N` or `error:N` cutting in, etc.). Now **only a timeout (silence)** is taken as critical / Hold; other failures and an `ok` with no content are re-asked up to 3 times at 300 ms intervals. Furthermore, even for a board that can't name itself, **if among the waiting machines exactly 1 was last identified on the same USB chip (VID:PID, config `machine.<id>.lastPortId`), or if only 1 machine is waiting**, background discovery also connects provisionally (`likelyOwner`. Only Reset / Resume work; confirmed by `$I` after release, handed over if wrong). The Box Rig is CP210x and the mill is CH340, so they can be told apart. The old guidance appears only when never identified or undecidable. Checked with headless Chromium + 2 fake FluidNC boards (which hold lines without answering during Hold): the guidance at startup, provisional connection → Reset / Resume → identification, mix-up → handover to the other, jog disabled while unidentified. **Unverified on real hardware** (a config that goes to Alarm after `^X`, the Door state, the case where an old line's `ok` comes back right after release).
- **USB on the PiBot V4.96 Pro (from the vendor's page, unverified on real hardware)**: The USB-UART is "CP2102-class". It has the same VID:PID as the LED's NodeMCU (CP2102), so the 3 boards can't be distinguished in the picker or by `describeSerialPort` (macOS's `cu.usbserial-…` also changes with plug-in order). Probing is the only way to tell devices apart. The board has a **USB 5V test jumper**; when fitted, the board runs on USB 5V (for bench tests). It is specified to be removed before connecting the 12–24V main supply. With it removed, plugging in USB alone does not run the ESP32.
- All ports from `navigator.serial.getPorts()` are opened in turn at startup and on the `connect` event, identified, and handed to the matching machine. The LED (ws-fanout) is identified by PING/INFO with the same mechanism. Opening a port can reset the ESP32, so each port is opened only once (`serialDiscovery` arbitrates).
- Sending is 1 line → wait for `ok`. Realtime (`?` `!` `~` `^X` `0x85`) is sent separately as raw bytes. `waitIdle` waits until Idle is seen 2 times in a row (`ok` means "entered the planner", and the first Idle right after it is not trusted).

### previz/frames.json (provisional decision for the open question of §13.1)
```json
{
  "version": 1,
  "fps": 18,
  "paths": {"gcode": "gcode/%04d.nc", "render": "render/%04d.jpg"},
  "frames": [
    {"frame": 1,
     "camera": {"position": [x, y, z], "rotation": [x, y, z, w]},
     "cameraConfigs": {"aperture": 8},
     "gcode": "gcode/0001.nc", "render": "render/0001.jpg",
     "cut": true}
  ]
}
```
- `position` is film coordinates in mm, the center of projection (entrance pupil). `rotation` is a quaternion; `"angles": {"tilt","pan","roll"}` (degrees) is accepted instead.
- `paths` is the default pattern when omitted (`%04d` = the value of `frame`). A frame's own `gcode`/`render` take priority. `"cut": false` means no cutting. `led` / `ledTopFilmY` (lighting images) were removed 2026-10-02 and are ignored if present.
- On the koma side, timeline frame + `project.addsub.previzFrameOffset` = previz `frame`. Watched with `FileSystemObserver` if available, otherwise polled every 3 seconds. A parse failure is taken as half-written and retried.

### Sequence (§2)
- `src/addsub/stores/sequence.ts`. Steps: `(rig ∥ led) → cut → extend → settle → capture → park → retract` (rig / led moved to the front 2026-10-16. Spindle stop and retract are in the CAM's G-code, so they are part of `cut`. The rig move and the LED are separate devices, so they run in parallel). After each step completes, progress is saved to `project.addsub.sequence` (frame / step / done / status / returnPosition). "Resume" in the panel resumes from a chosen step.
- `cut` (if `cutSetsWorkOffset` is on) first sets the G54 origin to `filmOriginMill(filmLift)` with `G10 L2 P1`, then streams the G-code. The table position before `extend` is saved to `returnPosition` and restored by `retract`.
- `stop()` = abort + feed hold on both machines. **ESTOP** (red button in the title bar / command `estop` / `shift+escape`) = feed hold + spindle stop (0x9E) on both machines at once, even when no sequence is running. Recovery (`~`/`$X`/reset) is from the machine panel.
- Sigma fp capture uses App.vue's `shoot()` as is (`sequence.registerCapture`). Park reference shots go into the layer of kind `park` (created if absent).
- **Replay pass (§7.2)**: `startReplay(range)`. Lifts the rig axes of recorded shots by `Δlift` (current filmLift − `shot.filmLift` at capture), restores the recorded LED pixels as is, reapplies the exposure, and reshoots into a layer of kind `replay` labelled `Replay +<lift>mm` (rig ∥ led → settle → capture).
- **Layers (implementation of §14.1)**: A layer is "a named independent timeline (sharing frame numbers with the main timeline)", and any number can be created (`project.layers[i] = {id, name}`, index = slot in `koma.shots[]`. Append only, no reordering or deletion). No function is assigned; test, replay and park are all just named layers. **Display information is a preset** `project.layerPresets[]` (`{id, name, layers: [{layerId, opacity, mixBlendMode}]}`, array order = display order (bottom → top), layers not listed are hidden), switched with `activeLayerPreset`. The Layers dialog (`command+shift+L` / clicking the layer name at the left edge of the Timeline) creates, renames and deletes presets, sets layer visibility / order / blend / opacity, adds layers, and sets the capture target. The timeline and preview composite in the active preset's order (`compositeLayers`). **The "clicking below the image adds a layer" behaviour was removed** (↑↓ move in display order). Old files have the layers' opacity/blend migrated to a "Default" preset.
- **Layer deletion and the order of the list (2026-10-01)**: A layer is a storage slot (index = position in `koma.shots[]`, also part of file names), so **deletion only marks the slot** (`layer.deleted`). Shots, files and plans stay as they are; no renumbering and no file moves. A deleted layer disappears from all presets, the timeline, the Park layer choices, the relay push, and the exhibit (previz filling gaps in the main timeline, other takes, that layer's `_trash`). Delete with the trash can on each row of the Layers dialog; Restore in the "Deleted" section below brings it back (it returns hidden at the top of every preset). The main timeline (layer 0) can't be deleted; if the capture slot was on the layer, it moves to the main timeline at the same frame. Not undoable. **Disk space is not freed** (permanent deletion is not implemented).
  - A preset's `stack` (the order of all layers including hidden ones, with `hidden`) is the source of truth, and `layers` (visible only) is derived, rebuilt from it every time. Old builds (such as the exhibit being served) read only `layers`, so they work as before. Toggling Show only flips `hidden`, so **rows don't move** (previously hiding removed the layer from the preset, and showing it again reinserted it at the top with blend / opacity lost). Reorder by dragging the handle at the left edge of the row (changed from chevrons 2026-11-03. Works on hidden rows too). For old files, layers not in a preset are added hidden at the top.
  - **Only layers with Show on in the "Exhibit" preset appear in the exhibit** (reconfirmed 2026-10-15). `addLayer` added new layers hidden in every preset other than "the preset active at creation", so `261001_carve-test`, created under another preset, and `VICE_pole main`, which was left out when Exhibit was created, did not appear on the exhibit screen (the lv had reached the relay and was dropped by `exhibitLayers()` on the exhibit side). For existing layers, switch to the Exhibit preset in the Layers dialog and turn Show on. **New layers now also enter the preset named "Exhibit" with Show on** (`isExhibitPreset` in `project.ts addLayer`. The same convention as the exhibit side treating it specially by name).
  - **The main timeline (Main = layer 0) and the previz gap filling also follow the Exhibit preset** (2026-10-16 night): until then "1. main timeline" in `frames` always played Main without looking at `allowed` (only takes were filtered by Exhibit). Hiding Main in Exhibit stops the whole main timeline from playing (the gap-filling previz doesn't appear either). Note that when it looks like "a layer outside Exhibit is being played", first suspect that **the exhibit machine's display copy (the relay's `project.json`) is stale** or that **the exhibit machine's build predates 2026-10-01 (doesn't know `deleted`)**: a deleted layer disappears on the koma side, but the push only happens on a save while koma is connected to the relay. Compare `layers[].deleted` and the Exhibit preset in `curl http://koma-exhibit.local:7777/project/project.json` with the local project.json.
  - The exhibit showing previz is a separate mechanism from the "Exhibit" preset (a layer with previz in its name, or the layers of the "Previz" preset, fill the unshot frames of the main timeline). To keep it off the screen, delete that layer.
  - Verified (scratch Chromium): row order unchanged when toggling Show, deleting from the UI → disappears from presets and display / shots remain / capture slot moves to the main timeline, persists after reload, Restore, exhibit take count 7 → 4 (the 3 previz gap fills disappear).
- **Test shots**: "New Test Shot…" creates a named layer and moves the capture slot to the current frame of that layer. Manual shooting and the sequence both proceed along that layer. Park shots go to the "Park layer" of the Shot Sequence settings (auto-creates "Park" if unset); the replay pass creates `Replay +<lift>mm` and saves its id in the progress. The folder split of §14.2 was implemented 2026-10-16 (CLAUDE.md "Asset storage").
- **LED**: There is no per-frame lighting specification (the follow mode `followCapture` was removed 2026-10-02). Work light in `led.mode` temporarily sets all white, and `leaveWorkLight()` returns to the mode before it was turned on (a `workLight` toggle until 2026-10-16). The sequence's `led` step turns the work light off, resends the wall buffer and waits for the ACK (`led.ensureShown()`. Does nothing if the wall is not connected).
- **Continuous shooting In → Out (2026-10-01)**: `sequence.startRange()` (Run "In → Out (a–b)" in Shot Sequence / command `sequence_run_range`). From the in to the out of the preview range, runs the normal sequence one frame at a time on the capture layer and stops at out. Frames that already have a shot are reshot (the old shot goes to `_trash`). The existing behaviour of the out-point moving to the capture cursor on every shot is undone during a range run: the original range is restored every frame and at the end. If stopped midway, Resume continues the remaining range (`progress.range`). It stops on reaching a frame with no plan / previz (same as Continuous).
- **settle = fixed wait + until the live view is still (2026-10-01, `src/addsub/motion.ts`)**: `settleMs` is the minimum that is always waited. With `settleStill` (default on, "Until Still" in Settings), it keeps waiting after that until the difference between consecutive live view frames (mean absolute difference of 160×108 grayscale) stays at or below "the still level × 1.5" for 1 second, and is cut off at `settleMaxMs` (default 20 seconds) and shoots (with a warning). The still level is measured for 0.8 seconds just before moving the rig, and during a run is updated **only downward** (so the baseline doesn't loosen from the previous frame's residual sway. Remeasured after a cutoff). If there is no live view or it isn't updating, only the fixed wait applies. The running message shows `motion 0.82 (still ≤ 0.60)`, so check how well it works there.
  - Checked without hardware (fake rig + a live view with damped oscillation): where a fixed 2 seconds shot with 3.6 px of residual amplitude, waiting for stillness gives ~7 seconds and 0.4–0.5 px. **Whether the threshold is right for the real hardware's live view (noise, LED flicker, PTP fps) is unverified**. If it is too strict (waits to the cutoff every frame), turn it off and lengthen `settleMs`. The constants are `STILL_FACTOR` / `STILL_HOLD_MS` in `sequence.ts`.

### Work coordinates (cncjs style)
- MachinePanel shows **Machine (MPos) and Work (WPos)** per axis, with "zero here" and "set value" on the Work side (both `G10 L20 P1`; only the offset changes, nothing moves). The "Zero all here" / "Go to 0" row was removed 2026-10-02 ("MachinePanel axis cells" below). For the rig, all numbers a person reads or types are work coordinates (2026-10-02, "The Box Rig is handled in Work coordinates" below). With "Set G54" on, the sequence resets the mill's G54 to the film origin with `G10 L2 P1` every frame, so a zero set by hand is overwritten when shooting frames.
- Calibration shortcut: the crosshair button of "Mill offset" in the Shot Sequence settings = pressed with the tool tip at the film origin (bottom corner of block A, table at the shooting position), it fixes `millOffset = filmOriginWorld + [0, filmLift, 0] − cycle(mpos)`. The crosshair button of "Film lift" is the inverse: after millOffset is fixed, touch the joint surface and it measures `filmLift = mpos.z + millOffset.y − filmOriginWorld.y`.

### Displaying the toolpath (G-code)
- Parser `src/utils/fluidnc/toolpath.ts` (G0–G3, planes, G90/91, G20/21; G53 is skipped; arcs become polylines; with line numbers; has vitest).
- **The exhibit's G-CODE pane** (in the manner of the catalogue's `gcode-viz.psd`): draws the NC of the frame now on screen on a 2D canvas in a slowly rotating perspective projection, as thin lines (cut = white 45%, rapid = gray 25%) + each line's G-code text placed at the end point of its move. Header lines (G90 G94 … M3) are stacked at the start point. The amount of text is thinned according to the pane's area. Resolving the NC: main-timeline / previz frames use `previz/frames.json`; takes on other layers use `project.addsub.layerGcode[layerId]` (`%04d` = that layer's frame). In vice-tests-2021, the 2021 files `render/<scene>/<scene>_nc/<scene>.NNN_T?.nc` (frame NNN = 1-based, T is the largest one) have been imported to `previz/gcode/<scene>/%04d.nc` (pole / natori / bevel / arcwave / scifi / logo. arc2 and VICE_001 have none).
- G-code is not shown in the 3D preview of koma itself (user's decision). The lines on the exhibit side are drawn with WebGL (three.js LineSegments), 60fps even for a 14k-line file. Text is 1 per 200 lines.

### Coordinates and kinematics (§3.0, §7.1, §10)
- `src/addsub/coords.ts`, `kinematics.ts`. R = Ry(pan)·Rz(roll)·Rx(tilt); decomposition is `rotationToAngles` (gimbal lock at roll ±90°). IK/FK round trip verified in vitest.
- **Assumptions to check on real hardware**: the signs of the rotary axes (`calibration.rotarySigns`), the world position of the film origin (`filmOriginWorld`), `rigOffset`, `millOffset`, and that the mill is handled with `tableShiftWorld` as table-moving in both X and Y (AST200).
- The calibration wizard (§12) is not implemented. Values are entered by hand in Settings of the Shot Sequence panel.

### LED layout and the look of the Box Rig (§8, exported from Houdini)
**(2026-10-16) The LED layout was hard-coded in `src/addsub/led/layout.ts`. `led` in `set.json` is not read ("Hard-coded LED layout and the output mode radio" below). `geometry` is as before.** What follows is the record from that time.

`previz/set.json` (koma only reads it. Watched the same way as frames.json):
```json
{
  "version": 1,
  "led": {
    "layoutVersion": 1,
    "pitch": 33.333,
    "lines": [
      {"name": "L1", "pixels": [[x, y, z], ...]},
      {"name": "L2", "pixels": [...]}, ... 8 lines (ws-fanout line order L1 L2 B1 B2 R1 R2 F1 F2)
    ]
  },
  "geometry": [
    {"name": "rig",  "file": "geo/rig.glb",  "wireframe": true, "color": "#888888", "opacity": 0.6},
    {"name": "walls", "file": "geo/walls.glb"}
  ]
}
```
- `pixels` is, per pixel, **world coordinates [x, y, z] (mm)**. The former 4th value `u` (horizontal position on the unfolded drawing) and `imageWidth` were removed 2026-10-02. An old set.json that still has them can be read (they are ignored).
- `geometry` is display-only glTF (Houdini's ROP glTF, in mm). Rig, walls, mill etc., all optional. While absent, a parametrically generated cube outline is shown.
- Falls back to the generator in `led/layout.ts` only when `set.json` is absent. **Measured (2026-09-25): the wall is X 1831 × Y 1400 × Z 1991 mm; the tape is 1400 mm = the height, so it is mounted vertically; pixel pitch 33.3 mm; tape spacing 100 mm.** **Strip counts are held per line**: `project.addsub.led.layout.strips` (face → [line 1, line 2]. Defaults L 10 + 9 / **B 9 + 9** / R 10 + 9 / **F 10 + 10**. B and F are values the user counted on the real thing, L and R were not recounted, 2026-10-02). Strips are centered on the face, zigzagging top → bottom → top within a line. Layout… in the LED panel has `Strips L / B / R / F` inputs, so it can be fixed on the spot. Previously B/F were computed as width ÷ spacing = 18 strips (10 + 8), and koma sent nothing to the last 1 column of B2 and the last 2 columns of F2 (discovered when the board began remembering the picture and old colors were seen left on those columns). **A line configured shorter than the real one keeps old colors on its trailing columns. Configuring it longer does no harm.** 1 of F1's 10 strips actually wraps around to the L face side on the real thing, but the built-in layout puts all 20 on the F face at 100 mm spacing, so in the 3D view they stick out slightly past both ends of the F face (a difference in position only. Exact positions go in set.json). `stripsPerLine` left in old projects is not used. The firmware still has 420 pixels on every line (pixels from the 379th on of a 9-strip line don't physically exist); since 2026-12-06 the LED panel only errors when a firmware line is *shorter* than the layout ("Firmware lines too short"). The start side (`startSide`) and the wall's top Y (`topY` assumed = 1400) need checking.
- **(2026-11-29) Travel limits matched to the board, and the X soft-limit alarm after homing**: the board's `$CD` gives X `mpos_mm 500` / `max_travel_mm 1100`, Y `0` / `950`, Z `605` / `1100`, all homing positive with `soft_limits: true` (A/B/C `soft_limits: false`), i.e. soft limits X −600…+500, Y −950…0, Z −495…+605. koma's `RIG_LIMITS` is now `x [-550, 500]`, `y [-950, 0]`, `z [-495, 605]` (was X/Z ±550: the homed Z 605 was out of range and showed red; projects holding the old defaults are migrated). **Config bug on the board (not fixed yet, the user uploads config.yaml through the WebUI)**: after `$H=XZ` every move, even `A-90` alone, dies with `[MSG:INFO: Soft limit on X target:500.019]` → `ALARM:2`. Homing sets X to `mpos_mm` rounded to whole steps: 500 × 26.667 = 13333.5 → 13334 steps = 500.019 mm, above the 500 maximum, and FluidNC checks every axis of the target. Fix: `x: steps_per_mm: 26.666667` (the true 1600 / 60; gives 13333 steps = 499.987) or `mpos_mm: 500.03`; checked in float32. Workaround until then: jog X a step inward after homing.
- **Box Rig travel limits (machine coordinates, updated 2026-10-02)**: **X/Z are −550…+550 around the machine origin (center of the frame)**, **Y is 0…−950** (homes at the top, negative direction. −900 until 2026-10-02). `rigLimits = x [−550,550], y [−950,0], z [−550,550]` (`RIG_LIMITS` in `config.ts`). The default `rigOffset = [0, −1300, 0]` is a provisional value until the controller reports the Work offset ("The Box Rig is handled in Work coordinates"). Projects saved with the former defaults (0…1200 / offset [−600,−1300,−600], or Y −900) are replaced with the new defaults by `migrateAddsubData` (values the user edited are not touched). The Plan panel and the jog range follow this too.
- If the firmware's INFO and the pixel counts disagree, the LED panel shows an error.
### Exhibit screens (§15)
- `/exhibit.html`. `?screen=a` (loop playback, broadcasts the playback position over BroadcastChannel) / `?screen=b` (grid) / neither = both side by side. The folder handle lives in IndexedDB, `project.json` is polled every 4 s. Monospace throughout (Fira Code).
- **Screen A is "all takes"**: shots from every layer (main, test, replay, park), ordered **by capture time**, (**`_trash` is no longer exhibited**, user's decision 2026-12-07: frames trimmed from a take, e.g. VICE_logo 4 frames 28–79, kept showing up as "discarded takes". The relay push sends no `_trash` previews and empties `trash` in the pushed project.json, so even an older exhibit build drops them after the next save; `store.ts frames` no longer collects them either), **converted to MP4 in the browser with WebCodecs (H.264) + mp4-muxer** and looped smoothly in a `<video loop>` (the equivalent of ffmpeg with no native dependency). The video is cached in OPFS (keyed by a signature of the take list); when new takes arrive it is rebuilt in the background, at most once every 10 minutes. While encoding, or where WebCodecs is missing, it plays by swapping the `_lv` images. The playback position (video time → take index) is broadcast to screen B.
- **Screen B**: a split grid (FRAME = metadata of the take now showing: number, capture time, layer name / discarded take, exposure, k, rig axes; SEQUENCE; QR for the DEVLOG; LIVE VIEW (the large pane at the upper right); BOX RIG / MILL coordinates; G-CODE). The header shows `● LIVE / ○ OFFLINE` (shooting machine connection).
- **A→B sync (2026-09-28)**: A sends `{index, filename}` over BroadcastChannel (on change + a heartbeat every second), and B matches it against its own list **by filename** (`store.syncTo`). The two windows can hold different versions of project.json (right after a take is added, A is still playing a video encoded from the old list), so with the index alone they drift as soon as the main layer gains one frame. A also converts time → take with "the take list at encode time" (`videoFrames`) before matching against the current list. "Open A and B on two screens" opens with `noopener` (a same-origin popup shares the opener's renderer = the same main thread, so B's WebGL/decoding stalls A's video). `?relay=` / `?opfs=` carry over to the new window.
- **Load of the G-CODE pane (2026-09-28)**: previously, every time A advanced at 18fps B fetched that NC → parsed it on the main thread → made it deep reactive with `ref()` (segments of tens of thousands of elements behind Proxies) → rebuilt the geometry, dropping tens of ms per frame. Now `toolpath.worker.ts` parses in a Worker and returns Float32Arrays in three.js axes (transferable), `toolpathParser.ts` keeps an LRU(60) cache keyed by path, the Pane receives it in a `shallowRef`, and swaps are **throttled to 400 ms** (leading + trailing). The progress highlight during a cut only rewrites the color attribute (`setSent`). Measured (vice-tests, Playwright): running takes at 18fps, 12 file swaps in 12 s, rAF 60fps, 0 longtasks.
- **Choosing and restoring the source (2026-09-28)**: on startup it looks for a relay (**treated as a relay only when `/api/status` is JSON and has `capture`** — vite dev returns index.html with 200 for any path, so in dev it used to always count as a relay and neither `?opfs=` nor the remembered folder worked); if `sourcePref` in `localStorage` is `dir` the folder handle in IndexedDB wins, otherwise relay → `?opfs=` → remembered folder. If a relay is found, live state is subscribed to whatever the source (picking a folder does not drop the relay). "Use relay instead" in Setup switches back. In the `prompt` state after a restart, the first click / key on the page calls `requestPermission` (no need to find a button). Choosing Chrome's "Allow on every visit" makes it unnecessary from then on (Chrome 122+, offered on the re-prompt for a handle restored from IndexedDB). `navigator.storage.persist()` is also requested.

### Pausing screen A (2026-09-29)
- **Space pauses / resumes screen A**. The key is taken by `Exhibit.vue` (in any window), which sends `{type: 'toggle-pause'}` on BroadcastChannel `koma-exhibit`, and `ScreenA.vue` receives it (it also reaches another BroadcastChannel instance in the same window, so the path is the same whether pressed in the side-by-side, A-only or B-only window). Space while an input / button in Setup has focus belongs to that control.
- While paused, the `<video>` is paused and the image fallback stops advancing. The heartbeat announce continues, so screen B stays on that frame. The counter shows `❙❙ paused`.
- **Resumes by itself after 5 minutes** (`PAUSE_TIMEOUT`). Forgetting to resume does not leave the exhibit frozen.
- The video is not swapped while paused (it would jump to the start): `ensureVideo` does nothing, and an encode in progress that finishes is put in `pendingVideo` and switched in on resume.
- The ambient sound is not stopped (a loop independent of the picture).
- Verified (Playwright, vice-tests in OPFS): pause / resume with both the image fallback and the video, pausing from the B window and resuming from the A window, B stopping on the same frame. The 5-minute auto-resume and an encode finishing while paused are unverified.

### Ambient sound on screen A (2026-09-28)
- **(2026-12-04) Rebuilt from the V2 stems, +6 dB**: Max Cooper sent new stems (`10_addsub/src/audio/RecursionsPartsForBakuV2/`, 24 stems, 240.0 s = 124 bars at 124 BPM; V1 was 245.8 s, same start, no offset). The old `recursions_for-exhibit.wav` was found by least squares to be **`0cst Blips` + `t6 blips` at 0 dB + `49-Gormley Binaural` at −10.8 dB** (V1's Gormley 49–52 are V2's 55–58). Same recipe with V2: `amix` of `0cst Blips`, `t6 blips`, `55-Gormley…` (−10.8 dB) → −17.1 LUFS, peak +1.3 dBFS (source kept as `recursions_for-exhibit_v2.wav`, −1.3 dB, 24-bit). The mp3 is `-af volume=-0.6dB,alimiter=limit=-1.5dB:level=false:attack=1:release=50` → **−17.7 LUFS, true peak −1.2 dBFS** (6 dB louder than before; no headroom left, going further needs heavier limiting). Same filename. Supersedes the figures below.
- **(2026-11-29) Raised the loop by 10 dB** at the user's request: now encoded with `-af volume=-6.6dB` → −23.8 LUFS integrated, true peak −6.5 dBFS (the Setup slider was already at 100 %, so the file itself had to get louder; the slider on the exhibit machine now only turns it down). Same filename. This supersedes the −16.6 dB / −33.8 LUFS figures in the next bullet.
- **(2026-11-26) Replaced the audio**: a loop remade for the exhibit, `public/sound/exhibit-loop.mp3` (source `10_addsub/src/audio/recursions_for-exhibit.wav`, 4:06, 320 kbps). **Loudness is matched to the previous stem**: integrated (`I:` of `ffmpeg -af ebur128`) was −33.8 LUFS for the old one / −17.2 LUFS for the new wav, so it is encoded with `-af volume=-16.6dB` (result −33.8 LUFS, peak −16.4 dBFS). The volume in Setup on the exhibit machine can stay as it is. If the wav is remade, export with the same gain. The filename was changed to make sure caches are bypassed. What follows is the record of the previous stem.
- A stem with **only the click/percussion component** extracted from the Max Cooper track, `public/sound/exhibit-clicks.mp3` (4:59, 320 kbps, peak −3.9 dB / mean −37 dB; sparse, so quiet), is looped with `<audio loop>` in the window that carries screen A (`?screen=a` and the both-screens view). `src/exhibit/sound.ts` (`useExhibitSound`), On/Off and volume in Setup of Exhibit.vue (localStorage `exhibit.sound.*`, per exhibit machine), `?mute` forces silence. Not synced to the picture (independent loop).
- autoplay: the kiosk Chrome starts with `--autoplay-policy=no-user-gesture-required`, so it plays immediately. Where it is blocked, Setup shows "autoplay blocked" and it starts on the first click / key on the page (both paths verified in headless Chromium).
- **Silent while a display is disconnected (2026-10-02)**: while fewer displays are connected than `?displays=<n>` in the URL (the number of displays the exhibit uses; `kiosk.mjs` appends the count of `KOMA_EXHIBIT_SCREENS` entries (`-` counts too)), the sound stops, and resumes from where it was when they return. So the sound does not keep playing alone on nights when the projectors are off. Detection is the in-page Window Management API (`screens.length` of `getScreenDetails()` and `screenschange`). Read only when the permission is `granted` (the kiosk grants it; no prompt is shown). Without the permission or without `?displays`, it plays as before. On load, the displays are checked before playing. The sound section of Setup shows "silent while a display is disconnected".
  - Checked with a mock (`getScreenDetails` replaced, 2 → 1 → 0 → 2 displays, loading with 1 display, no `?displays`). **Unverified on real hardware**: whether macOS sees the display as "disconnected" when a projector is powered off (it does not disconnect if an HDMI splitter or the like holds the EDID), and how many displays Chrome reports when there are 0 (if it returns one dummy display, the single-display `ab` setup is not muted; the two-display `a,b` setup is muted since 1 < 2). An exhibit screen opened by hand (without the kiosk) behaves the same if `&displays=2` is added to the URL.
- How it was extracted (to reproduce): 4 stems with `demucs -n htdemucs -d mps --mp3` → `other` passed through librosa's HPSS (`margin=(1.0, 3.0)`), keeping only the percussive side. The clicks were the percussive part of other, not the drums stem. demucs is `pipx install --python python3.11 demucs` + `pipx inject demucs numpy librosa soundfile` (torch does not work on Python 3.14).

### Notes on hardening the exhibit screens (2026-09-28)
- **Screen A's `<video>`/`<img>` are absolutely positioned + `object-fit: cover`** (user's decision). Previously `height:100%` inside the grid could not resolve against an auto row, and the 3:2 video took its height from its width and overflowed at the bottom (measured 1066 px tall in a 1600×1000 pane).
- The text cache of `store.readText` is now LRU(100) (screen B reads an NC per displayed frame, so it used to keep every frame's text).
- koma-relay: an `error` listener per WebSocket (without it one malformed frame takes down Node; survival verified with a probe that sends a reserved opcode), `server.on('error')`, logging of `unhandledRejection`.
- **Chrome itself crashing (dev, since 2026-09-24)**: `partition_alloc_support.cc: Detected dangling raw_ptr in unretained` in the browser process (a bug detector inside Chrome 153). The dump had a WebUSB thread, and it was sharing the browser with koma proper (Tethr/WebSerial). Reloading exhibit and koma proper 65 times in a separate profile did not reproduce it. The way to isolate it is "open exhibit in a separate profile" (the same setup as the production kiosk).

### Hand-off to the exhibit machine: koma-relay (2026-09-27)
The Dropbox sync and folder picker approach was dropped: **a small Node server `dev_modules/koma-relay` runs on the always-on exhibit machine (Mac mini), and koma on the shooting PC is a client that pushes to it**. Without the shooting PC the exhibit machine keeps running on the last pushed copy; with it, live state arrives over the same path. The two are connected directly by Ethernet (link-local + Bonjour, a hostname like `koma-exhibit.local`; a fixed IP is possible as insurance).

- **Server** (starts with just `yarn relay`. Defaults = port 7777, display copy `~/koma-exhibit-project`, static serving from the repo's `dist/`. Change with `-- --dir … --port … --static … --token …` or env `KOMA_RELAY_*`. On startup it prints the hostname candidates to enter in koma's popup (`<hostname>.local` and LAN IPv4), prompts for `yarn build` if `dist/exhibit.html` is missing, reports a port conflict as EADDRINUSE explicitly and exits 1, has `--help`): (1) serves the built koma (`dist/`) statically → the kiosk only opens `http://localhost:7777/exhibit.html` (no picker, no permission prompt), (2) `PUT /api/file/<rel>` (atomic via tmp+rename, `X-Mtime` applied as mtime) / `GET /api/manifest` (rel → size,mtime) / `GET /project/<rel>` (ETag = size-mtime, conditional GET), (3) WebSocket `/ws?role=capture|exhibit`: keeps the capture's `{type:'state',topic,data}` and delivers it to every exhibit (replayed in hello to exhibits that connect later), relays `signal` between capture ↔ exhibit, announces a finished push with `file`, liveness monitoring by ping. There is always one capture (a new connection replaces the old one).
- **koma side `src/stores/relay.ts` (generic)**: the destination is app config (`relay.host` / `relay.port` (default 7777 = `RELAY_DEFAULT_PORT`) / `relay.token`; a setting of the machine, not the project. The old `relay.url` is split into host/port on first run and discarded). `TitleBarRelayConnection` in the title bar (monitor-share icon) has separate host and port fields (the port is prefilled with the default). Pasting a URL like `http://x:8000/` into the host field is split by `normalizeHost()` on confirm (confirm only, because doing it per keystroke eats the `/` of `http://`). `url` is computed (`http://host:port`). The model changes on every keystroke, so the connection watch is debounced 400 ms.
  - **Pushing the display copy**: on every `project.onSaved` (a new hook fired after `saveProject`), `_lv` (live only; `_trash` is not sent since 2026-12-07, and the pushed project.json has `trash: []`) and the registered extra files (`previz/frames.json`, `set.json`, referenced G-code, `layerGcode`) are pushed as a diff, `project.json` last. The diff is decided by **tags** (asset id for previews, a `lastModified` stamp for previz) → only for those whose tag changed, **the local stat (size+mtime) is compared with the manifest** and sent if different. After a reload the ids are reassigned, but the stat comparison avoids resending what was already sent (measured: the resync after a reload is only the 4 KB project.json). Full-resolution jpg / RAW are not sent = the exhibit machine's copy is "for display"; backing up the originals is separate.
  - **Live state publish** (`src/addsub/relayPublish.ts`): `machine:mill` / `machine:rig` (state, mpos, wpos, alarm, streamProgress; throttled 100 ms), `sequence` (running, step, message, progress, filmLift, captureFrame, **cutting = {frame, path, index, total}**). `sequence.cutting` is set by `stepCut` only during `mill.stream`.
  - **Per-project sharing (2026-11-03, `project.exhibitSync`, default off)**: after an accident where opening a different project synced it to the exhibit machine. Toggled with "Share this project" in the relay popup and saved in project.json (old files without the field are off). While off, what stops: the push of the display copy, the WebRTC cast (closed the moment it is turned off; turning it back on sends an offer to the screens that were waiting), and the contents of `sequence` (published empty, and the screens fall back to the display copy). The connection itself, the `machine:*` / `project` state and control stay alive (for phone jog and Houdini's Send Plans), so machine coordinates and **the project name and layer names arrive on the `project` topic** (exhibit does not display them). The copy already on the exhibit machine is not deleted. If the project changes mid-sync, the remaining PUTs are aborted (`assertStillShared` in `syncOnce`). assembling-anew is on.
- **Live view = WebRTC**: what is sent is not the camera's raw video but **a cast of the Preview panel** (`src/stores/previewCast.ts`, "Preview cast" below). One RTCPeerConnection per exhibit `want-live` (`iceServers: []`; direct connection, so host candidates only). `degradationPreference: 'maintain-resolution'`, `maxBitrate 6 Mbps`, `contentHint 'detail'`. When the stream is replaced, `replaceTrack` (no renegotiation).
- **exhibit side**: `source.ts` (`HttpSource` = the relay's `/project/`, `DirSource` = the previous folder/OPFS), `relay.ts` (WS subscription + WebRTC answerer). On startup it decides in the order `?relay=<url>` → probing `/api/status` on the same origin → `?opfs=` → the folder in IndexedDB. The `file` notice of a finished push re-reads `project.json` immediately (the 4 s polling is insurance). In development, `exhibit.html?relay=http://localhost:7799` (CORS allowed).
- Verified (2026-09-27, with a mock and canvas.captureStream): connection, push (new / deleted → `_trash` / no resend after reload), state delivery over WS, WebRTC offer / replace / stop, the kiosk path (auto-detected from the `exhibit.html` the relay serves). Real camera and real direct Ethernet: not yet.
- **Build**: a `publicWithoutDevLinks` plugin in vite.config (`copyPublicDir:false` + its own copy) keeps `public/_dev-*` (development symlinks) out of dist. It prevents a 1.2 GB test project from ending up in dist / the build failing on a dangling link.
- `exhibit.html` loads Google Fonts from the CDN, so if the museum LAN has no outbound access, self-host Fira Code.

**Setting up the exhibit machine (from a bare macOS, git workflow)** — user's wish: since it gets small revisions often, keep the repo on the exhibit machine too and update with `git pull`.

1. Node.js: install the LTS `.pkg` from https://nodejs.org (`/usr/local/bin/node`). yarn is `sudo npm i -g yarn` (this repo is yarn classic 1.x). For git, typing `git` in the terminal brings up the Command Line Tools install dialog; install it from there.
2. GitHub auth: `dev_modules/ws-fanout` is private, so enter the user name + a Personal Access Token (repo read) at `git clone`. macOS git stores it in osxkeychain, so once is enough.
3. `git clone --recursive -b addsub https://github.com/baku89/koma ~/koma && cd ~/koma && yarn install && yarn build` (`yarn install` also downloads the electron binary, so it takes a few minutes).
4. `sh dev_modules/koma-relay/exhibit-machine/install-launchd.sh --kiosk` (have Chrome installed). At login **both the relay and the exhibit screens** start, and are restarted if they die. Logs are `~/Library/Logs/koma-relay.log` / `koma-exhibit-kiosk.log`. Without `--kiosk` only the relay; `--remove` unregisters both (and quits Chrome). **Do not use sudo** (root has no `gui/0` domain, giving "Domain does not support specified action", and the plist is left owned by root. The "Permission denied" that follows is fixed with `sudo chown -R $(id -un) ~/Library/LaunchAgents`). Run it as the user logged in on the screen.
   - The exhibit screens are `exhibit-machine/kiosk.mjs` ("Auto-starting the exhibit screens" below). Displays are taken from the left; by default the 1st = screen A, the 2nd = screen B. For the reverse, `KOMA_EXHIBIT_SCREENS=b,a sh …/install-launchd.sh --kiosk` (left/right follows the order in System Settings > Displays > Arrange).
   - Changed by environment variables (**the `KOMA_*` given at install time are written into the plist**; run it again to change them): `KOMA_RELAY_DIR` (where the display copy lives, default `~/koma-exhibit-project`), `KOMA_RELAY_PORT` (7777), `KOMA_RELAY_TOKEN`, `KOMA_EXHIBIT_SCREENS`.
   - The previous manual way of putting it on two screens (start Chrome normally and use "Open A and B on two screens" at `http://localhost:7777/exhibit.html?setup`) is still there.
5. macOS side: set "Local hostname" in System Settings > General > Sharing to `koma-exhibit` (→ `koma-exhibit.local`). If the firewall is on, the first run asks whether to allow incoming connections for node; allow it. Energy: display/computer sleep "Never", "Start up automatically after a power failure" ON. Automatic login in Users > Login Options.
6. koma on the shooting PC: `koma-exhibit.local` in the host field of the relay popup in the title bar (leave the port at the default 7777; if a token was set, the same string). The same over Wi-Fi (be on the same SSID; on Wi-Fi that does not pass mDNS, use the Mac mini's IP directly; check with `ipconfig getifaddr en0`).
7. Updating: on the exhibit machine `cd ~/koma && git pull && git submodule update --init --recursive && yarn install && yarn build`. The relay just re-reads the dist it serves, so no restart is needed (only when the relay itself was changed: `launchctl kickstart -k gui/$(id -u)/com.baku89.koma-relay`). For Chrome, cmd+R on each screen, or `launchctl kickstart -k gui/$(id -u)/com.baku89.koma-exhibit-kiosk` (restarts Chrome as a whole).

**Auto-starting the exhibit screens (2026-10-02, `exhibit-machine/kiosk.mjs` + `kiosk.sh`)** — just turning on the projectors in the morning and booting the Mac mini puts it full-screen on both screens.
- Launches one Chrome (profile `~/Library/Application Support/koma-exhibit-chrome`, `--kiosk`) and **places the windows through the DevTools protocol (`--remote-debugging-port=9333`, localhost only)**: opens the 2nd window with `Target.createTarget({newWindow})`, reads the displays with `getScreenDetails()` (pre-granted with `Browser.grantPermissions`), and moves each to its display with `Browser.setWindowBounds` and makes it fullscreen. No macOS permission dialog and no click needed.
  - Why both windows are in one profile: screen B follows screen A over BroadcastChannel, so separate profiles would not sync. The Chrome command line (`--window-position`) can place only the first window.
- Rechecked every 5 seconds: a display appeared later (projector turned on after the Mac), a window was closed, fullscreen was exited → reopen and re-place. Right after startup it waits up to 20 seconds for all displays to be present (Chrome sometimes reports only one right after launch).
- On startup it waits until the relay returns the page. When Chrome quits the script exits too, and launchd (KeepAlive) restarts the whole thing. While Chrome is running, `caffeinate -dis` prevents sleep.
- `KOMA_EXHIBIT_SCREENS`: from the leftmost display, `a` / `b` / `ab` (both on one) / `-` (do not use that display). Example: a desk monitor + 2 projectors is `-,a,b`.
- **A mouse pointer left resting (2026-11-26)**: if the pointer was resting at the top edge of the screen after auto-start, macOS kept the menu bar and title bar lowered over the full-screen window, and the "⚙ SETUP" at the top left was showing too. (1) In its 5-second recheck `kiosk.mjs` reads the pointer position (JXA `CGEventGetLocation`), and **if it has rested within the top 8 px of any display for one check**, moves it to the center of the first exhibit screen (`CGWarpMouseCursorPosition`; no accessibility permission needed). Right after making a window fullscreen it moves it without waiting. A mouse that is being moved is left alone. (2) The SETUP button on the exhibit page appears only when **the mouse actually moves** into the top-left 80 px, and disappears after 3 seconds at rest (Chrome sends mousemove when the page underneath changes even if the pointer does not move). The S key and `?setup` work as before. **Unverified**: on the exhibit machine, whether the menu bar actually retracts after the warp (a warp emits no mouse event; on the development machine only reading the position and the warp succeeding were verified).
- Settings (Setup via the S key, ambient sound volume, etc.) and the OPFS video cache live in this profile. It is separate from the everyday Chrome, so they must be entered again the first time.
- Requires Node 22 or later (built-in WebSocket; no dependency packages).
- **The service worker accident (2026-10-02, "one side white, one side black" on the exhibit machine)**: koma's PWA service worker (vite-plugin-pwa) returns `index.html` for navigations that do not exactly match the precache. `exhibit.html?screen=a` has a query and does not match, so **the 2nd time it is opened in the same profile, the koma main page is returned, fails to start, and goes blank white** (the first time is fine because there is no service worker yet; `jog.html?machine=` is the same). Two countermeasures: (1) `workbox.navigateFallbackDenylist` in `vite.config.ts` lets `exhibit.html` / `jog.html` / `/api/` / `/project/` / `/ws` through to the network (**needs a fresh `yarn build`**), (2) on every startup `kiosk.mjs` removes the service worker with `Storage.clearDataForOrigin` (`service_workers,cache_storage`, sent to the page session; Internal error on the browser session) and reloads the open exhibit windows without cache = right after startup the relay's latest build always shows.
  - The getScreenDetails permission uses `Browser.setPermission` (changes just one). `Browser.grantPermissions` "denies everything not listed", so it is not used.
- **`node exhibit-machine/diagnose.mjs`**: how to investigate when the screens do not show. It prints the relay's response and each window's URL, position and contents (element count, video, text), then reloads and lists console / exception / network errors during load.
- Verified (2026-10-02, 2 screens on the development machine, Chrome 154): A / B show full-screen without toolbars on their displays, B follows A, swapped with `b,a`, closing B + taking A out of fullscreen → recovered within 15 seconds, start / re-register / unregister through launchd. The service worker issue was reproduced on the development machine (on the 2nd load both screens were empty pages with 1 element) → after the fix it shows at startup even with "a profile with the old service worker left + an old dist", and with a new dist it shows through repeated normal reloads. **Unverified: the real projectors on the exhibit machine, the whole run from powering on the Mac → automatic login, and projectors turned on afterwards.**

For machines where Node cannot be installed / a repo is not wanted, the path of building `build/koma-exhibit/` (dist + relay + ws + the same start.sh / kiosk.sh / install-launchd.sh) with `yarn pack:exhibit` (`scripts/pack-exhibit.sh`) and copying it is also kept.

### Preview cast and keeping the last picture (2026-10-01)
What the exhibit's LIVE VIEW pane shows was changed from "the camera's latest video" to "**what is on the shooting machine's Preview**". The frame being seeked, onion skin (including colored), layer compositing, playback and Preview Zoom show as they are, and live view comes in when on the capture frame.

- **Shooting machine side `src/stores/previewCast.ts` (generic)**: Preview is DOM (`<img>`/`<video>` + CSS opacity / blend) and cannot be taken as a stream, so the same composite is drawn to a canvas (project resolution, long side up to 1920), `captureStream()`ed and passed to `relay.setLiveStream()`. `komaAt` mirrors the layer list of `PreviewKoma.vue`, `scene` the stacking order of `Preview.vue` (**when the Preview side changes, change this too**). Each frame is composited offscreen → onto the main canvas with the frame's opacity / tint (multiply → screen). During playback the `PreviewPlayback` canvas is copied as is (`setPlaybackCanvas`).
- **Not included** in the cast: Hi-Res (always lv), the panel's ZUI pan/zoom, guides (SVG overlay), the progress popup, shoot alerts.
- It draws only while being watched (`relay.liveViewers > 0`). A still scene is drawn on change + a heartbeat every second (so the picture reaches screens that connect later); with live view in it, up to 30 fps. **In a background tab rAF stops, so it drops to 1 fps** (keep koma on the shooting machine in front).
- Even without a camera the canvas track exists, so a seeked frame shows without live view.
- **On blank frames the previous picture is kept (2026-10-01)**: when Preview has nothing to draw (a frame with no shot, the capture frame without live view, passing through those during playback, a frame whose lv is not yet decoded / cannot be resolved), the canvas is not redrawn and the last picture keeps being sent (`hasPicture()` in `previewCast.ts`; the decision is made from the scene's contents, not the pixels). The heartbeat draws the canvas onto itself (so the held picture reaches screens that connect later). The Preview on the shooting machine itself is black as before.
  - From startup until the first picture appears, no stream is handed to the relay (`offered`). Meanwhile exhibit shows "live view is off on the shooting machine" and the last picture it saved itself (dimmed). When the first picture appears, an offer goes to the screens that were waiting.
  - Verified (Playwright, test relay, in-memory shots): seeking to an empty frame / the capture frame without live view, passing an empty frame in playback, reloading exhibit while holding, reloading the shooting machine on an empty frame → moving to a frame with a picture. A real camera (whether live view drops at the moment of the shutter) is unverified.
- **Keeping the last picture (exhibit side `src/exhibit/lastLive.ts`)**: at the moment the stream goes away (shooting machine quit / disconnected), the last frame of the `<video>` is made into a JPEG and put in IndexedDB (`exhibit.lastLive`). It is also saved every 10 seconds while receiving (for exhibit machine restarts / power failures). While there is no stream that picture is shown. It survives a reload of the exhibit machine.
  - **The held picture is not dimmed and no text is overlaid (2026-10-02, user's decision)**: previously it was shown at 25% opacity with "live view is off… / last picture <date>" overlaid. Now it is shown as is, at the same brightness as while receiving (the shooting machine's connection state is only the header's `● LIVE / ○ OFFLINE`). The "offline / live view is off" text appears only when no picture has ever been received. `Pane.vue` stacks the held `<img>` below and the `<video>` above, and the video is `opacity: 0` until its first frame appears (`hasFrame`, set on `loadeddata`). When the stream disappears, the last frame is held → `srcObject` is removed after waiting for the `<img>` to decode, so no black comes in at the switch. On reconnect too, the held picture stays until the first frame.
  - Verified (Playwright, test relay + a fake canvas capture): disconnect → the held picture at opacity 1 with no text, the same after reload, back to video on reconnect, 0 frames with nothing showing during disconnect / reconnect.
- Verified (scratch playwright-core, fake live view, test relay): live / onion skin / colored / seek / zoom / playback / no live view reach exhibit as the same picture as Preview; closing the shooting machine → held; reloading exhibit → held. Real camera and real LAN: not yet.
- Known: using `exhibit.html?relay=` (cross-origin) in dev, the conditional GET of `project.json` is rejected by the relay's CORS (`If-None-Match` is not in `Access-Control-Allow-Headers`). It does not happen in the kiosk (same origin, served by the relay itself). Not fixed.

### Phone jog page `/jog.html` (2026-09-28)
The koma tab holds the WebSerial ports, so the phone asks koma **through koma-relay's `role=control`** (the same path as Houdini). The round trip relay + koma + page is verified even without hardware (`cancel` → koma returns "Box Rig is not connected" in `jog:result`). Directions on real hardware are not yet verified.

- **Page** `src/jog/` (`jog.html` is vite's third entry, served from the relay's `dist/`). Tabs by `?machine=mill|rig`, `?relay=http://host:port` (default = its own origin; as is when served by the relay), `?token=`. relay and token are remembered in localStorage. The relay popup in the title bar has the **URL and a QR code** (`qrcode`) and a "Phone jog" switch (`remoteJog.enabled`, app config).
- **Protocol**: control `jog` `{id, machine, action, axis?, delta?, feed?}` (action = step | cancel | hold | resume | unlock | home | reset | zero | estop) → `src/stores/remoteJog.ts` (generic; `setup([mill, rig], {busy, estop})` is called from `relayPublish.ts`). The reply is state `jog:result` `{id, ok, error}`. The `remoteJog` state holds `{enabled, machines}`. `def` (label / axes / units / jogFeed / showFeed) was added to the `machine:<id>` state, and the page builds its pads from it.
- **Designed on the safe side**: a tap = just 1 step (`$J=G91`), and there is no press-and-hold continuous jog (if the release is lost over Wi-Fi the axis would keep running). The limit per step is 200 mm / 180°. While a sequence is running, step / home / resume are refused. ESTOP is the same `sequence.estop()` as the title bar. Home / Reset / Zero need a 2-tap confirmation.
- **Layout (user's decision)**: treat the cross as a 3×3 grid and pack the vertical axis into the **top-right and bottom-right**. Mill = X/Y (the table seen from the front, +X right = F face side, +Y back = R face side) + Z in the corners. Box Rig = X/Z (seen from above, F face at the bottom) + Y in the corners, and another cross for tilt (up/down = A) / pan (left/right = B) from the camera's viewpoint + roll (C) in the corners. Buttons are just an arrow + the axis name (explanatory text only in the `title` attribute). Axis colors match the 3D view (X red / Y green / Z blue / A orange / B pink / C light blue). **The arrow directions (sign) for A/B/C need checking on real hardware**; just swap `sign` in `LAYOUTS`.
- Steps: mm is 0.1 / 1 / 10 / 50, degrees 0.1 / 1 / 5 / 15. The jog feed rate is the default on the koma side (`jogFeed`). The mill has a **feed / rapid override** row (below); the Box Rig has none (`panel.showFeed: false`).
- **The QR / URL are built from the LAN addresses the relay returns in `/api/status`** (`lanHosts`: non-loopback IPv4 → `<hostname>.local`, `port`) (`relay.lanUrl`). Even if the shooting PC typed "localhost", the URL is one a phone can open. If the relay is old and does not return `lanHosts`, it falls back to the typed host and the popup shows a caution.
- Screen sleep is prevented with Wake Lock; taps use `navigator.vibrate`. It reconnects automatically from a background tab / sleep.
### Plan (shooting plan): creation, interpolation, shoot condition (2026-09-29)
Built on `FramePlan {rig?, camera?, cameraConfigs?, note?}` (`project.addsub.plan[layerId][frame]`, `src/addsub/plan.ts`):
- **Make a Plan from current values**: `sequence.setPlanFromCurrent(frame, layer, {rig, camera})`. rig = `rig.mpos` (machine coordinates, 6 axes), camera = of `tethr.exportConfigs()`, `PLAN_CAMERA_CONFIG_NAMES` = **only aperture / shutterSpeed / iso / focusDistance** (user's decision: Mode is fixed to M, focalLength is unneeded because it is a prime lens, WB / exposureComp / colorTemperature are fixed throughout the work). Merged with the existing plan (recording rig deletes the `camera` pose). Commands: `plan_set_from_current` (both) / `plan_set_rig_from_current` / `plan_set_camera_from_current` / `go_to_plan_selected` / `plan_clear` (all on the **selected cell** = `viewport.currentFrame/currentLayer`. Keep labels short — Tweeq's Menu has a fixed item height, and a long label wraps and overlaps the next row. The Menu side was also set to `white-space: nowrap`). The timeline shot right-click menu also has "Set Plan from Current…", "Go to Plan…", "Clear Plan". The save button in the Shot Sequence panel does the same for the capture frame.
- **Interpolation**: `effectivePlanFor(project, frame, layer)` = the frame's own plan (`explicit`), or a plan linearly interpolated from the planned frames before and after (`interpolated`, `from`/`to`). Rig axes: lerp the axes present in both (hold if only in one), camera pose: lerp/slerp, cameraConfigs: hold the previous key (exposure is stepped). Nothing outside the range (before the first key / after the last key). `resolveSource` / `goToPlan` / `rigTargetForShot` / `hasSource` all look at the effective plan. The timeline shows interpolated frames with a dotted, semi-transparent `mdi:map-marker-outline`, the 3D view with small dots, the panel as `~ … (3→10)`.
- **Go to Plan** = `sequence.goToPlan(frame, layer, {rig, camera})`: `moveTo` the rig to the plan's pose (limits check, rigFeed), and **also `importConfigs` the plan's settings into the camera**. If one is missing it does the one it can, and throws the reasons for what it could not do together.
- **shoot condition**: added `registerAlertProvider(fn)` to `stores/shootAlerts.ts` (generic, evaluated after the user's JS conditions). `src/addsub/shootConditions.ts` turns into alerts, against the capture frame's plan: (1) each rig axis is within `project.addsub.planTolerance` (default linear 0.2 mm / rotary 0.1°, changed in the Shot Sequence settings), (2) each value of `PLAN_CHECKED_CONFIG_NAMES` (= aperture / shutterSpeed / iso; focusDistance is applied only) matches (numbers by equality, others by string match. Configs for which the camera returns no value are skipped) (`sequence.planAlerts`). Grbl's MPos is the commanded value (step-quantized), so it is judged with a tolerance. The sequence's capture also goes through `shoot()`, so it stops on the same conditions.
- **Plan panel** (`src/addsub/components/PlanPanel.vue`, below Shot Sequence): edits the plan of the **selected cell** (`viewport.currentFrame/currentLayer`) directly. X/Y/Z are InputNumbers with `rigLimits` as min/max (= with sliders), A/B/C are ±180°. Camera settings (Aperture / Shutter / ISO / Focus) reuse `TethrConfig.vue` and are chosen from the connected camera's `option` (drums for aperture, SS, ISO). Free input when not connected (numeric strings become numbers). The × on each row removes that setting from the plan. Opening an interpolated frame lets you read the values, but "Make key" or the first edit makes it that frame's own plan (all 6 axes). Every edit writes the whole thing back with `setPlan` (editing the rig pose deletes the `camera` pose).
- Not supported: interpolation is linear only (no ease), the plan's `note`, showing planned frames in the Preview (overlaying the previz render, etc.).

### Per-frame G-code (drop → Cut → shoot condition, 2026-09-30)
Dropping a `.nc` / `.gcode` / `.ngc` / `.tap` on a timeline cell makes it that frame's "cut to run before shooting" (`src/addsub/cuts.ts`).
- **Storage**: the file is copied into that layer's folder `<layer dir>/gcode/<NNNN>_<original name>` (in projects with the old flat layout, `gcode/<layerId>/…`, `cutFilePath`) (`project.writeProjectFile`. An unsaved in-app project is materialized to OPFS here). Renaming the layer moves the whole folder, and the record's `file` is rewritten too (`project.onLayerFolderChanged`). The record is `project.addsub.cuts[layerId][frame] = {source:'file'|'previz', file, name, addedAt, lines, estimatedSec, run}`. Dropping several files at once attaches them in name order as consecutive frames starting from that frame. Same with "Attach" in the Cut panel (`showOpenFilePicker`).
- **Resolution order** (`sequence.gcodeFor(frame, layer)`): dropped file → the cut in `previz/frames.json`. The sequence's `cut` step, the **`Cut #N`** button in the center of the title bar (capture frame. While cutting it becomes `#N 43% · −2:10` and pressing it does `stop()` = feed hold), and "Cut now" in the Cut panel (selected cell) all go through `runCut()`, which after `G10 L2 P1` → stream → waiting for Idle records **`run = {startedAt, durationMs, linesSent, total, done, error, filmLift, estimatedSec}`**. A previz frame also gets a `source:'previz'` record on first run (the path is looked up from previz again each time). At capture, `shot.cut = {file, durationMs}` is also kept.
- **shoot condition**: `sequence.cutAlerts()` — if there is G-code but not `run.done` (not run / stopped midway / after the file was replaced), it stops with "Frame N: G-code … not cut yet". Off with `project.addsub.requireCut` (Require in the Cut panel). Capture via the sequence uses the same check.
- **ETA**: `parseToolpath` computes, from F words (modal, initial `DEFAULT_FEED` 300) and rapids (`DEFAULT_RAPID_FEED` 1500 mm/min; `addsub.millRapidFeed` is currently not wired), the cumulative seconds `t` at the end of each segment and the total `seconds` (no acceleration). The worker's `CompactToolpath` carries `time`/`seconds`, and `toolpathTimeAt(tp, sentLines)` gives the remainder from the lines sent. While running, after 20 s elapsed it is corrected by the ratio "elapsed / estimated elapsed", and until then by `measuredTimeRatio` obtained from the project's completed runs (clamped to 0.3–5). `sequence.cutProgress` = `{sent, total, fraction, elapsedMs, remainingMs}`.
- **Display**: a badge at the bottom left of the cell (orange = not cut, gray ✓ = done, run info on hover). Cut panel (below Shot Sequence): the selected cell's file / line count / estimate / last run / Cut now / Require / cumulative mill time. The 3D view (`AddsubVisualizer`) draws **the toolpath of the capture frame (while cutting, that frame)** at the block position: the worker's three axes (mill X, mill Z, −mill Y) are permuted to film (−z, y, x) with `toolpathAxes.matrix`, and the origin is the work origin the G-code runs in (see "3D view fixes" below). Rapid gray / cut white / sent blue (only the color attribute is updated from `mill.streamProgress.index`). The tool tip is the existing marker. The **focus** button of the "Cut #N" block in info moves OrbitControls to the center of the path (radius ×2.5). The earlier decision "do not show G-code in the 3D of koma itself" was overturned by this request (exhibit-style labels are not shown).
- **Moved**: `toolpath.worker.ts` / `toolpathParser.ts` from `src/exhibit/` to **`src/utils/fluidnc/`** (generic, can go back to main). exhibit's `Pane.vue` / `toolpathView.ts` only changed their import source.
- exhibit's `gcodePathFor` and the relay's extra files pick up dropped files (`source:'file'`) first (tag = `cut:<addedAt>`).
- **HMR disabled** (`vite.config.ts` `server.hmr: false`, user's request): this tab holds the camera and all serial ports, so code changes are applied only on an explicit reload. `dragover`/`drop` on the whole page are also `preventDefault` (dropping a file outside a cell does not navigate the tab).
- Unverified: cut execution on real hardware → run record → ETA. In the browser (Playwright, no mill), drop → badge / panel / title bar / shoot alert is verified.
- TS note: `tsc --noEmit` reports an error where `camera.tethr.exportConfigs` in `sequence.ts` looks "still a Ref", but this comes from the previous session's plan code and is a pinia type-unwrapping problem (vite/eslint/vitest pass).

### G-code presets (2026-10-04)
Dropping a `.nc` / `.gcode` on "Presets" in the Cut tab keeps it in the project (cuts used many times, such as facing).
- **Storage**: the file is copied to `gcode/_presets/<original name>`, and the record is `project.addsub.cutPresets[] = {file, name, addedAt, lines, estimatedSec}` (per project. Optional because old files do not have it). Dropping the same name replaces it.
- **Recall**: clicking a preset attaches that file to the **selected cell** (`sequence.applyCutPreset` → `attachCutFile`. Same as dropping on the cell; a copy goes into `gcode/<layerId>/`). Running it is, as before, Cut now / Cut in the title bar. Because it is a copy, it stays on the frames it was attached to even if the preset is deleted. It cannot be attached to a frame that is being cut.
- **Delete**: the trash icon on the row (`sequence.removeCutPreset`, also deletes the file. No confirmation dialog, the file does not come back).
- Verified (Playwright, OPFS project, no mill): saved on drop, recall makes it the cell's G-code, delete, replacing the same name, persists after reload. Real-folder projects and cutting on real hardware are unverified.

### Feed / rapid override (2026-09-29, equivalent to cncjs's feed override)
cncjs's 10–200% slider **just sends Grbl 1.1 realtime characters as raw bytes** (`0x90` = back to 100%, `0x91`/`0x92` = ±10%, `0x93`/`0x94` = ±1%. Rapid is `0x95`/`0x96`/`0x97` = 100/50/25%, spindle is `0x99`–`0x9D`). They bypass the line queue and take effect immediately, also on the program being streamed (the G-code of the `cut` step). The current value comes back as `Ov:feed,rapid,spindle` in the `?` response, but **it is included only on change or once every N times**, so the last value is kept in `machine.override` (null on reset / disconnect). FluidNC has the same implementation.
- `FluidNCClient.feedOverride(0 | ±10 | ±1)` / `rapidOverride(100 | 50 | 25)` (`Realtime` constants); the machine store sends `?` after sending to re-read the value.
- MachinePanel (mill only, `panel.showFeed`) has an "Override" row (−10 / −1 / current % / +1 / +10 and rapid 25/50/100). The mill on the jog page has the same row (`feedOverride` / `rapidOverride` actions. Accepted even while a sequence is running — that is the use case).
- Note: Grbl overrides **stay unless reset** (a soft reset `^X` returns them to 100%). There is no step that returns to 100% before the cut step (because there are cases where you want to go on to the next frame deliberately slowed down).

### MachinePanel: direct position entry and limit switch display (2026-09-29)
(Changed 2026-10-02: the Limits row was abolished in favor of lamps on the axis labels. See "MachinePanel axis cells" below. That Work coordinates are inputs, the InputNumber traps, and how `Pn:` is read are still the same.)
- **The Work coordinate display became an input** (both layouts). Normally it follows the axis's current value; editing it (typing a number / dragging the slider) holds it as a "target" and enables the aim button on the right. Nothing moves until it is pressed. Pressing sends `$J=G90 G21 <axis><value> F<jogFeed>` (absolute jog in work coordinates, one axis only. Cancelable with 0x85). On arrival (±0.0005) the target is released → back to following. Jogging that axis with ± also discards the target. Right-click → "Reset to Default" returns to the current value. Enter does not move it (button only).
- The slider range is the `limits` prop of `MachinePanel` (**machine coordinates**, shifted to work coordinates by subtracting WCO). The rig passes `project.addsub.rigLimits` (out-of-range input is clamped). Axes without limits are a rangeless drag number, rotary axes a ±180° bar (no clamp). The mill has none specified.
- InputNumber traps: (1) without `step`, the displayed digits are determined by the slider's px width and rounded to integers → `:step="0.001"`. (2) While focused, model changes from outside are not reflected in the display (focus remains after Enter) → blur on `@confirm`. (3) If the current value is out of range it emits the clamped value on its own → when no target is set, an emit equal to "the clamped current value" is not treated as an edit.
- **Limit switches**: `Pn:` in the status report is split by `parsePins()` (`utils/fluidnc/status.ts`) into `{limits: Axis[], probe, others}` and exposed as `machine.pins`. The panel has a "Limits" row (a lamp per axis, lit orange when pressed. Other inputs such as Probe / Door appear only when active), and in the grid layout the axis label also turns orange. A report without `Pn:` = all clear. Updated at the status polling interval (200 ms). **A two-motor axis like X1/X2 is merged into one letter, so which switch it is cannot be told apart**. Unwired inputs can float and read as active (§4).
- Verified without hardware: with Playwright, `navigator.serial` was replaced by two fake FluidNCs (responding to `$I` / `?` / `$J=` / `G10 L20`), and identification → edit → Go → arrival, clamping, a mill with WCO, and the Pn display were run through. Verification on real hardware not done.

### Auto move after a shot and Auto run (2026-10-01)
Semi-automation for the way of shooting where a person attends every frame (cut → clean → inspect → shutter). It is separate from the full Shot Sequence (§2), and **the manual shutter (`shoot` / `force-shoot` actions) is the trigger**. After `placeShotAndAdvance`, `sequence.afterShot()` is called (not awaited).
- **Auto move** (always, regardless of Auto run on/off): only when the next frame has a plan rig pose and **the X/Y/Z straight-line distance from the current rig position is less than `project.addsub.autoMoveMaxDistance` (default 100 mm, "Auto move" in the Shot Sequence settings, 0 = disabled)**, it moves there with `rig.moveTo`. If it is that or more, it does not move and leaves a note in `message` (the plan's shoot condition stops the shutter, so a person presses Go to Plan). Differences in rotary axes are not counted in the distance. If already within tolerance, nothing is sent.
- **Auto run** (the "Auto" toggle in the center of the title bar, left of the Cut button. `sequence.autoRun`, **not saved, off at startup**): after the move above, if that frame's G-code is not cut it is run with `runCut`, and when done a **buzzer** sounds (`utils/sound.ts` `buzz('done')` = three short high tones, WebAudio synthesis). When the person cleans up and releases the shutter, the same happens for the next frame. Camera settings (the plan's cameraConfigs) are not applied.
- Failure / stop (`stop()` = the Cut button, ESTOP, ALARM, etc.) gives two long low tones + speech, and **turns Auto run off automatically**. Arriving at a frame with no G-code (the end of the prepared sequence) also gives the error sound and "Frame N has no G-code". When the camera was not moved because of 10 cm or more, it is spoken (the cut is still done).
- While running, `sequence.running` is set, so Cut / Go to Plan / phone jog are rejected. The shutter during a cut is stopped by the cut's shoot condition (`requireCut`).
- Verified (Playwright, `navigator.serial` replaced by two fake FluidNCs): move only (Auto off), cut only, move + cut, no movement beyond 10 cm, feed hold + Auto off on a stop midway, the toggle. **Real hardware / triggering from the real camera's shutter, and the buzzer volume, are unverified.**

### STL sequence → per-frame differential toolpaths (Fusion script, 2026-10-01)
- `scripts/fusion/KomaCarveSequence/` (symlinked into Fusion's Scripts folder, Utilities > Scripts and Add-Ins > KomaCarveSequence). From an STL sequence (exported from Houdini, in meters), it makes **frame N's G-code = only what is cut from frame N−1's shape to frame N's shape**.
- How it works: a hand-prepared "template setup" is duplicated per frame and swapped to **model = frame N's mesh, stock (From solid) = frame N−1's mesh**, then the Parallel inside it is generated → posted with the NC program. The Parallel is set to **Rest Machining on, Source = From setup stock** (it cuts only where stock remains above the model). The parameter names are `useRestMachining` / `restMaterialSource` (checked in the help bundled with Fusion).
- Conditions on the template side: (1) the WCS origin is at a fixed place (model origin or a selected point). With a stock / model box point, the stock changes every frame so the origin moves. (2) The document has one NC program (the post and post properties are reused from it). Before running, the script warns about rest machining off / box point origin / no NC program.
- Settings are at the top of the script (`STL_DIR`, `OUT_DIR`, `TEMPLATE_SETUP`, `FRAMES`, `POST`). Output is `OUT_DIR/<sequence name>_<NNNN>.nc` and `carve_sequence.log` (per frame ok / no toolpath / machining time). Setups remain named `carve NNNN` and meshes `<sequence name>_NNNN`, and are reused on a rerun. Dropping the output files together on a koma cell attaches them in name order as consecutive frames.
- First run (2026-10-01, `261001_carve_test` 36 meshes → 35 files, template "Setup3" / "Parallel2", `restMaterialSource = 'job'`): all frames generated and posted. `Setups.itemByName` throws an exception when there is no match (does not return None), so the name lookup was made a hand-written loop.
- **If the WCS origin stays at the stock box point, Z0 drops frame by frame** (measured): stock = the previous frame's mesh, so Z0 = the previous frame's highest point. In carve_test it went 50.000 → 49.083 mm, drifting 0.92 mm over 35 frames, and run as is, later frames cut shallower. The first time it was corrected on the G-code side (the absolute Z of each file was shifted by `−(50 − previous frame's highest point)`, fixing Z0 = the original top surface 50 mm. The shift amount is in the leading comment of `gcode/main/00NN_261001_carve_test_00MM.nc`). From next time, set the template's WCS origin to model origin or a selected point. XY does not move because the stock outline does not change (the origin is the stock corner, X −1.2…61.2 / Y 0…80).
- carve_test was attached to F62–96 with an inbox patch (no plan attached).

### inbox ops and Z step (2026-10-01; route moved to MCP on 2026-10-23)
- The route for changing the project from outside is **aux's MCP / tools bridge** (CLAUDE.md "External edits: MCP / tools bridge". The `_inbox/` file watching was abolished on 2026-10-23). The ops are each a tool as they are (`set_cut` / `set_plan` / … and `apply_patch`), and reads are in `src/addsub/tools.ts` (`get_plan` / `list_plans` / `get_cut` / `get_machines`). The addsub ops (`src/addsub/inboxOps.ts`; `layer` is the layer id, `frame` is the timeline frame):
  - `{"op": "setCut", "layer": "main", "frame": 41, "file": "gcode/main/0041_….nc", "name": "….nc"}` — put the file in the project folder first. koma computes the line count and estimate. conflict = that frame already has an attached file. A frame being cut is rejected.
  - `{"op": "setPlan", "layer": "main", "frame": 41, "plan": {"rig": {…}, "cameraConfigs": {…}}}` — rig is in Work coordinates (since 2026-10-02. Since 2026-10-25, Calibrated = ideal coordinates before distortion correction. The same if there is no correction). Rejected if outside `rigLimits`. conflict = that frame has its own plan.
  - `clearCut` / `clearPlan` (do not delete files).
  - `{"op": "moveLayerData", "layer": "main", "to": "<id>"}` (2026-10-04) — moves a layer's plan and cut records wholesale to the same frames of another layer (does not move the G-code files). conflict = the destination's same frame has a plan / cut.
- **Layer and shot ops (2026-10-04, generic, `src/stores/projectInboxOps.ts`)**: `deleteLayer {layer}` (same as the trash icon in the Layers dialog. Only marks it), `deleteShots {layer, from, to?}` (removes the shots in that range from the timeline. They go to `_trash`. Frames are not closed up), `moveShots {layer, to, from?, until?}` (to another layer at the same frame numbers. conflict = the destination has a shot. Files are re-copied to names with the new layer number on the next save = heavy with RAW included), `setCapture {layer, frame}`. Ops that change komas clear the undo history after being applied. **Applying them in the actual koma is unverified** (lint / tsc only).
- **`scripts/addsub-zstep.mjs`**: shifts the absolute Z of the G-code attached to a frame cumulatively per frame and attaches it to the following frames, stepping the plan's rig Y at the same time. `node scripts/addsub-zstep.mjs <project> --from 37 --start 41 --count 20 --dz -0.5 --rig-dy -0.5 [--plan-from N] [--layer main] [--write] [--force]`. Without flags it is a dry-run; `--write` writes `gcode/<layer>/NNNN_<name> Z-0.5.nc` and **sends the patch to the open koma via aux's bridge (`POST /call apply_patch`)** (`--force` = overwrite, `--direct` = edit project.json directly with koma closed). `addsub-plan-copy.mjs --write` uses the same route. Only G90 lines have their Z shifted; `G28` / `G30` / `G53` / `G10` / `G92` lines and G91 lines are left as they are. The plan baseline is the plan of the `--plan-from` frame (default start−1).
- First use: from F37's `Flat mill 60x80 2mm down.nc`, prepared **F42–61** (Z −0.5…−10, rig Y −550.5…−560, baseline F41's plan). The first patch, starting from F41, was rejected as a whole because at reload time F41 had a manual plan (behavior as intended).
- **The Plan panel was rounding fractional plans** (fixed the same day): the rig axes' `Tq.InputNumber` had `:step="1"` (rotary axes 0.1), and InputNumber quantizes the displayed value to step and immediately emits it back, so **merely selecting a frame wrote −550.5 back as −550** (F40's a −86.019 → −86 at F41 was the same). `step` was set to 0.001 as "the resolution that gets stored", not "the drag increment". Beware of this write-back when putting a coarse `step` on a numeric input.

### cut overwriting G54 (2026-10-01, changed to off by default)
- **Incident**: attaching `Flat mill 60x80 2mm down.nc` (Fusion, `G28 G91 Z0` → `G54` → `G0 X.. Y..` → `Z0` → `G1 Z-1`) to a shot and running Cut drove Z all the way up into HARD LIMIT. Normal in cncjs. The cause was the `G10 L2 P1` koma always sent right before the stream: with `millOffset` / `filmOriginWorld` uncalibrated (default [0,0,0], filmLift 0), **`G10 L2 P1 X0 Y0 Z0` = puts G54 at the machine origin**, so the file's `Z0` becomes machine Z0 (the homing switch position, above the pull-off). `G10 L2` is stored persistently in FluidNC, so **the hand-set G54 zero is also lost there** (going back to cncjs does not fix it. It has to be set again).
- **Change**: `project.addsub.cutSetsWorkOffset` (default **false**, "Set G54" in the Cut panel). When off, koma just streams the G-code as is, and it runs in the work origin already set on the machine (set with cncjs or MachinePanel's "zero here") = the same as an ordinary sender. Only when on does it send `G10 L2 P1` as before (`sequence.cutWorkOffsetLine()`, the panel shows the line to be sent). The §7.1 operation of "not re-exporting G-code even when appending" is to be turned on after calibrating `millOffset` (the aim button in the Shot Sequence settings).
- This is the only operation koma adds before or after a cut (`prepareGCode` only drops comments and blank lines, the stream is one line → `ok`).

### 3D view fixes and cut time in the tooltip (2026-10-01)
- **Camera model orientation**: `public/camera.fbx` has the lens on the +Z side (body z −0.03–0.005, lens z 0.005–0.144). The convention is that the camera faces −Z (§10), so `AddsubVisualizer` mounts the model rotated 180° around the Y axis. Pose computation and jog arrows were not touched.
- **Toolpath origin**: previously it was always drawn at the film origin (the same as the machine origin when uncalibrated), so when running in a hand-set work origin with "Set G54" off, the tool tip marker (MPos) and the path looked offset. Now it is placed at the work origin the G-code actually runs in: "Set G54" off = the controller's current WCO (`mill.mpos − mill.wpos`), on = `filmOriginMill(filmLift)`. To world it is the same `millToWorld(…) + tableShift` as the tool marker. If the mill is not connected, WCO is treated as 0 (machine origin).
- **shot tooltip**: "Cut File" and "Time to Cut" (`run.durationMs` = from sending the first line until Idle. A stop midway is `(stopped at line a/b)`). If the cell's cut record has a run, that; otherwise the `shot.cut` from capture time.

### Camera gizmo: Local / Global and Orbit (2026-10-01, §11.2)
- **The coordinate system of the move arrows** is switched with `Local | Global` at the bottom right of the 3D view (app config `addsub.view.gizmoSpace`, default **Local**). Local = axes riding on the camera's orientation (Right/Left, Up/Down, Fwd/Back. The camera faces −Z, so Fwd = moving in along the line of sight). A click sends `jogStep` mm in the arrow's direction, X/Y/Z simultaneously with `$J=G91` (the rig's X/Y/Z are world axes, so the direction vector is the displacement as is). Global is, as before, the rig's X/Y/Z one axis at a time. The rotation rings (Pan/Tilt/Roll) are unchanged.
- **Orbit handle** (yellow): rotates the whole camera around **the vertical axis through world X=0, Z=0**. `kinematics.ts orbitRigAxes(axes, deg, cal)` = rotates the center of rotation around the vertical axis and adds the same angle to pan (B) (R' = Ry(Δ)·R, so tilt / roll / height are unchanged, and a subject on the vertical axis stays at the same place on screen). One click = `jogStep`°, sending X, Z, B as a single relative jog (the path in between is a chord, not an arc). Displayed as a horizontal ring through the camera and a line for the vertical axis, with arrows on both sides of the camera on the ring. Not shown when the camera is on the vertical axis (radius under 20 mm) (it would be a plain pan).
- Only Orbit does not send if the destination leaves `rigLimits` in X/Z, and shows the reason in the Box Rig info field for 3 seconds (because the computation depends on the true machine coordinates. The other arrows are left to FluidNC as before).
- The vertical axis is the world origin. The default `rigOffset` has X/Z = 0, so it is the same as the rig's machine coordinates X=0, Z=0. Changing the X/Z of `rigOffset` shifts it from the machine coordinates.
- Verified (headless Chromium, `navigator.serial` replaced by a fake FluidNC): Local's Fwd / Right become 3-axis jogs in the right directions, Global is one axis, Orbit moves X, Z, B keeping the radius, out-of-travel-limits is rejected. vitest has an orbit round-trip test. **Unverified on real hardware** (if the pan sign `rotarySigns.b` is reversed, Orbit makes the camera turn away from the vertical axis).

### Box Rig coordinates in the shot tooltip (click to move, 2026-10-01)
- At the end of the timeline's shot tooltip (`TimelineShot.vue` `printRigInfo`), the `shot.rig` at capture time (machine coordinates) is shown as **X/Y/Z = mm, A/B/C = °** (3 decimals, units from `RIG_DEFINITION.axisInfo`). **Clicking the header row ("Box Rig … Click to move") moves all axes, clicking an axis row moves only that axis** to that value (`sequence.recallRig(frame, layer, axes?)`. All axes is the same as the right-click "Move Rig to Shot Camera Position". With limits check, rejected while a sequence is running, failures are alerts). The block is not shown for shots without `shot.rig` (external paste, imports).
- `recallRig` raises Y by "the filmLift added after capture", so when the displayed value (recorded value) and the destination differ, the hint shows `(Y +60 mm lift)` (a click on Y alone also goes to the raised value). If the rig is not connected, `Not connected`.
- **Tweeq side (generic, can go back to main)**: `v-tooltip="{content, html: true, actions: {name: fn}}"`. Elements with `data-tooltip-action="name"` in the html become clickable (background on hover, `cursor: pointer`), and a tooltip with `actions` does not close while the pointer is on it (kept if the pointer gets on within 150 ms of leaving the element). A tooltip without `actions` closes immediately as before.
- Side effect: the tooltip of a shot with rig grabs the pointer when moving upward, so **going straight up to a cell of the layer in the row above leaves the previous tooltip** (moving off sideways closes it in 150 ms).
- Verified (Playwright, a dummy shot and fake `rig.client` / `rig.moveTo`): display, hover keeping, the target passed to `moveTo` for clicks on all axes / Y only / B only (including lift), alerts for out of travel limits and not connected, rows outside actions do nothing. Movement on real hardware not done.

### Tabs for the bottom-left pane (2026-10-02)
- The bottom-left panels (all stacked vertically and scrolled) were made into two columns in the style of Blender's Properties editor. Left is a vertical tab strip one icon wide, right is the panel of the selected tab. The tabs from the top: **Tool** (tool switching + Tool Options) / Shot Sequence / Cut / Plan / Box Rig / Mill / LED Wall / Houdini Live / Camera Control / Retakes.
- **Tweeq side (generic, can go back to main)**: `Tq.PaneTabs` (`name` = the key under which the selected tab is saved in app config, `defaultTab`) and `Tq.PaneTab` (`id` / `label` / `icon`). `dev_modules/tweeq/src/PaneTabs/`. Unselected tabs are only hidden, not unmounted (state inside panels, e.g. MachinePanel's target being edited, is kept). Scrolling is per tab, and the position is remembered too. The label appears in the icon's tooltip.
- Added `placement` to tooltips (`v-tooltip="{content, placement: 'right'}"`, default `top` as before). Because showing it above for vertically stacked icons covers the icon one above and steals its click.
- **Groups inside a tab cannot be collapsed** (user's decision): just a heading and fully open contents. `Tq.PaneTab` provides `ParameterGroupCollapsibleKey` as `false`, and the `Tq.ParameterGroup`s inside have no chevron, clicks disabled, always expanded (previously saved collapsed state is ignored. The saved value is not deleted). `ParameterGroup`s outside tabs collapse as before. To change it per group, use the `collapsible` prop.
- Machine icons are held in one place, `MachineDefinition.icon` (2026-10-08): mill = `mdi:screw-machine-flat-top`, Box Rig = `game-icons:mechanical-arm`. The title bar's connection icons, the bottom-left tabs, and the MachinePanel headings all read this (previously only the title bar had a circular saw). The circular saw `mdi:saw-blade` is only for "cutting" operations (the Cut tab, the Cut panel, the Cut button in the center of the title bar, the cell badge).
- **The Plan panel's rig axes are 2 rows × 3 columns**: `Position` (X Y Z, mm) and `Rotation` (A B C = tilt / pan / roll, °). Units appear in the row's tooltip, and the fields contain only numbers (`-560.125` fits in a width of ~57 px). The handling of values (`step` 0.001, clamped to the travel limits, unset is semi-transparent) is unchanged.
- **MachinePanel axis cells**: − / + are grouped into one with `Tq.InputGroup`, and the per-axis home button is placed slightly apart to its right (directly below the "go" button of the row above). The heading row is now just name + lamp / Machine coordinate / zero / set, and fits in an 80 px cell.
- Verified with headless Chromium (no devices): switching the 10 tabs, per-tab scroll position, the same tab after reload, the tooltip appearing on the right without covering the neighboring tab, groups saved as collapsed also shown open.

### Spindle test run and Feed rate slider (2026-11-03)
The Mill tab has a **Spindle** row (`MachinePanelOptions.spindle`, a switch + S value). It sends `M3 S<value>` / `M5` as ordinary lines (S is a 0–1000 slider = `speed_map: 0=0% 1000=100%` in the AST200's config.yaml, `panel.spindle.maxSpeed`. Saved in `machine.mill.spindleTestSpeed`. Fusion's output S5000 saturates at 100%). As with coolant, the state is tracked from the lines koma sent (`spindleAfterLine`, also follows the cutting G-code). Off on reset / alarm / disconnect; reverted if the line is rejected. Changing S while spinning re-sends on confirm. The switch is disabled while streaming, during Hold / Door, and when unidentified. The −10 / −1 / +1 / +10 buttons of the Override row were replaced by a **Feed rate** slider (10–200 %, `machine.setFeedOverride`. Sends the difference from the reported value as ±10 / ±1 realtime characters), and rapid was split off into a **Rapid rate** row.
### Dust collector on/off (2026-10-16)
The dust collector's photocoupler input (Spin-in) is wired to the PiBot's MOSFET output io.4 and is driven by FluidNC's coolant output (**M8 = on / M9 = off**). The cutting G-code also turns it on/off, but a manual toggle was added to the Mill tab too.
- **Generic side (can go back to main)**: `MachinePanelOptions.outputs` (`{flood?: string, mist?: string}` = names of what is wired. If absent, the row is not shown at all) → one row per output in MachinePanel (below Override. **The row label is the wiring name itself**, the content is a single `Tq.InputSwitch`. User's decision: a plain toggle, not an "Outputs" heading or buttons). The machine store has `coolant: {flood, mist}` and `setCoolant(which, on)` (flood is M8 / M9, mist is M7 / M9. M9 turns both off, so if the other one was on it is re-sent. It is ordinary G-code going through the line queue, so while streaming = `machine.busy` the switch is disabled).
- **koma holds the state** (user's decision, 2026-10-16): at first, on real hardware **the switch never updated** (it was read from `A:`). Now `coolant` is tracked from "the lines koma sent": on every `sent` event, `utils/fluidnc/status.ts coolantAfterLine(line, state)` picks up M7 / M8 / M9 (switch, hand-typed, and streamed G-code alike. It does not react to M80 / M98 / `X8`). Reset turns both off, disconnect also turns them off. The status `A:` (`parseCoolant`, only present in reports that carry `Ov:`) **only works in the "on" direction** (if `A:F` arrives, turn it on. Its absence does not turn it off). FluidNC builds `A:` by reading the pin back, so on real hardware where the output pin's read-back (apparently) does not reflect the command, without this it would flip back to off by itself after a few reports.
- addsub: `MILL_DEFINITION.panel.outputs = {flood: 'Dust collector'}` (`config.ts`).
- Verified with headless Chromium + a fake FluidNC (a version that does not return `A:`): switch → sends `M8` and stays on while `Ov:`-only reports keep coming, streaming `… M8 … M5 M9` with `mill.stream` makes the switch follow, `A:F` arriving turns it on, and it does not turn off when `A:` disappears afterwards. vitest covers `parseCoolant` / `coolantAfterLine`. **Whether io.4 actually turns on with M8 on real hardware is unverified.**

### MachinePanel axis cells (2026-10-02)
Box Rig and the mill use the same cell (the row layout is abolished). `MachineDefinition.panel` has only `gridColumns` (default 3) and `showFeed`.

- **Cell row 1**: axis name + limit lamp (gray. While that switch is active, yellow together with the axis name) | **Machine coordinate** (small gray number, display only) | zero here / Set… (both `G10 L20`, affecting the Work coordinate).
- **Row 2**: **Work coordinate** input + aim button (as before: editing holds the value as a target, and the aim button sends `$J=G90 G21 <axis><value> F<jogFeed>` = an absolute jog in work coordinates. The slider range is the `limits` prop (machine coordinates) minus WCO).
  - **People operate Work coordinates; Machine coordinates are read-only** (user's decision). Box Rig's Machine origin is Y at the very top and X/Z at the center of the frame; the Work origin is the center of the bottom face of the 60 mm square workpiece. It first shipped with Machine as the input, but was fixed the same day.
- **Row 3**: − / + (`jogStep`) and **homing for that axis** (`$H<axis>`, directly below the aim button).
- The "Limits" row and the "Work" row (Zero all here / Go to 0) are removed. For inputs other than limits (Probe / Door etc.), an "Inputs" row appears only while they are active.
- **Home row**: `XYZ` / `ABC` / `All`. The groups are set by the machine definition (`MachineDefinition.panel.homeGroups`, `{label, steps}`). `steps` are procedures run in order, each a single axis (`$HX`) or a set of axes homed simultaneously (`$H=XZ`). The mill has only `All`.
  - **Box Rig's `XYZ` = `$HY` → `$H=XZ`** (raise the hanging vertical axis first, then X and Z simultaneously. User's decision, 2026-10-02). `ABC` = `$H=ABC` (3 axes simultaneously. Until 2026-10-22 it was sequential `$HA` → `$HB` → `$HC`). `All` = `$H` (the config's homing cycle order).
  - Each step waits for `ok` (= that step's homing finished) before sending the next. FluidNC v3.9.9 has no `$HXYZ` command (the earlier `machine.home(axes)` sent this for multiple axes, so it did not go through). `$H=<axes>` ignores the config's cycle order and moves the specified axes simultaneously. Homing with axes specified requires `allow_single_axis` in each axis's config.
- Verified without hardware (Playwright + 2 fake FluidNC units): display, `Pn:` turning the lamp and axis name yellow, XYZ → `$HY` `$H=XZ`, ABC → `$H=ABC`, axis home → `$HY`, edit Work coordinate → Go → `$J=G90 G21 X10 …` (the gray Machine coordinate follows with a value offset by WCO). **Unverified on real hardware** (whether the homing order is safe for the rig, the `allow_single_axis` settings).

### The Error row is always shown (2026-11-03)
MachinePanel's Error row is always shown and takes one row of height, blank when there is nothing (so the rows below do not move). Alarm uses the same row, with red text and an Unlock button (long text is truncated, full text in the tooltip).

### The hand-typed G-code row is below Step (2026-10-07)
- MachinePanel's "G-code" row (one-line input + a chevron at the right end for a log of the last 12 lines) was placed **right below Step** (both Box Rig / Mill tabs). The input and Send were removed from the title bar's machine popover, leaving only connect, Unlock, Home and the log. The progress row during streaming was renamed "Streaming" (to avoid duplicating "G-code").
- **Sending is only by Enter or the Send button (2026-10-17)**: previously it was sent on `Tq.InputString`'s `@confirm`, but InputString **emits confirm on blur too**, so merely looking away from a half-typed line sent it to the machine. Now it is sent by `@keydown.enter.capture` on the row's `div` and an `mdi:send` button (disabled when not connected or empty). InputString's confirm means the value was committed (including blur), so do not use `@confirm` for command input. Two traps: (1) **without capture, the typed line comes back** — InputString's own Enter handling schedules `nextTick(display = local = model)` first, so even if the model is emptied later in bubble, the old text is written back and emitted to the parent. (2) **A focused InputString does not display model changes from outside**, and `InputButton` does not take focus because of `mousedown.prevent`, so the text remains even when sent with the Send button → after sending, `blur()` → `select()` to empty it and return the cursor. Verified with Playwright (fake connection, not sent on blur / sent and emptied by Enter and Send / can keep typing).
- **Restart button (2026-10-17)**: next to Soft Reset (Ctrl-X), **Restart = `$Bye`** (reboots the ESP32, same as power-cycling. Re-reads config.yaml, homing is lost). `FluidNCClient.restart()` sends `$Bye` as a line and treats the returning board's banner dropping the pending with `disconnected: Controller reset` as completion (an `ok` is also accepted, timeout at 8 s). The port stays open (the USB-UART is an external chip, so it does not drop); when it comes back, the `reset` event → "Controller reset" in the log. **It does not work during Hold, since line commands are not processed** (Reset first). For that reason it is not in the Resume / Reset pair for the title bar's "unidentified (in Hold)". It appears in MachinePanel's Hold section and in the bottom button row (common to Box Rig / Mill). **Unverified on real hardware** (whether `$Bye` returns `ok`, whether `?` during reboot is merely ignored).
- **Status reports removed from the log (2026-10-17)**: the responses `<Idle|MPos:…>` to `?` polling (200 ms) went into the log as `rx`, so responses to `$#` etc. scrolled away instantly and were unreadable. The `line` handler in `machine.ts` drops `classifyLine(l).type === 'status'` (coordinates are shown in the axis cells, so no information is lost). `?` itself and the other realtime characters (`!` `~` `^X`) never appeared in the log. The log is made selectable/copyable with `user-select: text` (Tweeq's reset is `user-select: none`), with a "Copy log" button left of the chevron (all 500 retained lines to the clipboard). The `<pre>` in the title bar popover is also selectable.
- **Homing's `ok` does not time out (2026-10-17)**: for `$H` / `$HA` / `$H=XZ`, FluidNC returns `ok` only when the cycle completes, so the client default of 10 s (for detecting a dead link) produced `No "ok" within 10000 ms for "$HA"` (found during real-hardware homing of ABC). `machine.send` passes `timeout: 0` for lines starting with `$H` (both the Home row and hand-typed). Failure still comes back as `ALARM:N`, disconnection as `disconnected`.
- **The earlier Console row was never displayed even once**: when used without specifying `console?: boolean`, Vue casts the boolean prop to `false`, so `$props.console !== false` was always false. Default set to `true` with `withDefaults`.
- `parseBuildInfo` also accepts `[MSG:INFO: Machine: X]` (with a level), and if there is `[MSG: Board: …]` it puts it in `BuildInfo.board` and shows it in the connection log like `(PiBot V588)`. This was done when the AST200's controller was switched back to the PiBot V5.88 Ultra (2026-10-07). Identification itself is as before: `name:` match (`AST200`) → no name → something Grbl-like = mill.
- Verified with headless Chromium (no devices): the order Step → G-code → Feed in both tabs, the chevron, no Send in the popover. vitest covers `$I` with a level / the Board line. **Auto-connect with the real Ultra is unverified.** Note: the `yarn dev` (5555) in development has kept returning the old MachinePanel after file changes (restarting on another port served the new code). If a reload does not show a change, restart vite.

### Box Rig is handled in Work coordinates (2026-10-02)
The user's premise: **Box Rig's Machine coordinates have Y at the very top and X/Z at the center of the frame; Work coordinates (G54) have their origin at the center of the bottom face of the 60 mm square workpiece. What people explicitly operate is Work coordinates, not Machine coordinates. What goes into project.json is also Work coordinates.**

- **Rig coordinates in project.json are Work coordinates**: `plan[layer][frame].rig`, `shot.rig` (live / backup / `_trash`), `parkPose`. `project.addsub.rigStorage: 'work'` marks this. The `rig` of the inbox `setPlan`, and the plans `scripts/addsub-zstep.mjs` reads and writes, are also Work coordinates. (2026-10-25: plans became **Calibrated** = the frame with the distortion correction removed from Work. Until a correction is recorded the values are the same. `shot.rig` / `parkPose` remain Work. See "Box Rig 4-point distortion correction" below)
- **What stays in machine coordinates**: `rigLimits` (physical travel limits, so they do not move with the Work origin), `calibration.rigOffset` / `rotaryZero` (= the machine coordinates of the Work origin), the controller's status, the moves koma sends (`G53`). The `axes` of Houdini's `rig:pose` and `frame: "rig"` also remain machine coordinates (unchanged).
- Conversion is in `src/addsub/stores/rigWork.ts` (`toWork` / `toMachine` / `axisToWork` / `axisToMachine`, rounded to 3 decimals): machine = Work + offset. Converted to machine coordinates right before moving (Go to Plan, sequence, recall, park, auto move after shooting), and for travel-limit / shoot condition checks and the 3D view. The record at capture time and "Plan from current" are converted to Work and saved.
- **Work origin = world origin**: the controller's WCO (`machine.wco`, null until the first `WCO:` from `?` arrives) becomes `calibration.rigOffset` for X/Y/Z and `calibration.rotaryZero` for A/B/C. While the rig is connected (identified, after the project has finished opening), it is copied into the project every time the controller's value changes. koma never writes back to the controller. While disconnected, the last seen value is used for conversion.
  - The 3D view origin, the Orbit vertical axis (world X=0, Z=0), IK from previz camera poses, and the LED layout of `frame: "rig"` in `set.json` are all based on "the center of the workpiece's bottom face".
  - kinematics: head angle = (machine angle − `rotaryZero`) × `rotarySigns`. Work 0 of A/B/C = camera straight (tilt / pan / roll = 0).
- **Re-taking the Work zero physically moves the saved Plan / shot positions together with the workpiece** (the numbers stay, the destination in machine coordinates changes). If the destination leaves the travel limits, the limits check before moving stops it. If the controller's G54 is reset to 0, Work = Machine and Plan destinations shift wholesale (not stopped if the values fit within the travel limits), so **if the zero is lost, re-take it before moving**.
- **Conversion of old files** (`migrateAddsubData`, project.json without `rigStorage`): on open, everything is converted with Work = machine − the file's `rigOffset` / `rotaryZero`, and `rigRebase` is set. In case that offset differed from the controller's actual value (e.g. still the default [0, −1300, 0] that was never copied), the next time the controller reports WCO the saved values are re-shifted **so that positions in machine coordinates do not change** (`shiftStoredRigAxes`, undo history is cleared). Until then, the numbers in the panel are values under the provisional offset. Newly created projects are not re-shifted. Before conversion, the original `project.json` is kept once in the project folder as `project.machine-coords.json` (`stores/project.ts` `keepCopy`).
  - Opening a converted file with an old koma build reads the Work values as machine coordinates. Always open with a new build on the shooting machine. `addsub-zstep.mjs` stops if it is about to write a plan to a file without `rigStorage` (open it in koma first).
- Plan panel traps (Tweeq's `InputNumber`): (1) it quantizes the displayed value to step and emits it back, so merely selecting an interpolated frame turned it into a key → an emit differing from the displayed value by less than 0.0005 is not treated as an edit. (2) **It clamps the new value with the pre-update min / max and emits it back** (the sync watchers run in the props' update order). When the offset changes, the value and range change at the same time, so the Plan of the selected frame was rewritten to the edge of the old range → the Plan panel turns off `clampMin` / `clampMax` and clamps in `setAxis` only on an actual edit.
- Verified (headless Chromium, fake FluidNC, WCO = X −100 / Y −500): open an old machine-coordinate file → converted to Work (−123.456 → −23.456), "Plan from current" is stored in Work, Go for Plan (20, −60, 300) → `G53 G1 X-80 Y-560 Z300`, the shoot condition wording, re-shifting from the provisional offset [0, −1300, 0] (values do not break even with the Plan panel open), saved values unchanged when WCO is changed to Y −480, input outside travel limits clamps to the edge. vitest covers conversion, re-shifting, `rotaryZero`. **Real hardware, recording of `shot.rig` at capture, recall, replay, and park are unverified.**

### Reducing settings: film coordinates, blocks, and mill offsets abolished (2026-10-16)
By the user's decision, "unnecessary settings" were removed. **koma applies no offset to G-code and just sends it**, and coordinates are unified into world (= Box Rig's Work coordinates) alone.

- **Film coordinates abolished, film ≡ world**. `coords.ts` has only `worldToRig` / `rigToWorld` and the cyclic permutation between the mill's Work coordinates ↔ world (`millToWorld(m) = (m.y, m.z, m.x)`, no offset). The convention is **the mill's Work origin (G54 taken by hand) = world origin = the rig's Work origin**. `position` in previz's `frames.json`, `plan.camera`, and Houdini's `rig:pose` are all world mm (`frame: "film"` is accepted as an alias of world). The lift argument was removed from `cameraPoseToRigAxes(pose, cal)` / `rigAxesToCameraPose(axes, cal)`.
- **What remains in Calibration is `pupilOffset` and `rotarySigns`** (`rigOffset` / `rotaryZero` are values that auto-follow the controller's WCO, so they were removed from the UI. The data is needed for Work↔Machine conversion). `filmOriginWorld` / `millOffset` are deleted.
- **The block (§7) implementation was removed entirely**: `filmLift` / `blockHeight` / Append Block / the aim buttons for "Film lift" and "Mill offset" / recording of `shot.filmLift` / the lift correction in recall and replay / the `kBase` migration / the block cube in 3D / exhibit's `lift … mm` (FRAME and SEQUENCE panes, `filmLift` / `kBase` in `store.ts`) / the relay's `sequence.filmLift`. **The replay pass (`startReplay`, `SequenceMode 'replay'`, `REPLAY_STEPS`, the `Replay +<lift>mm` layer, `replayLayerId`) was also removed** (the feature was premised on the lift difference).
- **Cut does not touch G54**: `cutSetsWorkOffset` / `cutWorkOffsetLine` / `G10 L2 P1` / the Cut panel's "Set G54" are removed. `runCut` only streams and waits for Idle. `CutRun.filmLift` remains as optional for reading old runs (not written).
- **Shot Sequence's Mill settings removed**: `shootPosition` (Shoot X) / `cutPosition` / `millFeed`. The shooting position is **`MILL_SHOOT_POSITION` in `config.ts` = Work X 0 / Y 100 / Z 0** (user's decision 2026-10-16. The table is shifted 100 mm in mill Y to move the block away from the spindle, and the head is lowered to Z 0). `extend` remembers the preceding Work X/Y/Z in `sequence.returnPosition`, then **`G90 G0 X0 Y100` → Idle → `G90 G0 Z0`** (after cutting the head is raised, so XY moves first and Z is not lowered above the block). `retract` is the reverse order, **`G90 G0 Z<z>` → `G90 G0 X<x> Y<y>`**. If progress from before (X only) remains, only X is returned, without Y/Z.
- **`ledOptional` removed**: the `led` step does nothing if the wall is not connected, and a failure continues with a warning (same behavior as the former default true).
- **Step order changed to `(rig ∥ led) → cut → extend → settle → capture → park → retract`** (user's decision): the camera goes to its pose before cutting, so by the time cutting ends the shaking has settled and `settle` only needs to cover the table moving in/out. At the cleanup timing after cutting, a person can fine-tune the angle and focus by hand. **Note**: a hand-tuned pose deviates from the plan, so the `planTolerance` shoot condition stops the shutter. After tuning, update the plan with "From current" in the Plan panel, or force-shoot. **Interference between the extend path and the camera** (the table extends while the camera is already in position) needs checking on real hardware.
- 3D view: the tool tip is at the position of the mill's **WPos** cyclically permuted, and the toolpath is drawn at the world origin (the work origin the G-code runs in = world origin). The "block shift" following table movement (`tableShiftWorld`) is abolished (the relative position of tool and block is correct in Work coordinates).
- `migrateAddsubData` deletes the old keys (`kBase` / `filmLift` / `blockHeight` / `shootPosition` / `cutPosition` / `millFeed` / `ledOptional` / `cutSetsWorkOffset`, calibration's `filmOriginWorld` / `millOffset`, shots' `filmLift` / `kBase`). `SequenceProgress.mode` / `replayLayerId` are gone from the types (harmless if left).
- `scripts/addsub-zstep.mjs` (steps plan Y with `--rig-dy`) and `scripts/houdini/koma_bridge.py` belong to another session, so they were not touched. Even if `koma_bridge.py` sends `frame: "film"`, it is accepted as world.
- Verified: 32 vitest tests, `vite build`, headless Chromium + fake FluidNC (Shot Sequence settings become just Plan: Previz offset / Plan tolerance / Auto move, Rig: Feed / Settle / Until Still / Park…, Calibration: Pupil offset. No Set G54 in the Cut tab). **Real hardware (the `G0` of extend / retract, the new step order) is unverified.**

### Rotation about the pupil and making the pupil offset a vec3 (2026-10-16)
The head's center of rotation and the entrance pupil (apex of the frustum) are offset along the optical axis, so rotating A/B raw swings the picture with parallax. **Pupil-based rotation is layered on top as "an input mode that computes raw axes"; the values sent to the machine and the values saved remain raw axes (Work coordinates)** (agreed with the user: for shots already taken the raw axes are the truth, and the same physical pose can be reproduced even if d is recalibrated. The meaning of the plan's intent, display, and interpolation is the pupil).

- **`calibration.pupilOffset` is a vec3** (camera coordinates mm, X right / Y up / Z back. The lens faces −Z, so a pupil 80 mm in front is `[0, 0, −80]`). The scalar d of old files is converted to `[0, 0, −d]` by `migrateAddsubData`. The lateral components are there for the case where the pupil is off the roll axis (non-zero if swinging roll by 180° shows parallax). "Pupil offset" in the Shot Sequence settings (`InputVec`).
- **`Head | Pupil` toggle on the 3D view's rotation rings** (app config `addsub.view.rotatePivot`, default Pupil, next to `Local | Global`). Head = as before, a raw step of that single axis (`jogStepAxis`). Pupil = `kinematics.ts rotateAboutPupil(axes, {pan|tilt|roll}, cal)` computes the destination that rotates without moving the pupil, and the differences in X/Y/Z/A/B/C are sent as **a single `$J=G91`** (the path is a chord). pan is about world Y (same as B. Swings horizontally even with tilt applied), tilt / roll are about the camera's own X / Z. Rotary axes take the short way from the current angle (`wrap180`). If X/Y/Z leaves `rigLimits`, it is not sent and a notice is shown (`jogToMachineTarget`, same as Orbit). The rings are drawn at the pivot (the center of rotation for Head, the pupil for Pupil) (previously they were drawn at the pupil while rotating the head). Steps in Pupil mode are the semantic pan/tilt/roll angles and go through `rotarySigns`. Head mode uses raw signs, so on an axis where `rotarySigns` is −1 the arrow direction is reversed (needs checking on real hardware).
- **Plan interpolation is in pupil space** (`interpolatePlan(a, b, t, cal)`, `effectivePlanFor` passes `project.addsub.calibration`): when both keys have all 6 axes, angles are per-axis lerp as before, and **position lerps the pupils (FK) of both keys, then goes back to the center of rotation with the interpolated angles**. With a pupil offset of 0, the values are the same as before. If either is missing an axis, the former per-axis lerp. Explicit keys are unchanged.
- **Read-only pupil display**: the "Pupil" row in the Plan panel (FK from the 6 axes shown, world mm), and `Pupil x, y, z mm` at the end of the shot tooltip. `kinematics.ts workAxesToCameraPose(axes, cal)` = Work-coordinate axes → world pose (Work origin = world origin, and Work 0 of rotation = straight ahead, so only signs and the pupil offset).
- The pan of `orbitAboutPupil` was changed from intrinsic (camera Y) to world Y (it had no callers until then). `orbitRigAxes` (about the vertical axis) and `aimRigAxes` (the pupil is on the optical axis, so aiming from the center of rotation is enough) are correct even with d≠0, so unchanged. `linearRigPlan` (New Rig Move Test) stays in axis space.
- Verified with vitest (pupil does not move / pan leaves tilt and roll unchanged / X/Y/Z do not move with offset 0 / short way / chord of the interpolation / old-file conversion). **UI and real hardware are unverified** (headless Pupil click → 6-axis `$J=`, the direction of `rotarySigns`).
- **Calibration (not implemented)**: zero-parallax method. Place 2 points, near and far, on the optical axis, pan ±θ in Pupil mode and measure the parallax Δpx. Δpx is linear in the difference between the assumed d and the true d, so measure with 2 assumed values of d and linearly interpolate the d where Δpx = 0 (fx and distances are not needed). Use tilt to confirm on-axis, roll 180° for the lateral components. A macro lens is internal-focus, so the pupil position moves with focus distance: with MF fixed (§12.3 step 0) it is 1 value; if `plan.cameraConfigs.focusDistance` is changed per frame, make d a table over focusDistance.
### Box Rig 4-point distortion correction and the Calibrated coordinate system (2026-10-25)
The rig's Work coordinates (the pose the controller reports) and where the camera really is differ slightly from place to place (gantry sag, twist of the hanging axis). Since "it's off even when moved exactly per the plan", **align 4 points by eye, record them, and fit a continuous correction from them**. Pure functions are in `src/addsub/rigDistortion.ts` (vitest `rigDistortion.test.ts`), application in `stores/rigWork.ts`, UI in `components/RigDistortionPanel.vue` (Box Rig tab, below MachinePanel).

- **Three coordinate systems** (`stores/rigWork.ts`): **Machine** (MPos) / **Work** (MPos − WCO, the pose the controller reports. `shot.rig` and `parkPose` are this = "a record of what was sent") / **Calibrated** (Work with the distortion removed, where the camera really is. **plan, previz, Houdini's `rig:pose`, the 3D view, the LED layout, the Plan panel and the autofocus distance are all here**). While there is no correction, Calibrated ≡ Work, so the meaning of existing plans does not change.
- **One outlet for sending**: moves that koma computes (Go to Plan, the sequence's rig step, the automatic move after a shot, IK for previz / plan.camera, Houdini follow, Aim at Work Point, the gizmo's Pupil rotation / Orbit) apply the correction just before sending, in the order `rigWork.fromCalibrated(axes)` → machine coordinates (`sequence.planRigTarget` / `poseTarget`, `rigWork.onTruePose`). The controller's position is read back with `rigWork.toCalibrated`. The shoot condition (planTolerance) compares in machine coordinates, and its wording is in Calibrated. **Shot recall and park stay in raw Work** (for what has been shot, "the axes sent" are the truth. Same policy as the pupil offset). "Set Plan from Current" applies the inverse and writes Calibrated into the plan.
- **Model**: a sample = a pair of the nominal pose (ideal, Calibrated 6 axes) and the actual pose (Work 6 axes). The error is **a translation of the head's rotation center (world mm) and a rotation of the head's mounting frame (rotation vector in the world frame, °)**, both **affine functions of the head position** (4 unknowns per component). 4 points (near +Z / straight above +Y / right +X / left −X are not coplanar) determine it uniquely, 1–3 points give the minimum norm (1 point = a constant offset), 5 or more give least squares. The rotation is a world-frame rotation rather than per-axis Δa/Δb/Δc because a twist of the column is the same twist regardless of the pan direction (it looks like roll at the near point with pan 0, and like tilt at the right with pan 90. There is a test). The inverse (Work → Calibrated) is an exact 3×3 solve because the translation is affine. Rotary axes return the value closest to the current number of turns (370° stays 370°).
- **Pan terms and "direction × radius" points (2026-10-25 evening)**: on real hardware, "turning B shifts the center" and "aligned at radius 400, it's off when moving closer". The error from the pan axis not passing through the assumed rotation center (eccentricity, tilt) is **a function of pan** and does not fit in the positional affine. With points at one radius only, both pan and position are functions of the direction and cannot be told apart, so the affine swallows the pan-derived error as a positional gradient and misses as soon as the radius changes (test "one radius cannot separate…"). Now **cos(pan) / sin(pan) terms** are added to each component of the error, making 6 unknowns, and those terms are used **only when they can be separated from the samples (6 or more points, and cos / sin not expressible by the positional affine = effectively 2 or more radii)** (`canSeparatePan`, "affine + pan" in the heading). The points are `radii` (e.g. `400, 250`) × `directions` (chosen from 12 directions F / T / R / L / B / FR / FL / BR / BL / F↑ / R↑ / L↑, default is the previous 4), and the sample key is `<direction>@<radius>` (old `radius` + keys like `front` are converted to `front@400` by `migrateAddsubData`). The inverse is 4 fixed-point iterations because pan depends on the corrected value. **Recommended: 2 radii × 4 directions = 8 points** (on synthetic data with 3 mm eccentricity and 0.3° axis tilt, 8 points predict the error at another radius and another pan within 5 µm. The one-radius affine misses by 0.5 mm or more). There is no tilt-dependent (gravity sag) term yet.
- **Points from the same viewpoint with only the head angles changed (2026-10-25 night, user's decision "I want to look at Top also at B 90 / −90, and the other points also at C 0 / 90 / −45")**: `topPans` (pans to rotate the straight-down point through, default `[0]`) and `rolls` (rolls for the other points, default `[0]`). Point ids look like `top@400/b90`, `front@400/c-45`. Samples of the straight-down point rotated by pan have the same position and differ only in pan, so **the pan terms can be separated even with one radius** (test "the top point at pans 0 / ±90 separates…"). For samples with varied roll, **roll terms** (`(cos roll − 1)`, `sin roll`, and each × cos pan / sin pan, 6 columns: if the roll axis does not pass through the pupil, the camera swings by Ry(pan)·(Rz(roll) − I)·e) are added to each component of the error, again only when separable (there are points with varied roll, and at least as many points as 12 unknowns). The heading reads "affine + pan + roll". On 22 points of synthetic data (eccentricity + axis tilt + roll axis offset from the pupil), it predicts the error at absent roll / pan / radius within 5 µm. **Two cautions**: (1) since R = Ry(pan)·Rz(roll)·Rx(tilt), rotating roll in a direction with tilt ≠ 0 also moves the optical axis. The nominal pose re-solves pan / tilt with roll as given (`nominalAxes`, same formula as `aimRigAxes`). Combinations with |sin tilt| > |cos roll| (e.g. roll 90° from 45° above) cannot face the reference point, so `distortionPoints` drops them from the list (`rollReaches`). F / R / L (tilt 0) work at any roll. (2) **The gimbal-lock branch of `rotationToAngles` (roll = ±90°) had a sign error and flipped tilt by ~180° at +90°** (exposed by the synthetic data. It must also have affected Go on a plan near roll 90°). Fixed, and at lock it now keeps the pan passed by the caller (the current pan) (`like` of `axesFromHeadPose`). Test in `addsub.test.ts`.
- **Procedure** (panel): reference point (default `[0, 120, 0]`, work mm) and radii (`Radii`, comma-separated), pans for the straight-down point (`Top pans`), rolls for the other points (`Rolls`), directions (toggles). Each point's **Go** = send the nominal pose (pupil at the radius from the reference point, facing the reference point, roll 0. Pupil offset included) **in uncorrected Work** (`G53 G1`). Watching the reticle in Preview (center cross + the expected square of the marker face. The square appears only when the lens table has a focal length. Turned on automatically by Go), move with the gizmo's Local translation / Pupil rotation etc. until the picture matches, then **Record** = save current Work − nominal (`project.addsub.rigDistortion.samples[id]`). Changing the reference point, radius or pupil offset turns recorded points into "nominal changed since" (orange), so re-record them. Records for directions / radii removed from the list appear under "Unused" and keep being used in the fit until deleted. The **Correct** switch turns the correction off (points remain). Right of the heading: "4 points · affine · misfit"; on the Correct row: "Δ here" (the correction amount at the current position).
- **Frame in MachinePanel (generic, can go back to main)**: `MachinePanel` has a `frames` prop (`MachineFrame {id, label, hint, fromMachine, toMachine}`, `stores/machine.ts`). Box Rig has a `MPos | WPos | Cal` radio (app config `machine.rig.frame`, default WPos). The position fields, go, ± jog and hand-typed G-code are interpreted in the selected frame. ± and go in Cal are **6-axis absolute jogs** (`$J=G90 G53 …`. The correction crosses axes, so other axes move slightly too = what "move only X in Calibrated" means). Hand-typed absolute moves (`G0` / `G1` / `$J=`, and lines with only axis words like `Z0` = modal moves) have their axis words converted by `rewriteMoveLine` (`utils/fluidnc/gcode.ts`, vitest) and get `G53` added, and in Cal the omitted axes are filled with the current Cal values and **6 axes** are sent (same as ±. Until 2026-10-25 only the typed axes were sent, so other axes stayed at their machine coordinates and the Cal reading was off by a hair. Lines with only axis words were not converted and passed through as Work). WPos is sent as typed; G91 / G53 lines and lines containing other G / M words (G10 / G28 / G92 / M3…) are not touched. zero / set (G10 L20) is the definition of Work itself, so it is Work regardless of the frame. The Box Rig numbers in the 3D view are Calibrated (marked `cal` while correcting).
- **MCP**: `rig.calibrated` and `rig.distortion` (enabled / points / correctionHere) of `get_machines`. The `rig` of `set_plan` is Calibrated.
- Verification (headless Chromium + fake FluidNC, 2026-10-25): Go for 4 points (`G53 G1 X0 Y-880 Z400 A0 B0 C0` etc.) → add a fake error and Record → the affine fits exactly (misfit 1e-9) → the Calibrated reading returns to nominal → Go to Plan to plan (100, 300, 300, −10, 20, 0) sends the corrected axes (100.7, 299.3, 299.85, −9.901, 19.73, 0.123), Calibrated at the arrived position matches the plan, no shoot alert (turning Correct off produces the alert). With the Frame radio at Cal X is 100 / at WPos 100.7, + in Cal gives a 6-axis `$J=G90 G53`, `G0 X50 Y300` typed in Cal becomes `G53 G0 X50.6 Y-700.7`, in WPos as typed. 133 vitest tests. **Real hardware and real marker unverified**: the marker shape (the reticle assumes "a square, seen head-on, on the plane through the reference point". If the cube's center is put at the reference point, the near face is at radius − side/2 so it looks slightly larger), whether the 4-point affine suffices (if not, the structure allows adding points and swapping in an RBF), the feel of aligning in Pupil mode.

### Aiming the camera at a point on the work (2026-10-02)
Command **`Aim Camera at Work Point…`** (`aim_rig_at`, command palette). Enter a point in Work coordinates (mm, default (0, 0, 0) = center of the work's bottom face), and it puts that point on the optical axis **by rotating only tilt (A) and pan (B) from the current rig position**. X/Y/Z and **roll (C) are not moved**.

- The computation is `kinematics.ts aimRigAxes(axes, target, cal)`. The optical axis is R·(0,0,−1), R = Ry(pan)·Rz(roll)·Rx(tilt), so tilt comes from the height component = cos(roll)·sin(tilt), and pan from rotating the rest about Y. The entrance pupil is on the optical axis, so aiming from the rotation center at the point also aims the lens.
- Pan turns toward the nearer side from the current angle (±360° winding is kept). For points straight above / below, pan is not changed. If the point is the rotation center itself, or a direction unreachable at the current roll (large roll, and the point steeply above/below), it does not move, with "can't be aimed".
- What is sent: `sequence.aimRigAt(target)` → `rig.moveTo({a, b})` (`G53 G1 A.. B.. F<rigFeed>`, waits until Idle). Refused while a sequence is running or when not connected. The last entered point stays in `project.addsub.aimTarget`.
- Verification: vitest (optical axis matches the direction to the point for 3 rolls × 3 points, nearer-side pan, straight below / center), with a fake FluidNC from Work (−23.456, −50.5, 320) to the origin → `G53 G1 A8.9444 B-4.1923`. **Unverified on real hardware** (if `rotarySigns` and the direction of Work 0 of A/B/C do not match, it faces another direction).

### Per-machine MachinePanel layout (2026-09-28)
(Unified into "axis cells" above on 2026-10-02. The following is the record from that time.)
`MachineDefinition.panel` (`layout: 'rows' | 'grid'`, `gridColumns`, `showFeed`, `showGoToZero`). Box Rig is `grid` (Work coordinates only, 3 columns × 2 rows of X Y Z / A B C, each cell with value, −/+, zero/set), without the Feed input and "Go to 0". The mill has the previous row layout (machine / work). The per-axis "Go to # = 0" buttons were removed from both ("Go to 0" on the Work row is mill only).

### Manual output of the LED Wall (2026-09-27)
- **Faces**: one color per face (L/B/R/F, the 2 lines of each face = the ws-fanout line order L1 L2 B1 B2 R1 R2 F1 F2 split into 4 by index). Colors are saved in `project.addsub.led.faceColors` (hex) and output with `led.mode = 'faces'` (until 2026-10-16 a `faceLight` toggle, priority work light > live > faces).
- The LED Wall was also added to the device list at the right of the title bar (`src/addsub/components/TitleBarLedConnection.vue`, next to the rig, before the relay): connection state, Connect/Disconnect, White/Off, toggles for Work light / Faces / Follow, the lighting currently shown and latency (the current-estimate display was removed on 2026-09-29. The store's `power` is gone too).
- **Chase** (wiring check, `led.startChase({mode, stepMs, line?})` / `stopChase()`): `pixel` = run one white pixel in line order, `line` = light each whole line in turn. While running it stops the other modes, and restores the previous state on finish/stop. Mode and step are in app config. Same procedure as ws-fanout's `scripts/chase.ts` (all off → run → off).
- A browser's **background tab has its timers throttled to ~1 Hz**, so running chase in a background tab gives 1 pixel/second (not a bug. The sequence is the same, so keep the koma tab in front while shooting). To verify without hardware, pass `MockDevice` from `dev_modules/ws-fanout/sender/test/mock-device.ts` to `WsFanout.fromTransport` and plug it into `led.device`.
- **The White button was removed (2026-10-01)**: taken out of both the title bar menu and the LED panel (Work light is enough for all white). The menu no longer has a fixed width (17rem) and widens to fit the button row, and error text wraps at that width.
- **Tweeq side (generic)**: labels of `InputButton` / `InputButtonToggle` are `white-space: nowrap`. They are fixed-height buttons, so wrapping overflows above and below ("Work light" in the LED menu and `#47 84% · −0:09` of the Cut button in the center of the title bar had become 2 lines. For the latter, the center column has `min-content` width, so if it can wrap it shrinks to the longest word).

### The LED wall buffer (2026-09-28)
`led.wall` (per-line RGB `Uint8Array[]`, derived from `layout.lineCounts`) + `led.wallVersion` is the source of truth for "the colors that should be on the wall". All modes (frame lighting / faces / Houdini live / work light / each chase step) first write here, and if the device is connected, `pushWall()` does LINE→SHOW. **Colors appear in the 3D view (the LED point cloud of `AddsubVisualizer`) even without a device** (previously it read `device.getLine`, so it was gray when not connected, and since `fill()` emits no show event, work light was not reflected either). `showImage`/`showColors`/`showFaces` return `null` when not connected (they do not throw. The sequence checks `led.connected` beforehand). At the moment of connection, `shownKey` is reset and the whole buffer is sent. Houdini's `led:frame` also shows in the preview when not connected.

### The LED board remembers the last frame (2026-10-02, ws-fanout firmware 0.2)
The ESP32 saves the last SHOWn frame (RGB of all pixels and the brightness cap) to flash and **shows that picture on power-up without koma**. User's decision: "the one that remembers is the board, not koma". **0.2 was flashed to the wall's board on 2026-10-02** (confirmed `0.2` and 8 lines × 420 in the startup INFO).
  - **The build environment is pinned to the same set as the first build (2026-09-18)**: `espressif32@3.4.0` (Arduino core 1.0.6) + `FastLED@3.10.3` (`platformio.ini`). **A build with espressif32 7.1.3 (core 2.0.17) + FastLED 3.10.5 communicates and saves fine, but the wall goes white whatever is sent** (found by flashing this once on 2026-10-02. The RMT output is thought to be broken. Cause not investigated).
  - **Flashing**: Disconnect the LED in koma → build in `dev_modules/ws-fanout` with `~/.platformio/penv/bin/pio run -d firmware` → **write with the new esptool (`~/.platformio/packages/tool-esptoolpy`, 4.11)**. The old esptool bundled with espressif32 3.4.0 (`pio run -t upload`) cannot put this board into download mode and gives `Failed to connect` (this is why `flash.py` asks for a long press of BOOT). The new esptool gets in without BOOT:
    ```sh
    cd dev_modules/ws-fanout/firmware
    FW=~/.platformio/packages/framework-arduinoespressif32@3.10006.210326
    ~/.platformio/penv/bin/python ~/.platformio/packages/tool-esptoolpy/esptool.py --chip esp32 --port <LED port> --baud 921600 \
      write_flash -z --flash_mode dio --flash_freq 40m --flash_size detect \
      0x1000 $FW/tools/sdk/bin/bootloader_dio_40m.bin 0x8000 .pio/build/nodemcu-32s/partitions.bin \
      0xe000 $FW/tools/partitions/boot_app0.bin 0x10000 .pio/build/nodemcu-32s/firmware.bin
    ```
  - **How to tell the LED's port**: Disconnect the LED in koma, and with `lsof /dev/cu.usbserial-*` the one Chrome let go of is the LED (on 2026-10-02 it was `cu.usbserial-0001`. Box Rig is `-7`, the mill is the CH340's `-83110`. The two CP2102 units have the same serial number `0001`, so the names can change with how they are plugged in).
  - The new esptool needs `intelhex` in PlatformIO's Python environment (`~/.platformio/penv/bin/pip install intelhex`, already installed).

- **Firmware** (`firmware/src/store.h` + `main.cpp`, details in ws-fanout's README): saves to flash once the host has been silent for 2 seconds after a SHOW (does not write if the content is the same). At startup it reads the save and does SHOW → INFO. It **re-sends the displayed frame to the LEDs every 1 second**, so the LEDs light within 1 second even if the LED 12V comes up after the board, or only the 12V is cycled. It does not re-send while there are LINE / FILL waiting for SHOW. The storage is a ring of slots using the `spiffs` partition directly (the previous frame survives a power loss mid-write).
- **Read-back (READ command)**: on connect, koma reads the board's frame and starts the wall buffer (3D view, the source of the shot's LED record) from it (`led.restored` → `syncWallFromDevice`). Previously the buffer right after connecting was black, and whatever the board was showing, it was recorded as "shot in black". Merely connecting does not overwrite the board's picture. It is replaced only when the current mode (work light > live > faces) has something to output.
- **Board restart** (port stays open): the driver sees the startup INFO and re-sends its latest frame and brightness cap (covering the gap when the board went down before saving and started with the previous picture). Read errors from the ROM's boot characters at reset do not close the port.
- **If the port did get closed** (USB still plugged in): it reopens and queries only the port where the wall last was, every 3 seconds (`serialDiscovery.reofferSerialPort`. Other ports are not opened, so the FluidNC boards are not touched). It does not go looking after Disconnect was pressed. Re-plugging USB goes through the browser's `connect` event → discovery as before.
- koma sets the brightness cap to the project's value (`led.brightnessCap`) on every connect. If the value is the same, the board does nothing.
- koma also works with firmware 0.1 as is (no read-back, off at startup, as before).
- **While the host is absent, the picture circles the box (2026-10-22, firmware 0.3, not flashed to real hardware)**: if no valid command arrives for 10 seconds, the board shifts the displayed frame one step at a time to the neighboring strip along the wall, making one lap in 30 seconds (`IDLE_ROTATE_AFTER_MS` / `IDLE_ROTATE_PERIOD_MS` / `IDLE_ROTATE_DIRECTION` in `config.h`. +1 = counterclockwise seen from above). It passes to **the neighbor on the wall**, not in the tape's wiring order: the strip order is `layout::RING` in `firmware/src/layout.h` (74 strips, clockwise seen from above. The wiring of L1 / L2 / R2 / F1 / F2 is clockwise, B1 / B2 / R1 counterclockwise, F1's first strip and F2's last are at the corners of the R / L faces), a copy of koma's `src/addsub/led/layout.ts`. `src/addsub/led/layout.test.ts` reads the header and checks "all 74 strips once each, neighbors within 100 mm, clockwise, serpentine index matches" (if the layout changes, fix both). Only the output copy (`out`) is rotated; the `leds` visible to the host and the save stay as sent = READ returns the original picture. **The moment anything arrives from the host, it returns to the original picture**. For this, the sender (`WsFanout`) now sends a PING every 2 seconds while connected (`keepaliveMs`, default 2000, 0 disables. `WsFanout.test.ts`). It does not rotate while koma is connected (no worry of it rotating during a long exposure), but **it starts rotating 10 seconds after the PC sleeps, koma quits, or USB is unplugged**. Flashing follows the esptool procedure above (after Disconnecting the LED). Building with `pio run` is verified, **real hardware is unverified** (rotation direction, how a 405 ms step looks, the return the moment a PING arrives).
- **Unverified (real hardware)**: only as far as trying the save logic of `store.h` on a PC with an in-memory fake flash (one lap of the ring, power loss at each stage of saving → the previous frame survives, skipping corrupted slots). The actual save, restore at startup and 1-second re-send are unverified on real hardware. Points to watch: (1) whether the 1-second SHOW shows up in long exposures (re-latching the same data. If a problem, set `REFRESH_INTERVAL_MS` in `config.h` to 0 or longer), (2) that when a save (flash write, a few hundred ms) and koma's send overlap, it gets through with the 500 ms retry, (3) whether at reset Chrome gives a non-fatal error → a new stream (even if not, it should come back in a few seconds via the "if the port did get closed" path). The koma-side verification is headless Chromium + an in-page fake firmware 0.2 (start with a saved picture → read back on connect / fill → save → reset / reset before save → koma re-sends the latest / port drop → reconnect / koma reload / no searching after Disconnect) and vitest.

### The shot's LED record (2026-10-01)
**The RGB of all pixels** that were on the wall at the time of shooting is **recorded as is**. "Recall Shot Lighting (LED)" works even for shots taken with lighting that has no LED image (faces / Houdini live / manual fill / work light).

- **Recording**: `led.recordForShot()` (`shoot()` in App.vue calls it before the exposure and awaits it when the shot is finalized). The content is a copy, at exposure time, of the device-side buffer (`device.getLine(i)` = what was actually sent with LINE, after gain). It records **only when the wall is connected** (the preview buffer when not connected is not something "sent out", so it is not recorded). A write failure does not stop shooting (console.error only).
- **Location**: `led-wall/<first 16 digits of SHA-1>.ledwall` in the project folder (`src/addsub/led/wallRecord.ts`). The content hash is the name, so shots with the same lighting share one file. The format is `'KLW1' | u8 line count | u16le pixel count × lines | RGB…` (ws-fanout line order, 9,345 bytes for 3108 pixels). Not put in project.json (it would be ~37 MB for 3000 frames and make autosave heavy).
- **Shot side**: `shot.led = {layoutVersion, wall?, brightnessCap?}` (`ShotLedRecord`). `brightnessCap` is the firmware's brightness cap (record only, recall does not touch it). `file` (the lighting image) left in old shots is not read from 2026-10-02 on.
- **recall** (`sequence.recallLed`, right-click "Recall Lighting (Shot / Plan)"): restores the recorded pixels **as is** (`led.showWallRecord`: no gain, lines clipped to the current layout). **In cells with no shot or no pixel record, it falls back to the LED of that frame's plan (Houdini's Send Plans; interpolated frames use the previous key)** (2026-10-25. Before that it stopped with "no lighting recorded", and lighting delivered by Send Plans could not be shown from the right-click). If neither exists: "no lighting recorded, and none planned". "Move Rig to Shot / Plan Position" uses the same order (the shot's `rig` → plan → previz) and shows which was used in the Shot Sequence message.
- **Replay pass**: outputs the recorded pixels as is (no vertical shift by the lift is possible. No problem for faces uniform per face).

### Removed image-specified LED lighting (2026-10-02)
All paths that specify lighting with the unfolded-view image (`previz/led/NNNN.png`) were removed (user's decision). Lighting is only faces / Houdini live / manual fill / recall of a record.

- Removed: `led/sampler.ts` and `led/decode.ts`, the LED store's `showImage` / `showImageBlob` / `showFile` / `ensureFrame` / `followCapture` / `shown` / `lift`, the LED panel's Frame button, Follow, Shown, Top Y, the title bar's Follow, `project.addsub.led.topFilmY`, previz's `led` path and `ledTopFilmY`, the layout's `u` / `imageWidth`, `shot.led.file`, `image_width` / `u` of Houdini's `export_set_json()`.
- Kept: `project.addsub.led.gain` (applied to live colors), the layout's `pitch`, the shot's pixel record (above).
- **After work light / chase**: previously follow re-output the frame's lighting. Now the wall buffer just before turning it on is remembered and restored when done (`covered`). If live / faces is on, that is re-output instead. If another lighting is output during work light (fill, recall, etc.), the remembered picture is discarded.
- **The sequence's `led` step**: in normal shooting it turns work light off and calls `led.ensureShown()` (after flushing pending changes, sends the wall buffer once more and waits for ACK). Does nothing if the wall is not connected (previously a "no LED image" warning). Replay restores the recorded pixels. If there is no record, it skips with a warning.
- Old data: `led.topFilmY` in project.json, `led` in frames.json, `u` / `imageWidth` in set.json and the shot's `led.file` are ignored even if present (not actively deleted).
- Verification: vitest, headless Chromium (wall not connected) with fill → work light on / off → returns to the original color, quick on / off, combination with faces, the LED panel display. **With the wall connected (real hardware, MockDevice), the sequence's led step, and replay are unverified.**
- Files are not deleted (`led-wall/` remains even if shots are deleted. 9 KB per lighting). Not sent to the relay's display copy.
- Verified (Playwright + `MockDevice`): record with faces → off → recall matches on all lines, the same lighting gives the same file, the branch on lift change, no record when not connected. Real hardware not yet.

### Hard-coded LED layout and the output-mode radio (2026-10-16)
- **The layout is not edited in the GUI** (user's decision). The constants in `src/addsub/led/layout.ts` are the only source of truth: `LED_STRIPS` ([x, z] of the strips per line), `LED_PITCH` = 1370 / 41 ≈ 33.41 mm, `LED_TOP_Y` 1265 / `LED_BOTTOM_Y` −105 (42 pixels), `LED_WALL` (LED faces: x = ±900, z = −900 (B) / +1000 (F)). `LED_LAYOUT = buildLedLayout()`. Houdini's `/obj/LED_box` (`10_addsub_boxrig.hiplc`, in m, origin = the rig's Work origin) was read via MCP, and all 3108 pixels were confirmed to match within 0.001 mm.
  - L1 z 850→50, L2 z −50→−850 (x −900), B1 x −50→−850, B2 x 850→50 (z −900), R1 z −50→−850, R2 z 50→850 (x 900). **F1's 1st strip wraps around to the R face (x 900, z 950), F2's 10th to the L face (x −900, z 950)**, and the remaining 18 are at z 1000 with x 850→−850. 9 strips per line (10 for F), each line's 1st strip runs top→bottom, serpentine. Pixel count 378 ×6 + 420 ×2 = 3108.
  - If the wall changes, fix the constants and bump `LED_LAYOUT_VERSION` (`config.ts`, currently 2). It goes into the shot's `led.layoutVersion`. The default `layout_version` of `koma_bridge.py` on the Houdini side is also 2 (to match the version check of `led:frame`).
  - Removed: `LedLayoutParams` / `DEFAULT_LED_LAYOUT` / `project.addsub.led.layout` / `layoutVersion` (leftovers in old files are removed by `migrateAddsubData`), the LED panel's Layout…, the `led` of `set.json` (`ledLayoutFromSet`, `previz.setLed`. `geometry` remains). The frame lines in the 3D view come from `LED_WALL`. Gain is always shown in the LED panel.
  - The firmware has 420 on all lines. Longer-than-layout is fine; since 2026-12-06 only a shorter / missing line is reported ("Firmware lines too short", `checkLineCounts` in `stores/led.ts`).
- **The output mode is a radio** (`led.mode: 'off' | 'work' | 'live' | 'faces'`, `setMode()`. In 3 places, the LED panel / the title bar menu / the Houdini Live panel, the same `Tq.InputRadio`). The user pointed out that the previous Off button + 3 toggles Work light / Live / Faces was hard to understand.
  - **Off** = koma outputs nothing. Selecting it turns the wall off (`blackout()`). Manual fill and "Recall Shot Lighting" put that on the wall and drop the mode to off (the title bar shows `off (manual)`). Merely connecting does not overwrite the board's picture (as before).
  - **Work light** remembers the mode before entering and returns to it with `leaveWorkLight()` (the sequence's `led` step, before recall). If the return mode is off, it restores the wall from before it was turned on (`covered`). When the user picks Off on the radio, it turns off without restoring.
  - Restoration at the end of chase is as before (`covered` if the mode is off, re-output if live / faces).
  - Verification: vitest (spot values of the layout, pixel count, serpentine, wrap-around). Browser verification was without hardware.
### Lens table and focus modes (2026-10-17)
The Sigma 105mm Macro is a different lens from its marking at close range (pinhole focal length = f′(1 + m); measured, it is equivalent to 115-200 mm, not 105. Houdini's default `aperture` 41.42 is also wider than the fp's 35.9). To match CG, koma holds a **table per focus setting**: `project.addsub.lens` (`LensCalibration`: `sensorWidth` 35.9 / `originOffset` / `farStep` / `samples[]`), pure functions in `src/addsub/lens.ts` (vitest).

- **Measurement sheet** (Camera Control › Lens, "Paste" = clipboard, "Open…" = TSV / CSV): columns are `撮影距離 · Normalized Focus Distance · 画面中心から左端まで (mm)`, header row is skipped. 1 row = 1 target focused at that focus setting. **The shooting distance is the distance from the entrance pupil** (user's decision 2026-10-17, `originIsPupil` default on), so f = S·D/h is determined by that row alone, and the pupil position (forward of the rotation center) is taken from Calibration's `pupilOffset` z (the table's `distance` is relative to the rotation center = D + pupil). To measure from a reference point other than the pupil, turn `originIsPupil` off and enter `originOffset` (how many mm forward of the rotation center the reference point is); adding a 4th column with "the value read after moving the camera `farStep` (default 100 mm) farther without touching focus" gives that setting's f and Δ from the slope and intercept of the line (with 5 columns, the 4th is the far-side distance). If even one row has a 4th column, the other rows borrow a Δ interpolated from it by focus value.
- **Fit result** `LensTable` (focus → in-focus distance / pinhole focal / pupil, all in mm from the rotation center). `lensAtFocus` / `focusForDistance` are piecewise linear, clamped outside the range. If the project has a real folder, **`calibration.json`** is written automatically (`stores/lens.ts`, the "koma writes, Houdini reads" of §13.1).
- **Focus mode** (`project.addsub.focus.mode`, radio in the Lens panel): `normalized` = send Camera Control's 0-1 as is / `distance` = mm input in the Lens panel (converted to the normalized value by the table and sent; the Camera Control side is read-only) / `target` = **autofocus**: the distance along the optical axis to `focus.target` (Work coordinates mm; there is a button to copy the "Aim Camera at Work Point" point) is computed from the rig's WPos (`workAxesToCameraPose` → projected from the rotation center onto the `R·(0,0,−1)` direction), converted to the normalized value by the table and sent to the camera (300 ms throttle, not sent if the difference is under 0.003). During target, Go to Plan's `focusDistance` is not applied (`sequence.ts`). shoot condition: no table / the camera does not accept it (**the Sigma fp can only write the focus position in AF mode** — `TethrSigma.getFocusDistanceDesc`) / rig not reporting / outside the table's range (warning) / the camera is still 0.01 or more from the target.
- **Focus in the Plan panel** is shown in mm if there is a table (stored as the normalized value as before). The issue where the input was disabled for a range-type config when the plan had no value was fixed by showing the camera's current value dimmed and writing to the plan on the first edit (the same value echoed back is not treated as an edit).
- **Houdini** `scripts/houdini/koma_lens.py` (`load` / `at_focus` / `at_distance` / `at_pupil_distance` / `camera_values` / `apply` / `setup` / `focus_distance_mm`) and the shelf tool **Lens Setup**: adds a "Koma Lens" folder to the camera (`koma_project` / **`koma_focus_target`** (object reference) / `koma_focus_mm` / `koma_unit`) and puts Python expressions on `aperture` / `focal` / `focus`. **If a target object (Null) is set, the table is looked up by the distance of its position projected onto the camera's optical axis (−Z)**, otherwise by `koma_focus_mm`. The distance is from the camera origin = entrance pupil, so the lookup is shifted by `pupil` relative to the table's rotation-center-based distance (`at_pupil_distance`, 3 iterations in case the pupil moves with focus). If the camera or the Null moves, focal / focus follow; if koma rewrites `calibration.json` (reloaded by mtime), that follows too. The shelf tool creates a Null at `/obj/focus_target` if there is no target. **Applied to `/obj/cam` in `10_addsub_boxrig.hiplc` via MCP on 2026-10-18** (`/obj/focus_target` created at the origin. Camera height 392 mm → focal 168.5 / focus 0.392 m; raising the Null +100 mm follows to focal 256.9 / focus 0.292. The hip is unsaved).
- The measurement sheet itself is `scripts/lens/sigma-105-macro-2026-10-17.tsv` (24 rows, distance from the pupil). By f = S·D/h, n 0 → 313 mm, 0.448 → 169, 0.777 → 128 (on the way to 105 at infinity). The 765 row (104.2) is 2-3 mm smaller than the trend of its neighbors, possibly a misreading.
- **Focus trim (2026-10-23)**: on real hardware "focus lands about 15 mm beyond the aimed point", so `project.addsub.lens.focusTrim` (mm, default 0, "Focus trim" in the Lens panel) was added. `fitLensTable` adds it as is to the in-focus distance of every row (+15 = tells the table that focus is 15 mm farther than the sheet's distance). **focal and pupil are not changed** (the image width at the target does not depend on where focus lands). Affects the inverse lookup of Distance / Target modes, the mm display in the Plan panel, and `calibration.json` (Houdini). The cause is undetermined (offset in the focus-by-wire reported value, a wrong estimate of the pupil position, the measurement's reference point). If the **scale** of the Houdini overlay is also off by a few %, the cause is the reference point of the distance, and then adding it to the sheet's distance column and re-reading is the correct fix (focal changes too).
- **Focal Length comes from the table** (2026-10-18, user's decision): the lens always returns the marked 105 as focal length, but what the picture actually is is the table's pinhole focal length. When there is a table, Camera Control's F.L. shows `lens.focalLength` (the focal looked up in the table from the current normalized focus, 1 decimal) read-only (`overrides` prop of `CameraControl`, generic), and the shot's `cameraConfigs.focalLength` is also overwritten with that value at capture (`App.vue shoot()`). The camera's reading only remains in `project.cameraConfigs`.
- **`machine.wpos` does not fall back to MPos** (2026-10-17, user's decision): previously `wpos` returned `mpos` as is before the WCO arrived, so the Target mode distance was computed in machine coordinates (around Y −1300) and stuck to the near end of the table. Now it is `{}` until the WCO arrives (readers already guard with `?? 0` or `!== undefined`). addsub's distance calculation uses `rigWork.toWork(rig.mpos)` like everything else.
- Checked: vitest (parse, fit, borrowing the pupil, interpolation, inverse lookup), headless Chromium (paste → 25 readings / 24 rows, switching the radio to target gives "Box Rig not connected"). **mm input / autofocus on a real camera and the distance calculation on the real rig are unverified.**

### Direct control from Houdini (2026-09-28, implementation of §13.2)
Houdini's LED point cloud (1 point = 1 pixel, ws-fanout line order, `Cd` = 0-1 RGB, `face` attribute = line name L1…F2, P is Box Rig machine coordinates in m) is fed to koma both via file (layout) and in real time (color, camera, frame).

- **Layout = `previz/set.json`**: added `led.frame: "rig"` (default `world`) and `led.unit: "m"` (default mm). koma converts to world with `rigOffset`, so the LEDs can be written in physical coordinates fixed to the rig (set.json is unchanged by recalibration). Exported by `export_set_json()` in `scripts/houdini/koma_bridge.py`.
- **Real time = koma-relay's `role=control`**: a third kind of client. `{type:'control', topic, data}` is forwarded as is to capture (koma); it can receive state broadcasts like exhibit. It needs the same token as capture. On the koma side `relay.onControl(topic, handler)` (generic) → `src/addsub/stores/houdini.ts` wires the topics, switches in `HoudiniPanel.vue` (right pane "Houdini Live"). **Nothing moves just because Houdini connected** (a switch per topic).
  - `led:frame` `{rgb: base64 (all lines concatenated, 3 byte/pixel), layoutVersion}` → `led.pushLiveFrame()`. The LED store's **`mode === 'live'`** (the `liveLight` toggle until 2026-10-16). Of frames arriving during a latch, only the latest is kept (no lag when scrubbing). `led.showColors()` is the generic API that outputs pixel colors directly (no image sampling, gain is applied).
  - `rig:pose` `{position, rotation|angles, frame: film|world|rig, unit}` or `{axes:{x,y,z,a,b,c}}` → IK → only when inside `rigLimits`, the sequence is stopped, and Idle/Jog: an absolute jog with `$J=G90 G53` (the previous jog is cancelled with 0x85, 200 ms interval, `addsub.houdini.rigFollowFeed` default 600 mm/min). **`rigFollow` is not persisted and is off at startup**, and turns off automatically when a sequence starts.
  - `timeline:frame` `{frame}` (previz number) → subtract `previzFrameOffset` and go to that preview frame (`followTimeline`, default on).
- **Houdini side `scripts/houdini/koma_bridge.py`**: no dependencies (a minimal WebSocket client using only the standard library, with a reader thread that answers the relay's ping with pong). `KomaBridge(url).send_led(geo)` / `send_camera(cam)` / `send_pose()` / `send_axes()` / `send_frame()`, playbar linkage with `follow_playbar(led_node=, camera=)`. Verified working (relay + fake capture + Python, forwarding of the 3 topics and ping survival). The browser side (switch in koma itself → LED/rig) is unverified both on real hardware and with a hardware-less mock.
- **Shelf "Koma"** (2026-10-01, `scripts/houdini/toolbar/koma.shelf` + `koma_shelf.py`): `python3 scripts/houdini/install.py [21.0]` writes `$HOUDINI_USER_PREF_DIR/packages/koma.json` (`hpath` = `scripts/houdini`, env `KOMA_HOUDINI`) → restart Houdini → + in the shelf area > Shelves > Koma. Tools: **LED Live** (toggle for playbar linkage; sends the frame number and LED colors every frame) / **LED Send** (the current frame once) / **Koma Stop** (stop linkage + disconnect) / **Export Set** (pick the project folder and write `previz/set.json`) / **Koma Settings** (relay URL, token, LED node, camera). Settings are in `$HOUDINI_USER_PREF_DIR/koma_bridge.json`. The LED node is the saved one, or else the selected SOP (saved the first time). The connection and the playbar callback are held by the module, so they last for the Houdini session. Checked with hython (loading the shelf, a single send, linkage on/off, the error when the relay is unreachable, set.json); hython has no playbar, so it was fired with a stand-in. **Button operation in GUI Houdini and the real playbar are unverified.**
- (2026-10-02) Lighting by unfolded-view PNG was abolished. Direct colors from Houdini are the way to specify lighting, on the premise that Houdini knows the filmLift shift.

**The 3 tools on the Houdini shelf (2026-10-16)** — the user's requests: "LED and camera of every frame in in-out onto the current layer", "sync the rig to Houdini's camera", "LED updates live with the cook".
- **LED Live** (`toggle_led_live`, the old `toggle_follow` is an alias): follows **the LED node's cook**, not the playbar. `KomaBridge.follow_live()` checks every 100 ms with `hou.ui.addEventLoopCallback`, cooks if `node.needsToCook()`, and sends `led:frame` if `cookCount()` changed (upstream parameter changes show on the wall even for a node that is not displayed). The frame number is also sent on change. hython has no event loop, so this is UI-only. On the koma side, as before, Houdini Live > LED = Live.
- **Camera Live** (`toggle_camera_live`): in the same polling, sends `rig:pose` whenever the camera's `worldTransform()` changes (moving in the viewport, playbar, parameters, any of them). The camera is `camera` in Koma Settings; if unset, the selected cam object is used and saved. koma only moves when Houdini Live > Rig is on (inside travel limits, sequence stopped). LED and Camera share one polling loop (`_restart_live`).
- **Send Plans** (`send_plans`): takes in-out and **the selected layer** from the **`project` state** koma publishes to the relay (`relayPublish.ts`: `previewRange` / `currentLayer` (selected) / `captureLayer` / `previzFrameOffset` / `layers`), and for each koma frame puts Houdini at frame `koma + previzFrameOffset`, cooks the LED node, and sends the camera pose (world, m) and the RGB of all pixels (base64) as **a `setPlan` inbox patch** (1 patch per frame, `onConflict: overwrite`) over the relay's **`inbox` control topic**. The result comes back as the `inbox:result` state (`KomaBridge.send_patch` waits by id), and frames rejected for being outside travel limits etc. are shown together at the end (the other frames go in). Interruptible with `hou.InterruptableOperation`; the playbar is restored. **Focus is sent along too (2026-10-18)**: if the camera has the Koma Lens folder (`koma_lens.setup`), the distance to the focus target at that frame (the `koma_focus_target` Null or `koma_focus_mm`) is converted to the normalized value by the lens table and put in `plan.cameraConfigs.focusDistance` (`KomaBridge.camera_focus`, `plan_op(focus=True)`). On the koma side it is `importConfigs`'d as before at Go to Plan / the sequence's capture (**if the focus mode is Target the plan's value is ignored**, so keep it on Normalized or Distance. The camera in AF mode). The camera pose is `worldTransform()`, so even if both `cam_parent` and `cam` have keys the composed value goes in. Checked with a dry run of `plan_op` inside Houdini (pose and focus values 0.26 → 0.63 at F0 / 10 / 20 / 39). Sending via the relay is unverified.
- koma side: `relay.onControl('inbox')` (`stores/houdini.ts`) → `inbox.applyPatch(patch, name)` (`stores/inbox.ts`; all-or-nothing, same as MCP's `apply_patch`) → `relay.publish('inbox:result', {id, from, …outcome})`. A project not yet saved to a folder is rejected with `the project has no folder yet`. It also appears in the title bar's inbox under the name `relay:<client>:<id>`.
- **Extension of the `setPlan` op** (`inboxOps.ts`): `plan.camera` accepts the same pose message as `rig:pose` (`position` + `rotation`|`angles`, `frame` world|rig, `unit` m|mm. `src/addsub/poseMessage.ts parseCameraPoseMessage`, the same function as `rig:pose`), stores it as `camera` in world mm, and unless `solveRig: false`, **also solves `rig` (work coordinates) by IK and stores it** (with a travel-limits check. The numbers appear in the Plan panel, and Go / shoot condition look at rig as before). `plan.led` is `{rgb: base64}` (rejected if the pixel count differs from the layout) → written to `led-wall/<hash>.ledwall` and `{file, layoutVersion}` is stored (same file format and location as shot records. It is written at the validation stage, but being content-addressed it does no harm if rejected). `{file}` can also point to an existing record.
- **`FramePlan.led`** (`plan.ts`): interpolation holds the previous key. The sequence's `led` step does `led.showWallRecord(file)` if the plan has `led` (no gain, same as reproducing a record), otherwise the usual `ensureShown()`. Go to Plan also shows the wall first (`what.led`). An LED row in the Plan panel (hash, Show, ×).
- Verified (relay 7799 + dev + `koma_bridge` without Houdini): receiving the `project` state, setPlan for 4 frames (camera → rig solved, 4 LED record files, pixels come back with `showWallRecord`), rejections for pixel-count mismatch / outside travel limits / conflict come back in `inbox:result`. **Houdini's GUI (event loop polling, behavior of `needsToCook` / `cookCount`, InterruptableOperation) and the real wall are unverified.**

### Test data: importing the 2021 VICE shoot (Dragonframe)
- `scripts/import-dragonframe.mjs <dgn-root> <dest> --name …` converts a Dragonframe `.dgn` into a koma project (a named layer per take, frames start at 0. Frames dropped from the EDL go into `_trash` with "the frame they were shot at". Metadata from EXIF + take.xml, camera clock corrected by FIRST FRAME in meta.txt. jpg is shrunk to 3000px, lv is 1920px, RAW is not copied, name only).
- Generated: `~/Dropbox/Works/2024/10_addsub/capture/vice-tests-2021` ("VICE tests 2021", 14 takes = 440 frames + 145 discarded, 1.2 GB). Presets "All takes" / "Main only".
- `scripts/import-sequence.mjs <dir> <project> --name …` adds an image sequence as a layer (`Previz (shapes)` = the 840 images of `prj/render/2024_10_addsub_shapes.viewport_preview1_cache`, already imported).
- The exhibit targets only the layers of **a preset named "Exhibit"** if one exists (to exclude reference layers such as previz). In vice-tests-2021, "Exhibit" = the 14 shot-take layers (previz excluded).
- Added `exhibit.html?opfs=<name>&seed=<url>` for checking the exhibit page (without a folder picker, it pours project.json and lv from the URL into OPFS and reads them). In dev, the real folder is served through the `public/_dev-*` symlinks (gitignored).

### Removed the tracker and DMX from `yarn aux` (2026-10-01)
- `dev_modules/aux-manager` is now **only the ptpcamera kill and the OSC bridge (WebSocket 8080 ↔ UDP in 5200 / out 5201)** (on 2026-10-23 the MCP tools bridge and the Ink screen were added, and `yarn dev` starts aux along with it. CLAUDE.md "aux and `yarn dev`"). The Vive Tracker (launching libsurvive's `survive-cli`, parsing POSE, smoothing, outlier gate, recalibration) and DMX (Art-Net, `/dmx<N>`) were deleted, as were `yarn recal` / `yarn raw` and the dependencies (`dmx-ts` / `artnet` / `fps`). The CLAUDE.md section "Acquiring the aux tracker (libsurvive)" is a record of `main` and does not apply to this branch's `yarn aux`.
- What was kept: `dev_modules/libsurvive/` (prebuilt binaries), and on the koma side `stores/tracker.ts` / `auxDevices.ts` / `dmx.ts` / `DmxControl.vue` (the tracker is always disabled; the DMX sliders and blackout just emit `/dmx<N>` over OSC and reach nothing). OSC `/shoot` works as before.

### Trying things locally (checks without hardware)
- `yarn test` (parse, IK, LED map).
- Flash FluidNC onto an ESP32 dev board and write `name: BoxRig` in config.yaml, and identification, auto-reconnect, jog sending and waiting for Idle can be checked even without motors. With `name: AST200` it is the mill side.
- Flash `dev_modules/ws-fanout/firmware` onto the same board (some NodeMCU units need BOOT held down), and it gets through INFO / SHOW ACK even with no LEDs connected.

### Not implemented (things in the spec)
- §8.1 AE real-time preview, §9 casting outside the museum (inside the museum, koma-relay's WebRTC suffices), §12 calibration wizard, §13.2 real-time communication with Houdini, §14 layer kinds and storage folders, §15's 3D pane (currently a numeric display of coordinates) and the `_lv` cache, the relay's launchd / kiosk startup procedure, lost-step detection.
