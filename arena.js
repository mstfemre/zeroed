/* The 3D scene: a clean training room with round targets. The room is a path traced 360 degree picture
   (Blender, see tools/room.py), because the player only turns and never walks. Targets and effects are live. */
(window => {
  'use strict';

  const T = window.THREE, RAD = Math.PI / 180;
  const FOV = 73.74, WALL = 13, FLOOR = -3.4, DISTANCE = 9;   // metres, seen from the eye at the origin
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const jitter = r => (Math.random() - 0.5) * 2 * r;

  /* The room seen in the balls. The pictures look outwards, so z is mirrored when the shader reads the cube. */
  async function reflections() {
    const cube = new T.CubeTexture(await Promise.all([...'ewudns'].map(name => new T.ImageLoader().loadAsync('assets/refl_' + name + '.jpg'))));
    cube.colorSpace = T.SRGBColorSpace;
    cube.generateMipmaps = true;
    cube.minFilter = T.LinearMipmapLinearFilter;
    cube.needsUpdate = true;
    return cube;
  }
  function radial(stops) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), fill = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    c.width = c.height = 128;
    stops.forEach(([at, color]) => fill.addColorStop(at, color));
    g.fillStyle = fill;
    g.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  }

  function create(canvas) {
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x7f93a6);
    const scene = new T.Scene(), camera = new T.PerspectiveCamera(FOV, 1, 0.05, 200);

    // ------------------------------------------------------------ room
    const faces = { n: [0, 0], e: [0, -90], s: [0, 180], w: [0, 90], u: [90, 0], d: [-90, 0] };
    const loadRoom = Object.entries(faces).map(async ([name, [x, y]]) => {
      const map = await new T.TextureLoader().loadAsync('assets/room_' + name + '.jpg');
      map.colorSpace = T.SRGBColorSpace;
      map.anisotropy = 8;
      renderer.initTexture(map);
      const side = new T.Group(), face = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ map, depthWrite: false, depthTest: false }));
      side.rotation.set(x * RAD, y * RAD, 0, 'YXZ');
      side.scale.setScalar(50);
      face.position.z = -1;
      face.renderOrder = -10;
      side.add(face);
      scene.add(side);
    });

    // ------------------------------------------------------------ targets
    // Glossy plastic: lit by the ceiling, reflects the room, darker at the rim so the edge stays sharp on the wall.
    const sphere = new T.SphereGeometry(1, 64, 40), env = { value: null };
    const loadReflections = reflections().then(cube => { env.value = cube; });
    const material = () => new T.ShaderMaterial({
      uniforms: { base: { value: new T.Color(0x00d2de) }, glow: { value: 0 }, env },
      vertexShader: 'varying vec3 n, v; void main() { vec4 p = modelMatrix * vec4(position, 1.); n = normalize(mat3(modelMatrix) * normal); v = cameraPosition - p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }',
      fragmentShader: `uniform vec3 base; uniform float glow; uniform samplerCube env; varying vec3 n, v;
        void main() {
          vec3 N = normalize(n), V = normalize(v), R = reflect(-V, N);
          float up = N.y * .5 + .5, facing = max(dot(N, V), 0.), rim = 1. - facing;
          vec3 c = base * mix(.34, 1.05, smoothstep(0., 1., up)) + base * .12 * facing;
          c += vec3(0., .16, .2) * pow(1. - up, 3.);
          vec3 room = textureCube(env, vec3(R.xy, -R.z), 1.).rgb;
          c += (room * .35 + pow(room, vec3(5.)) * 1.5) * mix(.16, .55, rim * rim);
          vec3 h = normalize(V + normalize(vec3(-.25, 1., 0.) + V * .35));
          c += vec3(.85, 1., 1.) * (.75 * pow(max(dot(N, h), 0.), 90.) + .1 * pow(max(dot(N, h), 0.), 9.));
          c *= mix(1., .3, smoothstep(.62, 1., rim));
          c = mix(c, vec3(.45, 1., .62) * mix(.75, 1.05, up), glow);
          gl_FragColor = vec4(c, 1.);
          #include <colorspace_fragment>
        }`
    });
    const shade = radial([[0, '#02101cff'], [0.35, '#02101cb0'], [0.7, '#02101c30'], [1, '#02101c00']]);
    function newTarget() {
      const t = { mesh: new T.Mesh(sphere, material()), shadow: new T.Sprite(new T.SpriteMaterial({ map: shade, transparent: true, opacity: 0.34, depthWrite: false, depthTest: false })) };
      t.shadow.renderOrder = -5;
      scene.add(t.mesh, t.shadow);
      return t;
    }
    const live = [], spare = [], byId = new Map(), shotIds = new Set();
    function place(t, yaw, pitch) {
      const a = yaw * RAD, p = pitch * RAD;
      t.mesh.position.set(Math.cos(p) * Math.sin(a), Math.sin(p), -Math.cos(p) * Math.cos(a)).multiplyScalar(DISTANCE);
      // Soft shadow on the wall, a little below the ball because the light comes from the ceiling.
      t.shadow.position.copy(t.mesh.position).multiplyScalar(1.25);
      t.shadow.position.y -= t.radius * 1.5;
      t.shadow.scale.setScalar(t.radius * 4.4);
    }
    function setTargets(list) {
      const keep = new Set(list.map(t => t.id));
      for (let i = live.length - 1; i >= 0; i--) {
        const t = live[i];
        if (keep.has(t.id)) continue;
        live.splice(i, 1);
        byId.delete(t.id);
        t.mesh.visible = t.shadow.visible = false;
        spare.push(t);
      }
      shotIds.clear();
      for (const item of list) {
        let t = byId.get(item.id);
        if (!t) {
          t = spare.pop() || newTarget();
          t.id = item.id;
          t.age = 0;
          t.glow = 0;
          t.mesh.visible = t.shadow.visible = true;
          live.push(t);
          byId.set(t.id, t);
        }
        // The edge of the ball is exactly the edge of the hit circle.
        t.radius = DISTANCE * Math.sin(item.size * RAD / 2);
        t.mesh.scale.setScalar(t.radius);
        place(t, item.yaw, item.pitch);
      }
    }
    function move(id, yaw, pitch) {
      const t = byId.get(id);
      if (t) place(t, yaw, pitch);
    }

    // ------------------------------------------------------------ effects
    const effects = [], aim = new T.Vector3();
    const dot = radial([[0, '#ffffffff'], [0.5, '#ffffffe0'], [0.62, '#ffffff00'], [1, '#ffffff00']]);
    const ring = radial([[0, '#ffffff00'], [0.7, '#ffffff00'], [0.84, '#ffffffff'], [0.95, '#ffffff00'], [1, '#ffffff00']]);
    const soft = radial([[0, '#ffffffff'], [0.25, '#ffffff90'], [0.6, '#ffffff20'], [1, '#ffffff00']]);
    const mark = radial([[0, '#0b1a27e0'], [0.3, '#0b1a27b0'], [0.5, '#0b1a2730'], [1, '#0b1a2700']]);
    function sprite(map, color, at, size, life, glow = false) {
      let s = effects.find(e => !e.life && e.mesh.material.map === map && e.glowing === glow);
      if (!s) {
        s = { glowing: glow, mesh: new T.Sprite(new T.SpriteMaterial({ map, transparent: true, depthWrite: false, depthTest: false, blending: glow ? T.AdditiveBlending : T.NormalBlending })), velocity: new T.Vector3() };
        s.mesh.renderOrder = 6;
        scene.add(s.mesh);
        effects.push(s);
      }
      s.mesh.visible = true;
      s.mesh.renderOrder = 6;
      s.mesh.material.color.set(color);
      s.mesh.position.copy(at);
      s.velocity.set(0, 0, 0);
      Object.assign(s, { size, life, age: 0, grow: 0, drag: 0, alpha: 1 });
      return s;
    }
    // Pieces of a broken ball: curved shell fragments that tumble and fall.
    const SHARDS = 96, shards = [], none = new T.Matrix4().makeScale(0, 0, 0), pose = new T.Object3D();
    const shell = new T.InstancedMesh(new T.SphereGeometry(1, 5, 4, 0, 0.95, 0.9, 0.8).translate(-0.4, -0.27, -0.8),
      new T.MeshBasicMaterial({ side: T.DoubleSide }), SHARDS);
    shell.frustumCulled = false;
    for (let i = 0; i < SHARDS; i++) {
      shell.setMatrixAt(i, none);
      shell.setColorAt(i, new T.Color([0x00c4d0, 0x05e2ea, 0x8ff8f6, 0x008f9f][i % 4]));
      shards.push({ life: 0, at: new T.Vector3(), velocity: new T.Vector3(), spin: new T.Vector3(), turn: new T.Euler() });
    }
    scene.add(shell);
    let nextShard = 0;
    function shatter(at, r) {
      for (let i = 0; i < 16; i++) {
        const s = shards[nextShard++ % SHARDS];
        s.velocity.set(jitter(1), jitter(1), jitter(1)).normalize();
        s.at.copy(at).addScaledVector(s.velocity, r * 0.7);
        s.velocity.multiplyScalar(r * (9 + Math.random() * 13));
        s.velocity.y += r * 5;
        s.spin.set(jitter(16), jitter(16), jitter(16));
        s.turn.set(jitter(3), jitter(3), jitter(3));
        s.size = r * (0.35 + Math.random() * 0.4);
        s.fall = r * 60;
        s.age = 0;
        s.life = 0.28 + Math.random() * 0.16;
      }
    }
    function moveShards(dt) {
      let any = false;
      for (let i = 0; i < SHARDS; i++) {
        const s = shards[i];
        if (!s.life) continue;
        any = true;
        s.age += dt;
        if (s.age >= s.life) { s.life = 0; shell.setMatrixAt(i, none); continue; }
        s.velocity.multiplyScalar(Math.exp(-3 * dt));
        s.velocity.y -= s.fall * dt;
        s.at.addScaledVector(s.velocity, dt);
        s.turn.x += s.spin.x * dt; s.turn.y += s.spin.y * dt; s.turn.z += s.spin.z * dt;
        pose.position.copy(s.at);
        pose.rotation.copy(s.turn);
        pose.scale.setScalar(s.size * Math.min(1, 2.2 * (1 - s.age / s.life)));
        pose.updateMatrix();
        shell.setMatrixAt(i, pose.matrix);
      }
      if (any) shell.instanceMatrix.needsUpdate = true;
    }
    // A short streak of light from below the lower right of the screen to the point that was hit.
    const streak = new T.Mesh(new T.CylinderGeometry(1, 0.35, 1, 6, 1, true).translate(0, 0.5, 0),
      new T.MeshBasicMaterial({ color: 0xbffcff, transparent: true, opacity: 0, depthTest: false, depthWrite: false, blending: T.AdditiveBlending }));
    const from = new T.Vector3(), way = new T.Vector3(), unit = new T.Vector3(), UP = new T.Vector3(0, 1, 0);
    let streakAge = 1;
    streak.renderOrder = 5;
    streak.frustumCulled = false;
    scene.add(streak);
    function shoot(to) {
      from.set(0.72, -0.8, -1).applyQuaternion(camera.quaternion);
      way.copy(to).sub(from);
      streak.position.copy(from);
      streak.quaternion.setFromUnitVectors(UP, unit.copy(way).normalize());
      streak.scale.set(0.012, way.length(), 0.012);
      streakAge = 0;
    }
    function shot(hitId) {
      const t = hitId == null ? null : byId.get(hitId);
      camera.getWorldDirection(aim);
      // Where the shot meets the wall, floor or ceiling.
      const far = Math.min(WALL / Math.max(Math.abs(aim.x), Math.abs(aim.z), 1e-6), aim.y < 0 ? FLOOR / aim.y : 8.6 / Math.max(aim.y, 1e-6)) * 0.98;
      if (t) {
        const at = t.mesh.position, r = t.radius;
        shoot(at);
        shatter(at, r);
        const wash = sprite(soft, 0x1fe6ee, way.copy(at).multiplyScalar(1.3), r * 13, 0.2, true);     // light on the wall
        wash.alpha = 0.34;
        wash.mesh.renderOrder = -2;
        sprite(soft, 0xffffff, at, r * 4.2, 0.06, true).alpha = 0.85;                                  // flash
        sprite(ring, 0xffffff, at, r * 2, 0.2).grow = r * 16;
        for (let i = 0; i < 10; i++) {
          const s = sprite(dot, i % 2 ? 0x9ffbff : 0xffffff, at, r * (0.12 + Math.random() * 0.2), 0.16 + Math.random() * 0.16, true);
          s.velocity.set(jitter(1), jitter(1), jitter(1)).normalize().multiplyScalar(r * (16 + Math.random() * 18));
          s.drag = 7;
        }
      } else {
        aim.multiplyScalar(far);
        shoot(aim);
        sprite(mark, 0xffffff, aim, 0.24, 1.4).mesh.renderOrder = -1;
        sprite(ring, 0x0b2233, aim, 0.1, 0.22).grow = 2.4;
        for (let i = 0; i < 6; i++) {
          const s = sprite(dot, 0xe8f6ff, aim, 0.03 + Math.random() * 0.04, 0.14 + Math.random() * 0.12, true);
          s.velocity.set(jitter(1), jitter(1) + 0.3, jitter(1)).normalize().multiplyScalar(2 + Math.random() * 3);
          s.drag = 6;
        }
      }
    }

    let last = null, tracking = false, clock = 0, lobby = null;
    function resize(aspect) {
      camera.aspect = aspect;
      camera.fov = FOV;
      camera.updateProjectionMatrix();
      renderer.setSize(innerWidth, innerHeight, false);
    }
    function step(now) {
      const dt = last === null ? 0 : clamp((now - last) / 1000, 0, 0.1);
      last = now;
      clock += dt;
      for (const t of live) {
        t.age += dt;
        t.glow += ((tracking ? 0.8 : 0) - t.glow) * Math.min(1, dt * 25);
        t.mesh.material.uniforms.glow.value = Math.max(t.glow, 0.7 * (1 - t.age / 0.09));   // short flash when it appears
      }
      moveShards(dt);
      streakAge += dt;
      streak.material.opacity = Math.max(0, 0.5 * (1 - streakAge / 0.07));
      streak.visible = streakAge < 0.07;
      for (const s of effects) {
        if (!s.life) continue;
        s.age += dt;
        if (s.age >= s.life) { s.life = 0; s.mesh.visible = false; continue; }
        s.velocity.multiplyScalar(Math.exp(-s.drag * dt));
        s.mesh.position.addScaledVector(s.velocity, dt);
        s.mesh.scale.setScalar(s.size + s.grow * s.age);
        s.mesh.material.opacity = s.alpha * (1 - (s.age / s.life) ** 2);
      }
    }
    function render(yaw, pitch, now) {
      step(now);
      camera.rotation.set(pitch * RAD, -yaw * RAD, 0, 'YXZ');
      renderer.render(scene, camera);
    }
    /* Menu background: the room with a few targets, the camera moving slowly. */
    function menu(now) {
      const list = lobby ??= [[-3, 9, 5], [6, 3, 3.4], [1.5, -4, 2.4], [12, 11, 2.4], [9, -6, 4.2]].map(([yaw, pitch, size], i) => ({ id: 'menu' + i, yaw, pitch, size }));
      setTargets(list);
      list.forEach((t, i) => move(t.id, t.yaw, t.pitch + Math.sin(clock * 0.7 + i * 1.9) * 0.6));
      camera.aspect = innerWidth / innerHeight;
      camera.fov = 58;
      camera.updateProjectionMatrix();
      render(3 + Math.sin(clock * 0.13) * 2, 1.5, now);
    }
    /* Draw everything once, so nothing is compiled or uploaded during a shot. */
    function warm() {
      const now = performance.now();
      setTargets([0, 1, 2, 3, 4].map(i => ({ id: -10 - i, yaw: i * 5 - 10, pitch: 0, size: 2 })));
      render(0, 0, now);
      for (let i = 0; i < 4; i++) { shot(-10); shot(null); }
      render(0, 0, now + 20);
      setTargets([]);
      for (let i = 1; i < 20; i++) step(now + 20 + i * 100);
      last = null;
    }
    resize(innerWidth / innerHeight);
    return { ready: Promise.all([...loadRoom, loadReflections]).then(warm), resize, setTargets, move, shot, render, menu, warm, setTracking(on) { tracking = !!on; }, scene, renderer };
  }

  window.SensArena = { create };
})(window);
