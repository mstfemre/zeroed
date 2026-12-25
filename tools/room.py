"""The training room, path traced with Blender:

    EXP=.6 SPP=128 blender -b -P room.py -- OUT_DIR cube    the 6 faces the game uses (assets/room_*.jpg)
    EXP=.6 blender -b -P room.py -- OUT_DIR view            two quick previews

assets/refl_*.jpg are the same faces at 128 px, reflected in the targets.
"""
import bpy, sys, os, math, random
def cycles(samples=64):
    s=bpy.context.scene; s.render.engine='CYCLES'
    p=bpy.context.preferences.addons['cycles'].preferences
    for t in('OPTIX','CUDA'):
        try:
            p.compute_device_type=t; p.get_devices(); break
        except Exception as e: print(e)
    for d in p.devices: d.use=d.type in('OPTIX','CUDA')
    s.cycles.device=os.environ.get('DEV','GPU'); s.cycles.samples=samples; s.cycles.use_denoising=True
    s.cycles.adaptive_threshold=.02
    print('DEV',[(d.name,d.type,d.use) for d in p.devices])
W, mode = sys.argv[sys.argv.index('--') + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True); S = bpy.context.scene
R, LOW, HIGH = 13.0, -3.4, 8.6           # half width, floor, ceiling (the eye is at 0)

def mat(name, color, rough=.5, glow=0, metal=0):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if glow: b.inputs['Emission Color'].default_value = (*color, 1); b.inputs['Emission Strength'].default_value = glow
    return m
random.seed(4)
walls = [mat('wall%d' % i, tuple(c * k for c in (.47, .57, .67)), .38) for i, k in enumerate((.84, .92, 1, 1.07))]; band = mat('band', (.17, .25, .34), .45); gap = mat('gap', (.10, .15, .21), .7)
floor = mat('floor', (.085, .125, .175), .16); ceil = mat('ceil', (.20, .26, .33), .7); beam = mat('beam', (.10, .14, .20), .5)
cyan = mat('cyan', (.05, .75, .85), .5, 5); lamp = mat('lamp', (.86, .94, 1), .5, 7)

def box(x, y, z, sx, sy, sz, m, bevel=0, turn=0):
    bpy.ops.mesh.primitive_cube_add(size=1); o = bpy.context.object; o.scale = (sx, sy, sz)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel: b = o.modifiers.new('b', 'BEVEL'); b.width = bevel; b.segments = 3
    c, s = math.cos(turn), math.sin(turn); o.location = (x * c - y * s, x * s + y * c, z); o.rotation_euler[2] = turn
    o.data.materials.append(m); return o
H = HIGH - LOW
box(0, 0, LOW - .55, 2 * R + 2, 2 * R + 2, 1, gap); box(0, 0, HIGH + .6, 2 * R + 2, 2 * R + 2, 1, ceil)
n = 10; t = 2 * R / n
for i in range(n):
    for j in range(n): box(-R + t * (i + .5), -R + t * (j + .5), LOW - .05, t - .025, t - .025, .1, floor, .012)
for k in range(4):
    a = k * math.pi / 2
    box(0, R + .5, LOW + H / 2, 2 * R + 2, .8, H + 1, gap, 0, a)
    rows = [(LOW + .35, 1.3, band)] + [(LOW + 1.65 + i * 2.6, 2.6, None) for i in range(4)]
    for z, h, m in rows:
        top = min(z + h, HIGH)
        for i in range(8):
            w = 2 * R / 8
            box(-R + w * (i + .5), R + .02, (z + top) / 2, w - .035, .2, top - z - .03, m or random.choice(walls), .035, a)
    box(0, R - .03, LOW + .17, 2 * R, .12, .07, cyan, 0, a)                         # floor light
    box(0, R - .03, HIGH - .12, 2 * R, .12, .05, lamp, 0, a)                        # ceiling light
    box(R - .02, R - .02, LOW + H / 2, .5, .5, H, band, .06, a)                     # corner post
for x in (-7.8, -2.6, 2.6, 7.8): box(x, 0, HIGH + .02, 1.3, 22, .1, lamp)
for i in range(6): box(-13 + i * 5.2, 0, HIGH - .15, .5, 26, .55, beam, .04)             # ceiling beams
for i in range(5): box(0, -10.4 + i * 5.2, HIGH - .1, 26, .35, .4, beam, .04)
for k in range(4):                                                                          # wall lights, kept above the height where targets appear
    a = k * math.pi / 2
    for x in (-9.75, 9.75):
        box(x, R - .1, 5.4, .34, .1, 4.2, gap, .02, a); box(x, R - .17, 5.4, .07, .04, 4.0, cyan, 0, a)
w = bpy.data.worlds.new('w'); S.world = w; w.use_nodes = True; w.node_tree.nodes['Background'].inputs[0].default_value = (.5, .6, .7, 1); w.node_tree.nodes['Background'].inputs[1].default_value = 0
cycles(int(os.environ.get('SPP', '48'))); S.cycles.max_bounces = 8; S.cycles.diffuse_bounces = 6
S.view_settings.view_transform = 'AgX'; S.view_settings.look = 'AgX - Medium High Contrast'; S.view_settings.exposure = float(os.environ.get('EXP', '0'))
c = bpy.data.cameras.new('c'); o = bpy.data.objects.new('c', c); S.collection.objects.link(o); S.camera = o; c.clip_start = .05
def shot(rx, rz, path):
    o.rotation_euler = (math.radians(rx), 0, math.radians(rz)); S.render.filepath = path; bpy.ops.render.render(write_still=True)
if mode == 'view':
    c.angle_x = 2 * math.atan(4 / 3 * math.tan(math.radians(73.74 / 2))); S.render.resolution_x = 960; S.render.resolution_y = 720
    shot(90, 0, W + '/v0.png'); shot(90, 45, W + '/v45.png')
else:
    c.angle = math.pi / 2; S.render.resolution_x = S.render.resolution_y = 2560
    for name, (rx, rz) in dict(n=(90, 0), e=(90, -90), s=(90, 180), w=(90, 90), u=(180, 0), d=(0, 0)).items(): shot(rx, rz, f'{W}/{name}.png')
