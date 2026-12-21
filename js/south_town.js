// ============================================================
// south_town.js — Town Pass 2: Cohesive, lived-in river town
// populating all 13 SOUTH_RIVER_TOWN_PARCELS (RF-01..04,
// TM-01..06, CF-01..03) with varied architecture, weathered
// 512px procedural materials, material-bucketed geometry for
// high FPS, Cannon.js colliders, parent-anchored street life,
// and nestled woodland pocket foliage.
// ============================================================

(function (global) {
  'use strict';

  // ---- Pad top elevations matching tight aprons in _buildTownParcels (south_river.js) ----
  function _padTopY(surface) {
    if (surface === 'industrial_concrete') return 0.040;
    if (surface === 'industrial_gravel')   return 0.024;
    if (surface === 'yard_gravel')         return 0.016;
    if (surface === 'yard_turf')           return 0.016;
    return 0.032; // commercial concrete
  }

  // ---- Material-bucketed static geometry merger (keeps draw calls low) ----
  function _createBucketMerger(matDict) {
    const buckets = new Map();
    const _v = new THREE.Vector3();
    const _n = new THREE.Vector3();
    const _nMat = new THREE.Matrix3();

    function _getBucket(key) {
      let b = buckets.get(key);
      if (!b) {
        b = { pos: [], norm: [], uv: [], idx: [], vCount: 0 };
        buckets.set(key, b);
      }
      return b;
    }

    function pushGeo(matKey, geo, worldMat) {
      const b = _getBucket(matKey);
      const posAttr = geo.attributes.position;
      if (!posAttr) { geo.dispose(); return; }
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const normAttr = geo.attributes.normal;
      const uvAttr = geo.attributes.uv;
      const base = b.vCount;
      _nMat.getNormalMatrix(worldMat);

      for (let i = 0; i < posAttr.count; i++) {
        _v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
        b.pos.push(_v.x, _v.y, _v.z);
        _n.fromBufferAttribute(normAttr, i).applyMatrix3(_nMat).normalize();
        b.norm.push(_n.x, _n.y, _n.z);
        if (uvAttr) b.uv.push(uvAttr.getX(i), uvAttr.getY(i));
        else b.uv.push(0, 0);
      }

      if (geo.index) {
        const arr = geo.index.array;
        for (let i = 0; i < arr.length; i++) b.idx.push(base + arr[i]);
      } else {
        for (let i = 0; i < posAttr.count; i++) b.idx.push(base + i);
      }
      b.vCount += posAttr.count;
      geo.dispose();
    }

    const _mLocal = new THREE.Matrix4();
    const _mWorld = new THREE.Matrix4();
    const _q = new THREE.Quaternion();
    const _e = new THREE.Euler();
    const _p = new THREE.Vector3();
    const _s = new THREE.Vector3(1, 1, 1);

    function addBox(matKey, parentMat, cx, cy, cz, w, h, d, rx, ry, rz) {
      const g = new THREE.BoxGeometry(w, h, d);
      // Scale UVs proportionally to world meters (~3m per repeat) so textures never stretch
      const uv = g.attributes.uv;
      const norm = g.attributes.normal;
      const pos = g.attributes.position;
      const uvScale = 0.28;
      for (let i = 0; i < uv.count; i++) {
        const nx = Math.abs(norm.getX(i));
        const ny = Math.abs(norm.getY(i));
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        if (ny > 0.5) uv.setXY(i, (px + w * 0.5) * uvScale, (pz + d * 0.5) * uvScale);
        else if (nx > 0.5) uv.setXY(i, (pz + d * 0.5) * uvScale, (py + h * 0.5) * uvScale);
        else uv.setXY(i, (px + w * 0.5) * uvScale, (py + h * 0.5) * uvScale);
      }
      _p.set(cx, cy, cz);
      if (rx || ry || rz) {
        _e.set(rx || 0, ry || 0, rz || 0);
        _q.setFromEuler(_e);
      } else {
        _q.set(0, 0, 0, 1);
      }
      _mLocal.compose(_p, _q, _s);
      _mWorld.multiplyMatrices(parentMat, _mLocal);
      pushGeo(matKey, g, _mWorld);
    }

    function addCyl(matKey, parentMat, cx, cy, cz, rTop, rBot, h, segs, rx, ry, rz) {
      const g = new THREE.CylinderGeometry(rTop, rBot, h, segs || 8);
      _p.set(cx, cy, cz);
      if (rx || ry || rz) {
        _e.set(rx || 0, ry || 0, rz || 0);
        _q.setFromEuler(_e);
      } else {
        _q.set(0, 0, 0, 1);
      }
      _mLocal.compose(_p, _q, _s);
      _mWorld.multiplyMatrices(parentMat, _mLocal);
      pushGeo(matKey, g, _mWorld);
    }

    // Gable triangular prism roof (ridge running along X by default, or along Z if ridgeAlongZ=true)
    function addGableRoof(roofKey, gableKey, parentMat, cx, baseY, cz, w, d, rise, overhang, ridgeAlongZ) {
      const ov = overhang || 0.42;
      const rw = w + ov * 2;
      const rd = d + ov * 2;
      const span = ridgeAlongZ ? rw : rd;
      const length = ridgeAlongZ ? rd : rw;
      const halfSpan = span * 0.5;
      const slopeLen = Math.hypot(halfSpan, rise);
      const slopeAng = Math.atan2(rise, halfSpan);
      const roofThick = 0.14;

      // Two sloped roof slabs meeting cleanly at ridge
      const rotY = ridgeAlongZ ? Math.PI * 0.5 : 0;
      const roofBase = new THREE.Matrix4().makeTranslation(cx, baseY, cz)
        .multiply(new THREE.Matrix4().makeRotationY(rotY));
      const worldRoof = new THREE.Matrix4().multiplyMatrices(parentMat, roofBase);

      for (const sgn of [-1, 1]) {
        addBox(
          roofKey, worldRoof,
          0, rise * 0.5 + 0.04, sgn * halfSpan * 0.5,
          length, roofThick, slopeLen + 0.12,
          sgn * slopeAng, 0, 0
        );
      }
      // Ridge cap beam
      addBox('trimDark', worldRoof, 0, rise + 0.08, 0, length + 0.06, 0.14, 0.22);

      // Triangular gable wall infill at both ends
      const gShape = new THREE.Shape();
      const gwSpan = (ridgeAlongZ ? w : d) * 0.5;
      gShape.moveTo(-gwSpan, 0);
      gShape.lineTo(gwSpan, 0);
      gShape.lineTo(0, rise);
      gShape.closePath();
      const gLen = (ridgeAlongZ ? d : w);
      const gGeo = new THREE.ExtrudeGeometry(gShape, { depth: gLen, bevelEnabled: false });
      gGeo.translate(0, 0, -gLen * 0.5);
      // Rotate so extrusion runs along X (matching ridge along X in worldRoof)
      gGeo.rotateY(Math.PI * 0.5);
      gGeo.computeVertexNormals();
      // World-scale UVs on gable ends
      const uv = gGeo.attributes.uv;
      const pos = gGeo.attributes.position;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, pos.getZ(i) * 0.28, pos.getY(i) * 0.28);
      }
      pushGeo(gableKey, gGeo, worldRoof);
    }

    // Sloped shed roof (high on back -Z, sloping down toward front +Z or vice versa)
    function addShedRoof(roofKey, parentMat, cx, baseY, cz, w, d, rise, highOnFront) {
      const ov = 0.36;
      const rw = w + ov * 2, rd = d + ov * 2;
      const slopeLen = Math.hypot(rd, rise);
      const ang = Math.atan2(rise, rd) * (highOnFront ? -1 : 1);
      addBox(roofKey, parentMat, cx, baseY + rise * 0.5 + 0.06, cz, rw, 0.14, slopeLen, ang, 0, 0);
    }

    function finalize(group, namePrefix) {
      let meshCount = 0;
      buckets.forEach((b, key) => {
        if (!b.vCount) return;
        const mat = matDict[key];
        if (!mat) return;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
        g.setIndex(b.idx);
        const m = new THREE.Mesh(g, mat);
        m.name = (namePrefix || 'SOUTH_TOWN_BATCH_') + key;
        const isGlass = key === 'glassWarm' || key === 'glassCool' || key === 'chainLink';
        m.castShadow = !isGlass;
        m.receiveShadow = true;
        group.add(m);
        meshCount++;
      });
      return meshCount;
    }

    return { pushGeo, addBox, addCyl, addGableRoof, addShedRoof, finalize };
  }

  // ---- Weathered 512px Procedural Town Materials ----
  function _buildTownMaterials(sharedMats, ctx) {
    const makeTex = ctx.makeCanvasTex;
    const grit = ctx.applyGrit;
    const hash = ctx.hash;
    const track = m => { ctx.materials.push(m); return m; };

    function _makeSidingMat(baseHex, lineHex, seed, tintHex) {
      const map = makeTex(512, (c, s) => {
        c.fillStyle = baseHex;
        c.fillRect(0, 0, s, s);
        const plankH = 32;
        for (let y = 0; y < s; y += plankH) {
          const v = (hash(y, seed) - 0.5) * 14;
          c.fillStyle = v > 0 ? `rgba(255,252,244,${v / 255})` : `rgba(22,26,30,${-v / 255})`;
          c.fillRect(0, y, s, plankH);
          // Lap shadow along bottom edge of each clapboard
          const grad = c.createLinearGradient(0, y + plankH - 8, 0, y + plankH);
          grad.addColorStop(0, 'rgba(0,0,0,0)');
          grad.addColorStop(1, lineHex);
          c.fillStyle = grad;
          c.fillRect(0, y + plankH - 8, s, 8);
          // Subtle vertical butt-joint seam
          const jx = Math.floor(hash(y * 3, seed + 11) * s);
          c.fillStyle = 'rgba(20,22,24,0.28)';
          c.fillRect(jx, y, 2, plankH);
        }
        // Mild weathering streaks
        for (let i = 0; i < 80; i++) {
          const wx = hash(i, seed + 31) * s;
          const wy = hash(i, seed + 47) * s;
          c.fillStyle = 'rgba(38,36,30,0.08)';
          c.fillRect(wx, wy, 3 + hash(i, seed + 53) * 8, 18 + hash(i, seed + 61) * 44);
        }
        grit(c, s, 18, seed);
      }, true, 1, 1);
      return track(new THREE.MeshStandardMaterial({
        map, bumpMap: map, bumpScale: 0.022,
        color: tintHex || 0xffffff, roughness: 0.90, metalness: 0.02,
      }));
    }

    function _makeBrickMat(baseRGB, mortarHex, seed) {
      const map = makeTex(512, (c, s) => {
        c.fillStyle = mortarHex;
        c.fillRect(0, 0, s, s);
        const rowH = 24, colW = 64, gap = 3;
        for (let r = 0; r < Math.ceil(s / rowH); r++) {
          const y = r * rowH;
          const off = (r % 2) * (colW * 0.5);
          for (let col = -1; col <= Math.ceil(s / colW); col++) {
            const x = col * colW + off;
            const h = hash(col + r * 17, seed);
            const dv = Math.floor((h - 0.5) * 32);
            const rr = Math.max(0, Math.min(255, baseRGB[0] + dv));
            const gg = Math.max(0, Math.min(255, baseRGB[1] + Math.floor(dv * 0.78)));
            const bb = Math.max(0, Math.min(255, baseRGB[2] + Math.floor(dv * 0.65)));
            c.fillStyle = `rgb(${rr},${gg},${bb})`;
            c.fillRect(x + gap * 0.5, y + gap * 0.5, colW - gap, rowH - gap);
          }
        }
        // Subtle rainwater stain patches
        for (let i = 0; i < 60; i++) {
          const wx = hash(i, seed + 13) * s;
          const wy = hash(i, seed + 29) * s;
          c.fillStyle = 'rgba(28,24,22,0.11)';
          c.fillRect(wx, wy, 10 + hash(i, seed + 41) * 28, 22 + hash(i, seed + 59) * 55);
        }
        grit(c, s, 22, seed + 7);
      }, true, 1, 1);
      return track(new THREE.MeshStandardMaterial({
        map, bumpMap: map, bumpScale: 0.028,
        color: 0xffffff, roughness: 0.93, metalness: 0.02,
      }));
    }

    function _makeStuccoMat(baseHex, seed) {
      const map = makeTex(512, (c, s) => {
        c.fillStyle = baseHex;
        c.fillRect(0, 0, s, s);
        for (let i = 0; i < 240; i++) {
          const sx = hash(i, seed + 3) * s;
          const sy = hash(i, seed + 17) * s;
          const sr = 8 + hash(i, seed + 31) * 28;
          c.fillStyle = hash(i, seed + 43) > 0.5 ? 'rgba(255,250,240,0.05)' : 'rgba(54,48,40,0.07)';
          c.beginPath(); c.arc(sx, sy, sr, 0, Math.PI * 2); c.fill();
        }
        // Subtle hairline cracks & drip weathering
        c.strokeStyle = 'rgba(42,38,34,0.18)';
        c.lineWidth = 1.5;
        for (let i = 0; i < 8; i++) {
          const x0 = hash(i, seed + 71) * s, y0 = hash(i, seed + 83) * s;
          c.beginPath(); c.moveTo(x0, y0);
          c.lineTo(x0 + (hash(i, seed + 89) - 0.5) * 40, y0 + 25 + hash(i, seed + 97) * 50);
          c.stroke();
        }
        grit(c, s, 24, seed);
      }, true, 1, 1);
      return track(new THREE.MeshStandardMaterial({
        map, bumpMap: map, bumpScale: 0.018,
        color: 0xffffff, roughness: 0.94, metalness: 0.0,
      }));
    }

    function _makeAwningMat(colA, colB, seed) {
      const map = makeTex(256, (c, s) => {
        const stripe = 32;
        for (let x = 0; x < s; x += stripe) {
          c.fillStyle = ((x / stripe) % 2 === 0) ? colA : colB;
          c.fillRect(x, 0, stripe, s);
        }
        // Slight sun-fade & dust on upper slope
        const g = c.createLinearGradient(0, 0, 0, s);
        g.addColorStop(0, 'rgba(32,30,28,0.18)');
        g.addColorStop(0.7, 'rgba(255,255,255,0.06)');
        g.addColorStop(1, 'rgba(24,22,20,0.22)');
        c.fillStyle = g;
        c.fillRect(0, 0, s, s);
        grit(c, s, 14, seed);
      }, true, 1, 1);
      return track(new THREE.MeshStandardMaterial({
        map, color: 0xffffff, roughness: 0.92, metalness: 0.02,
      }));
    }

    // Corrugated ribbed warehouse/roof steel
    const corrMap = makeTex(512, (c, s) => {
      c.fillStyle = '#6c7378';
      c.fillRect(0, 0, s, s);
      for (let x = 0; x < s; x += 16) {
        const g = c.createLinearGradient(x, 0, x + 16, 0);
        g.addColorStop(0.0, '#4d5459');
        g.addColorStop(0.42, '#848c92');
        g.addColorStop(0.58, '#8a9298');
        g.addColorStop(1.0, '#495055');
        c.fillStyle = g;
        c.fillRect(x, 0, 16, s);
      }
      // Subtle rust drips at panel seams
      for (let y = 0; y < s; y += 256) {
        c.fillStyle = 'rgba(30,33,36,0.45)';
        c.fillRect(0, y, s, 3);
        for (let i = 0; i < 18; i++) {
          const rx = hash(i + y, 811) * s;
          c.fillStyle = 'rgba(108,68,42,0.20)';
          c.fillRect(rx, y + 3, 5 + hash(i, 823) * 10, 14 + hash(i, 829) * 34);
        }
      }
      grit(c, s, 16, 839);
    }, true, 1, 1);

    // Precast industrial concrete panels (visual bridge to brutalist city at z = 210)
    const precastMap = makeTex(512, (c, s) => {
      c.fillStyle = '#7e8284';
      c.fillRect(0, 0, s, s);
      for (let x = 0; x < s; x += 128) {
        const shade = (hash(x, 907) - 0.5) * 14;
        c.fillStyle = shade > 0 ? `rgba(255,255,255,${shade / 255})` : `rgba(0,0,0,${-shade / 255})`;
        c.fillRect(x, 0, 128, s);
        c.fillStyle = 'rgba(34,37,40,0.52)';
        c.fillRect(x, 0, 3, s);
      }
      for (let y = 0; y < s; y += 256) {
        c.fillStyle = 'rgba(34,37,40,0.44)';
        c.fillRect(0, y, s, 3);
      }
      // Subtle soot brow streak at top
      const sg = c.createLinearGradient(0, 0, 0, 96);
      sg.addColorStop(0, 'rgba(32,34,36,0.22)');
      sg.addColorStop(1, 'rgba(32,34,36,0)');
      c.fillStyle = sg;
      c.fillRect(0, 0, s, 96);
      grit(c, s, 24, 919);
    }, true, 1, 1);

    // Weathered dark shingle / standing-seam roof
    const roofMap = makeTex(512, (c, s) => {
      c.fillStyle = '#3a3f44';
      c.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 32) {
        const dv = Math.floor((hash(y, 941) - 0.5) * 14);
        c.fillStyle = `rgb(${58 + dv},${62 + dv},${66 + dv})`;
        c.fillRect(0, y, s, 30);
        c.fillStyle = 'rgba(18,20,22,0.55)';
        c.fillRect(0, y + 30, s, 2);
        for (let x = (y % 64 === 0 ? 0 : 24); x < s; x += 48) {
          c.fillStyle = 'rgba(20,22,25,0.42)';
          c.fillRect(x, y, 2, 32);
        }
      }
      grit(c, s, 16, 953);
    }, true, 1, 1);

    // Procedural chain-link fence alpha mesh
    const chainTex = makeTex(128, (c, s) => {
      c.clearRect(0, 0, s, s);
      c.strokeStyle = 'rgba(176,184,188,0.88)';
      c.lineWidth = 3.2;
      const step = 16;
      for (let i = -s; i <= s * 2; i += step) {
        c.beginPath(); c.moveTo(i, 0); c.lineTo(i + s, s); c.stroke();
        c.beginPath(); c.moveTo(i, s); c.lineTo(i + s, 0); c.stroke();
      }
    }, true, 1, 1);

    return {
      clapboardCream: _makeSidingMat('#c8c1b0', 'rgba(34,32,28,0.34)', 101),
      clapboardSlate: _makeSidingMat('#8a98a0', 'rgba(24,30,36,0.36)', 131),
      clapboardCedar: _makeSidingMat('#8f755a', 'rgba(32,22,14,0.38)', 157),
      clapboardOlive: _makeSidingMat('#7b8270', 'rgba(26,30,22,0.36)', 179),
      brickRed:       _makeBrickMat([140, 82, 66], '#8f8b82', 211),
      brickBuff:      _makeBrickMat([164, 148, 122], '#9b968c', 239),
      stuccoWarm:     _makeStuccoMat('#c4b79e', 269),
      stuccoSage:     _makeStuccoMat('#8c9888', 293),
      stuccoOchre:    _makeStuccoMat('#bfa984', 317),
      concretePrecast: track(new THREE.MeshStandardMaterial({
        map: precastMap, bumpMap: precastMap, bumpScale: 0.022,
        color: 0xd0d4d6, roughness: 0.94, metalness: 0.02,
      })),
      corrugatedMetal: track(new THREE.MeshStandardMaterial({
        map: corrMap, bumpMap: corrMap, bumpScale: 0.024,
        color: 0xbac2c6, roughness: 0.66, metalness: 0.54,
      })),
      corrugatedDoor: track(new THREE.MeshStandardMaterial({
        map: corrMap, bumpMap: corrMap, bumpScale: 0.020,
        color: 0x7b8388, roughness: 0.62, metalness: 0.48,
      })),
      roofShingle: track(new THREE.MeshStandardMaterial({
        map: roofMap, bumpMap: roofMap, bumpScale: 0.024,
        color: 0xd0d4d8, roughness: 0.92, metalness: 0.04,
      })),
      roofFlat: track(new THREE.MeshStandardMaterial({
        color: 0x484d50, roughness: 0.95, metalness: 0.03,
      })),
      plinthConc: sharedMats.concreteMat,
      timber:     sharedMats.timberMat,
      steel:      sharedMats.steelMat,
      trimWood: track(new THREE.MeshStandardMaterial({
        color: 0xb8b2a4, roughness: 0.86, metalness: 0.02,
      })),
      trimDark: track(new THREE.MeshStandardMaterial({
        color: 0x2e3439, roughness: 0.68, metalness: 0.44,
      })),
      doorWood: track(new THREE.MeshStandardMaterial({
        color: 0x5c4332, roughness: 0.82, metalness: 0.05,
      })),
      dinerTeal: track(new THREE.MeshStandardMaterial({
        color: 0x4a7578, roughness: 0.62, metalness: 0.24,
      })),
      glassWarm: track(new THREE.MeshStandardMaterial({
        color: 0xd8a866, emissive: 0x6e461d, emissiveIntensity: 0.72,
        roughness: 0.18, metalness: 0.16,
      })),
      glassCool: track(new THREE.MeshStandardMaterial({
        color: 0x556873, emissive: 0x1e2c35, emissiveIntensity: 0.34,
        roughness: 0.16, metalness: 0.30,
      })),
      awningRust:     _makeAwningMat('#8c4538', '#c6beb0', 401),
      awningSage:     _makeAwningMat('#496352', '#c0bcb0', 419),
      awningBlue:     _makeAwningMat('#425b70', '#c4c2ba', 433),
      awningBurgundy: _makeAwningMat('#6e363c', '#beb6aa', 449),
      chainLink: track(new THREE.MeshStandardMaterial({
        map: chainTex, color: 0xb8c0c4, roughness: 0.56, metalness: 0.64,
        transparent: true, alphaTest: 0.36, side: THREE.DoubleSide,
      })),
      postBlue: track(new THREE.MeshStandardMaterial({
        color: 0x2d4e72, roughness: 0.58, metalness: 0.35,
      })),
      lampGlow: track(new THREE.MeshStandardMaterial({
        color: 0xffdf9e, emissive: 0xffbf66, emissiveIntensity: 1.65,
        roughness: 0.24, metalness: 0.05,
      })),
      soilMulch: track(new THREE.MeshStandardMaterial({
        color: 0x3b352a, roughness: 0.98, metalness: 0.0,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      })),
    };
  }

  // ---- Crisp Painted Storefront Fascia Sign (muted weathered local typography) ----
  function _makeSignMesh(text, subText, bgHex, borderHex, fgHex, w, h, ctx) {
    const tex = ctx.makeCanvasTex(512, (c, s) => {
      const H = 128;
      c.canvas.width = s;
      c.canvas.height = H;
      c.fillStyle = bgHex;
      c.fillRect(0, 0, s, H);
      // Subtle weathered mottling
      for (let i = 0; i < 180; i++) {
        const px = ctx.hash(i, text.length * 13 + 7) * s;
        const py = ctx.hash(i, text.length * 29 + 11) * H;
        c.fillStyle = ctx.hash(i, 43) > 0.5 ? 'rgba(255,250,240,0.06)' : 'rgba(24,22,20,0.10)';
        c.fillRect(px, py, 4 + ctx.hash(i, 59) * 16, 2 + ctx.hash(i, 71) * 8);
      }
      c.strokeStyle = borderHex;
      c.lineWidth = 7;
      c.strokeRect(8, 8, s - 16, H - 16);
      c.fillStyle = fgHex;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = subText ? 'bold 42px sans-serif' : 'bold 46px sans-serif';
      c.fillText(text, s * 0.5, subText ? H * 0.40 : H * 0.52);
      if (subText) {
        c.font = 'bold 20px sans-serif';
        c.fillStyle = borderHex;
        c.fillText(subText, s * 0.5, H * 0.74);
      }
    }, true, 1, 1);
    if (tex) tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    const mat = new THREE.MeshStandardMaterial({
      map: tex, color: 0xffffff, roughness: 0.78, metalness: 0.08,
    });
    ctx.materials.push(mat);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.name = 'TOWN_SIGN_' + text.replace(/[^A-Z0-9]+/gi, '_');
    m.receiveShadow = true;
    return m;
  }

  // ---- Reusable Architectural Detail Helpers (building-local: +Z is ALWAYS front) ----
  function _addRecessedWindow(B, pMat, x, y, zFace, w, h, frameKey, glassKey, sillKey, isBack) {
    const dir = isBack ? -1 : 1;
    // Recessed dark frame surround (4 perimeter bars projecting slightly)
    const t = 0.09, depth = 0.14;
    B.addBox(frameKey, pMat, x, y + h * 0.5 - t * 0.5, zFace + dir * 0.04, w, t, depth);
    B.addBox(frameKey, pMat, x, y - h * 0.5 + t * 0.5, zFace + dir * 0.04, w, t, depth);
    B.addBox(frameKey, pMat, x - w * 0.5 + t * 0.5, y, zFace + dir * 0.04, t, h, depth);
    B.addBox(frameKey, pMat, x + w * 0.5 - t * 0.5, y, zFace + dir * 0.04, t, h, depth);
    // Center mullion
    if (w >= 1.5) {
      B.addBox(frameKey, pMat, x, y, zFace + dir * 0.045, 0.06, h - t * 2, 0.08);
    }
    // Window sill projecting cleanly
    B.addBox(sillKey || 'trimWood', pMat, x, y - h * 0.5 - 0.04, zFace + dir * 0.09, w + 0.18, 0.09, 0.22);
    // Glass pane tucked behind outer frame edge
    B.addBox(glassKey, pMat, x, y, zFace + dir * 0.012, w - t * 1.8, h - t * 1.8, 0.03);
  }

  function _addSideWindow(B, pMat, xFace, y, z, w, h, frameKey, glassKey, isLeft) {
    const dir = isLeft ? -1 : 1;
    const t = 0.08, depth = 0.13;
    B.addBox(frameKey, pMat, xFace + dir * 0.04, y + h * 0.5 - t * 0.5, z, depth, t, w);
    B.addBox(frameKey, pMat, xFace + dir * 0.04, y - h * 0.5 + t * 0.5, z, depth, t, w);
    B.addBox(frameKey, pMat, xFace + dir * 0.04, y, z - w * 0.5 + t * 0.5, depth, h, t);
    B.addBox(frameKey, pMat, xFace + dir * 0.04, y, z + w * 0.5 - t * 0.5, depth, h, t);
    B.addBox('trimWood', pMat, xFace + dir * 0.08, y - h * 0.5 - 0.04, z, 0.20, 0.08, w + 0.16);
    B.addBox(glassKey, pMat, xFace + dir * 0.012, y, z, 0.03, h - t * 1.8, w - t * 1.8);
  }

  function _addEntryDoor(B, pMat, x, baseY, zFace, w, h, doorKey, hasTransom, isDouble) {
    const t = 0.10;
    // Frame surround
    B.addBox('trimDark', pMat, x, baseY + h + t * 0.5, zFace + 0.05, w + t * 2, t, 0.16);
    B.addBox('trimDark', pMat, x - w * 0.5 - t * 0.5, baseY + h * 0.5, zFace + 0.05, t, h, 0.16);
    B.addBox('trimDark', pMat, x + w * 0.5 + t * 0.5, baseY + h * 0.5, zFace + 0.05, t, h, 0.16);
    // Door leaf
    B.addBox(doorKey || 'doorWood', pMat, x, baseY + h * 0.5, zFace + 0.02, w, h, 0.06);
    if (isDouble) {
      B.addBox('trimDark', pMat, x, baseY + h * 0.5, zFace + 0.055, 0.06, h, 0.05);
      B.addBox('glassWarm', pMat, x - w * 0.25, baseY + h * 0.62, zFace + 0.055, w * 0.34, h * 0.48, 0.03);
      B.addBox('glassWarm', pMat, x + w * 0.25, baseY + h * 0.62, zFace + 0.055, w * 0.34, h * 0.48, 0.03);
    } else {
      B.addBox('glassWarm', pMat, x, baseY + h * 0.65, zFace + 0.055, w * 0.58, h * 0.40, 0.03);
    }
    if (hasTransom) {
      B.addBox('trimDark', pMat, x, baseY + h + 0.34, zFace + 0.05, w + t * 2, 0.08, 0.14);
      B.addBox('glassWarm', pMat, x, baseY + h + 0.21, zFace + 0.02, w, 0.24, 0.03);
    }
  }

  function _addSlopedAwning(B, pMat, x, y, zFace, w, proj, drop, awningKey) {
    const slopeLen = Math.hypot(proj, drop);
    const slopeAng = Math.atan2(drop, proj);
    // Sloped canvas roof
    B.addBox(awningKey, pMat, x, y - drop * 0.5, zFace + proj * 0.5, w, 0.07, slopeLen, slopeAng, 0, 0);
    // Front valance flap
    B.addBox(awningKey, pMat, x, y - drop - 0.13, zFace + proj, w, 0.26, 0.05);
    // Side support brackets
    for (const sx of [-1, 1]) {
      B.addBox('trimDark', pMat, x + sx * (w * 0.48), y - drop, zFace + proj * 0.5, 0.05, 0.05, proj);
    }
  }

  function _addRooftopHVAC(B, pMat, x, roofY, z, w, h, d) {
    B.addBox('corrugatedMetal', pMat, x, roofY + h * 0.5, z, w, h, d);
    B.addBox('trimDark', pMat, x, roofY + h + 0.05, z, w * 0.88, 0.10, d * 0.88);
    B.addCyl('steel', pMat, x + w * 0.25, roofY + h + 0.22, z, 0.22, 0.24, 0.34, 8);
  }

  function _addPorch(B, pMat, x, baseY, zFace, w, proj, deckH, roofH, roofKey) {
    // Timber deck & grounded footing skirt
    B.addBox('plinthConc', pMat, x, baseY + deckH * 0.5 - 0.12, zFace + proj * 0.5, w + 0.06, deckH + 0.24, proj + 0.06);
    B.addBox('timber', pMat, x, baseY + deckH + 0.04, zFace + proj * 0.5, w + 0.12, 0.08, proj + 0.12);
    // Front wooden step
    B.addBox('timber', pMat, x, baseY + deckH * 0.45, zFace + proj + 0.24, Math.min(2.2, w * 0.55), 0.12, 0.42);
    // Posts & optional porch roof
    if (roofH > 0) {
      const nPosts = w > 5.0 ? 4 : 2;
      for (let i = 0; i < nPosts; i++) {
        const px = x - w * 0.46 + (w * 0.92) * (i / Math.max(1, nPosts - 1));
        B.addBox('trimWood', pMat, px, baseY + deckH + (roofH - deckH) * 0.5, zFace + proj - 0.14, 0.14, roofH - deckH, 0.14);
      }
      // Subtle porch balustrade (leaving center entry open)
      const gap = 0.95;
      if (w > 3.2) {
        const railW = (w * 0.5) - gap;
        if (railW > 0.45) {
          for (const sx of [-1, 1]) {
            const rx = x + sx * (gap + railW * 0.5);
            B.addBox('trimWood', pMat, rx, baseY + deckH + 0.78, zFace + proj - 0.14, railW, 0.08, 0.09);
            B.addBox('trimWood', pMat, rx, baseY + deckH + 0.22, zFace + proj - 0.14, railW, 0.07, 0.07);
          }
        }
      }
      // Sloped porch overhang
      const slopeLen = Math.hypot(proj + 0.25, 0.42);
      const slopeAng = Math.atan2(0.42, proj + 0.25);
      B.addBox(roofKey || 'roofShingle', pMat, x, baseY + roofH + 0.18, zFace + proj * 0.52, w + 0.36, 0.11, slopeLen, slopeAng, 0, 0);
      // Warm porch lantern
      B.addBox('lampGlow', pMat, x + 0.75, baseY + deckH + 2.05, zFace + 0.14, 0.18, 0.26, 0.18);
    }
  }

  function _addRollupBay(B, pMat, x, baseY, zFace, w, h) {
    B.addBox('trimDark', pMat, x, baseY + h + 0.10, zFace + 0.08, w + 0.28, 0.20, 0.22);
    B.addBox('trimDark', pMat, x - w * 0.5 - 0.10, baseY + h * 0.5, zFace + 0.08, 0.20, h, 0.22);
    B.addBox('trimDark', pMat, x + w * 0.5 + 0.10, baseY + h * 0.5, zFace + 0.08, 0.20, h, 0.22);
    B.addBox('corrugatedDoor', pMat, x, baseY + h * 0.5, zFace + 0.02, w, h, 0.08);
    // Yellow-steel safety dock bollards flanking bay
    for (const sx of [-1, 1]) {
      B.addCyl('steel', pMat, x + sx * (w * 0.5 + 0.26), baseY + 0.48, zFace + 0.44, 0.09, 0.09, 0.96, 8);
    }
  }

  function _addChainLinkFence(B, pMat, x0, z0, x1, z1, baseY, height, ctx, parcelWorldMat) {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return;
    const cx = (x0 + x1) * 0.5, cz = (z0 + z1) * 0.5;
    const ang = -Math.atan2(dz, dx);
    const nPosts = Math.max(2, Math.round(len / 2.8) + 1);
    for (let i = 0; i < nPosts; i++) {
      const t = i / (nPosts - 1);
      B.addCyl('steel', pMat, x0 + dx * t, baseY + height * 0.5 - 0.08, z0 + dz * t, 0.04, 0.045, height + 0.16, 6);
    }
    // Top rail & mesh panel
    B.addBox('steel', pMat, cx, baseY + height, cz, len, 0.055, 0.055, 0, ang, 0);
    B.addBox('chainLink', pMat, cx, baseY + height * 0.5, cz, len, height - 0.06, 0.03, 0, ang, 0);

    // Solid Cannon.js fence collider so player & props respect fenced yards
    const v = new THREE.Vector3(cx, baseY + height * 0.5, cz).applyMatrix4(parcelWorldMat);
    const eul = new THREE.Euler().setFromRotationMatrix(parcelWorldMat, 'YXZ');
    ctx.addYawColliderBox(v.x, v.y, v.z, len * 0.5, height * 0.5, 0.14, eul.y + ang);
  }

  function _addWoodFence(B, pMat, x0, z0, x1, z1, baseY, height, ctx, parcelWorldMat) {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return;
    const cx = (x0 + x1) * 0.5, cz = (z0 + z1) * 0.5;
    const ang = -Math.atan2(dz, dx);
    const nPosts = Math.max(2, Math.round(len / 2.4) + 1);
    for (let i = 0; i < nPosts; i++) {
      const t = i / (nPosts - 1);
      B.addBox('timber', pMat, x0 + dx * t, baseY + height * 0.5 - 0.08, z0 + dz * t, 0.12, height + 0.16, 0.12, 0, ang, 0);
    }
    // Two horizontal rails + weathered board span
    B.addBox('timber', pMat, cx, baseY + height * 0.82, cz, len, 0.11, 0.07, 0, ang, 0);
    B.addBox('timber', pMat, cx, baseY + height * 0.34, cz, len, 0.11, 0.07, 0, ang, 0);
    B.addBox('clapboardCedar', pMat, cx, baseY + height * 0.52, cz, len - 0.06, height * 0.86, 0.035, 0, ang, 0);

    const v = new THREE.Vector3(cx, baseY + height * 0.5, cz).applyMatrix4(parcelWorldMat);
    const eul = new THREE.Euler().setFromRotationMatrix(parcelWorldMat, 'YXZ');
    ctx.addYawColliderBox(v.x, v.y, v.z, len * 0.5, height * 0.5, 0.12, eul.y + ang);
  }

  // ---- Add building collider in parcel-local space ----
  function _addLocalCollider(parcelMat, yaw, cx, cy, cz, w, h, d, ctx) {
    const wp = new THREE.Vector3(cx, cy, cz).applyMatrix4(parcelMat);
    ctx.addYawColliderBox(wp.x, wp.y, wp.z, w * 0.5, h * 0.5, d * 0.5, yaw);
  }

  // =========================================================================
  // BESPOKE ARCHITECTURAL BUILDERS FOR ALL 13 PARCELS (ZERO CLONE BOXES)
  // =========================================================================
  function _populateParcels(townGroup, B, signGroup, ctx) {
    if (typeof SOUTH_RIVER_TOWN_PARCELS === 'undefined') return { summary: [], foundationShrubs: [] };
    const builtSummary = [];
    const foundationShrubs = [];

    function _addShrub(pMat, lx, lz, sc) {
      const v = new THREE.Vector3(lx, 0, lz).applyMatrix4(pMat);
      foundationShrubs.push({ x: v.x, z: v.z, sc: sc || 0.72 });
    }
    // Subtle dark earthy mulch/soil collar right against a building plinth so walls meet ground organically
    function _addFoundationSoil(pMat, cx, cz, w, d) {
      B.addBox('soilMulch', pMat, cx, 0.02, cz, w + 0.95, 0.05, d + 0.95);
    }

    function _placeSign(parcelMat, mesh, lx, ly, lz) {
      const m = new THREE.Matrix4().multiplyMatrices(parcelMat, new THREE.Matrix4().makeTranslation(lx, ly, lz));
      mesh.position.setFromMatrixPosition(m);
      mesh.quaternion.setFromRotationMatrix(m);
      signGroup.add(mesh);
    }

    for (let i = 0; i < SOUTH_RIVER_TOWN_PARCELS.length; i++) {
      const p = SOUTH_RIVER_TOWN_PARCELS[i];
      const padY = _padTopY(p.surface);
      // Local +Z ALWAYS faces the street (frontDir)
      const yaw = (p.rotY || 0) + (p.frontDir === 'north' ? Math.PI : 0);
      const pMat = new THREE.Matrix4()
        .makeTranslation(p.x, padY, p.z)
        .multiply(new THREE.Matrix4().makeRotationY(yaw));

      switch (p.id) {
        // ===================================================================
        // ZONE A: RIVERFRONT (RF-01..RF-04, south of Main Street)
        // ===================================================================
        case 'RF-01': {
          // Quiet neighborhood riverfront corner shop ("RIVERBEND PROVISIONS")
          // Set toward east-front of lot with wooden porch & fenced backyard
          const bx = -2.2, bz = 0.2, bw = 10.6, bd = 7.4, bh = 3.7;
          const plinth = 0.34;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.18, plinth + 0.28, bd + 0.18);
          B.addBox('clapboardCream', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          // Modest boomtown false-front wooden parapet + pitched tin roof behind it
          B.addBox('clapboardCream', pMat, bx, plinth + bh + 0.55, bz + bd * 0.5 - 0.18, bw + 0.12, 1.10, 0.36);
          B.addBox('trimWood', pMat, bx, plinth + bh + 1.14, bz + bd * 0.5 - 0.16, bw + 0.32, 0.14, 0.44);
          B.addShedRoof('corrugatedMetal', pMat, bx, plinth + bh - 0.05, bz - 0.18, bw, bd - 0.3, 0.75, true);
          // Front porch stoop + sage awning + shopfront glazing
          _addPorch(B, pMat, bx, 0, bz + bd * 0.5, 9.6, 1.85, plinth, 0);
          _addSlopedAwning(B, pMat, bx, plinth + 3.05, bz + bd * 0.5, 9.4, 1.95, 0.62, 'awningSage');
          _addEntryDoor(B, pMat, bx, plinth, bz + bd * 0.5, 1.35, 2.30, 'doorWood', true, false);
          _addRecessedWindow(B, pMat, bx - 3.1, plinth + 1.55, bz + bd * 0.5, 2.8, 1.85, 'trimDark', 'glassWarm', 'trimWood');
          _addRecessedWindow(B, pMat, bx + 3.1, plinth + 1.55, bz + bd * 0.5, 2.8, 1.85, 'trimDark', 'glassWarm', 'trimWood');
          _addSideWindow(B, pMat, bx - bw * 0.5, plinth + 1.75, bz + 0.4, 1.6, 1.35, 'trimWood', 'glassCool', true);
          _addSideWindow(B, pMat, bx + bw * 0.5, plinth + 1.75, bz - 0.6, 1.6, 1.35, 'trimWood', 'glassWarm', false);
          // Weathered fascia sign
          _placeSign(pMat, _makeSignMesh('RIVERBEND', 'PROVISIONS & SUNDRIES', '#34423a', '#b6b0a0', '#ddd8c8', 6.8, 1.02, ctx), bx, plinth + bh + 0.52, bz + bd * 0.5 + 0.04);
          // Small wooden backyard storage shed + low split-wood fence along east/back/west
          B.addBox('clapboardOlive', pMat, 6.8, 1.25, -2.0, 3.6, 2.5, 2.8);
          B.addShedRoof('roofShingle', pMat, 6.8, 2.46, -2.0, 3.6, 2.8, 0.45, false);
          _addWoodFence(B, pMat, -10.8, -6.2, 10.8, -6.2, 0, 1.15, ctx, pMat);
          _addWoodFence(B, pMat, -10.8, -6.2, -10.8, 3.4, 0, 1.15, ctx, pMat);
          _addWoodFence(B, pMat, 10.8, -6.2, 10.8, 2.6, 0, 1.15, ctx, pMat);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 1.1, bd, ctx);
          _addLocalCollider(pMat, yaw, 6.8, 1.3, -2.0, 3.6, 2.6, 2.8, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          _addFoundationSoil(pMat, 6.8, -2.0, 3.6, 2.8);
          for (const [sx, sz, sc] of [[-7.9, 1.8, 0.72], [-7.9, -1.6, 0.65], [-5.2, -4.0, 0.78], [2.4, -4.0, 0.68], [9.2, -3.2, 0.75], [9.6, -5.2, 0.85], [-9.4, -5.2, 0.80]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('RF-01: Riverbend Provisions (1-story clapboard neighborhood shop + porch, yard shed, wood fence)');
          break;
        }

        case 'RF-02': {
          // Modest pale-slate gabled cottage + brick chimney + wooden porch + backyard shed
          const bx = -2.4, bz = 0.0, bw = 9.6, bd = 7.0, bh = 3.25;
          const plinth = 0.36;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.16, plinth + 0.28, bd + 0.16);
          B.addBox('clapboardSlate', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          B.addGableRoof('roofShingle', 'clapboardSlate', pMat, bx, plinth + bh, bz, bw, bd, 2.05, 0.48, false);
          // Brick chimney rising cleanly on west gable
          B.addBox('brickRed', pMat, bx - bw * 0.5 + 0.35, plinth + bh * 0.5 + 1.25, bz - 0.8, 0.82, bh + 2.65, 0.82);
          B.addBox('plinthConc', pMat, bx - bw * 0.5 + 0.35, plinth + bh + 2.62, bz - 0.8, 0.94, 0.14, 0.94);
          // Covered front porch
          _addPorch(B, pMat, bx + 0.4, 0, bz + bd * 0.5, 6.8, 2.0, plinth, 2.75, 'roofShingle');
          _addEntryDoor(B, pMat, bx + 0.4, plinth, bz + bd * 0.5, 1.12, 2.15, 'doorWood', false, false);
          _addRecessedWindow(B, pMat, bx - 2.6, plinth + 1.60, bz + bd * 0.5, 1.55, 1.35, 'trimWood', 'glassWarm', 'trimWood');
          _addRecessedWindow(B, pMat, bx + 2.8, plinth + 1.60, bz + bd * 0.5, 1.55, 1.35, 'trimWood', 'glassWarm', 'trimWood');
          _addRecessedWindow(B, pMat, bx - 2.0, plinth + 1.60, bz - bd * 0.5, 1.55, 1.30, 'trimWood', 'glassCool', 'trimWood', true);
          _addRecessedWindow(B, pMat, bx + 2.2, plinth + 1.60, bz - bd * 0.5, 1.55, 1.30, 'trimWood', 'glassWarm', 'trimWood', true);
          _addSideWindow(B, pMat, bx + bw * 0.5, plinth + 1.60, bz, 1.50, 1.30, 'trimWood', 'glassCool', false);
          // Detached garden shed on east side + low perimeter wood fence
          B.addBox('clapboardCedar', pMat, 6.4, 1.20, -1.8, 3.6, 2.4, 2.8);
          B.addGableRoof('roofShingle', 'clapboardCedar', pMat, 6.4, 2.40, -1.8, 3.6, 2.8, 0.85, 0.25, true);
          _addWoodFence(B, pMat, -11.0, -6.6, 11.0, -6.6, 0, 1.10, ctx, pMat);
          _addWoodFence(B, pMat, -11.0, -6.6, -11.0, 4.2, 0, 1.10, ctx, pMat);
          _addWoodFence(B, pMat, 11.0, -6.6, 11.0, 3.8, 0, 1.10, ctx, pMat);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5 + 0.4, bz, bw, bh + plinth + 1.4, bd, ctx);
          _addLocalCollider(pMat, yaw, 6.4, 1.4, -1.8, 3.6, 2.8, 2.8, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          _addFoundationSoil(pMat, 6.4, -1.8, 3.6, 2.8);
          for (const [sx, sz, sc] of [[-7.6, 1.5, 0.74], [-7.8, -1.9, 0.80], [-4.8, -4.1, 0.72], [1.4, -4.1, 0.66], [3.0, 1.4, 0.60], [8.8, -2.8, 0.78], [-9.8, -5.6, 0.88], [9.8, -5.4, 0.82]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('RF-02: West Creek Cottage (1-story slate clapboard gable home, brick chimney, porch, garden shed, wood fence)');
          break;
        }

        case 'RF-03': {
          // Quiet weathered cedar riverfront cottage on 22x10m overlook lot (no fishing clutter)
          const bx = -1.6, bz = -0.3, bw = 9.4, bd = 5.8, bh = 3.15;
          const plinth = 0.34;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.16, plinth + 0.28, bd + 0.16);
          B.addBox('clapboardCedar', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          B.addGableRoof('roofShingle', 'clapboardCedar', pMat, bx, plinth + bh, bz, bw, bd, 1.85, 0.42, false);
          // Front modest timber porch facing Main Street + rear wooden river-overlook deck
          _addPorch(B, pMat, bx - 0.8, 0, bz + bd * 0.5, 4.4, 1.45, plinth, 2.65, 'roofShingle');
          _addEntryDoor(B, pMat, bx - 0.8, plinth, bz + bd * 0.5, 1.08, 2.10, 'doorWood', false, false);
          _addRecessedWindow(B, pMat, bx + 2.3, plinth + 1.55, bz + bd * 0.5, 1.85, 1.35, 'trimWood', 'glassWarm', 'trimWood');
          _addRecessedWindow(B, pMat, bx - 2.6, plinth + 1.55, bz - bd * 0.5, 1.85, 1.35, 'trimWood', 'glassWarm', 'trimWood', true);
          _addRecessedWindow(B, pMat, bx + 2.2, plinth + 1.55, bz - bd * 0.5, 1.85, 1.35, 'trimWood', 'glassCool', 'trimWood', true);
          // Low rear deck overlooking the river (no fishing rods/signage)
          B.addBox('timber', pMat, bx + 1.2, plinth + 0.04, bz - bd * 0.5 - 0.85, 5.4, 0.10, 1.7);
          B.addBox('plinthConc', pMat, bx + 1.2, plinth * 0.5 - 0.10, bz - bd * 0.5 - 0.85, 5.2, plinth + 0.20, 1.55);
          // Low chain-link side yard fence framing east garden pocket
          _addChainLinkFence(B, pMat, 3.6, -4.4, 9.8, -4.4, 0, 1.25, ctx, pMat);
          _addChainLinkFence(B, pMat, 9.8, -4.4, 9.8, 3.6, 0, 1.25, ctx, pMat);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5 + 0.4, bz, bw, bh + plinth + 1.3, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-6.8, 1.2, 0.70], [-6.8, -1.8, 0.78], [3.6, 1.6, 0.65], [8.8, -3.4, 0.74], [8.8, 2.2, 0.68]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('RF-03: Bridgehead Cedar Cottage (1-story cedar gable cottage, front porch, rear river deck, low side fence)');
          break;
        }

        case 'RF-04': {
          // East Lakefront Timber Caretaker Cabin & Attached Barn-Door Storage Bay
          const bx = -2.4, bz = -0.2, bw = 8.4, bd = 5.6, bh = 3.2;
          const wx = 4.6, wz = -0.3, ww = 5.6, wd = 5.2, wh = 3.6;
          const plinth = 0.30;
          // Cabin volume
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.16, plinth + 0.28, bd + 0.16);
          B.addBox('clapboardOlive', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          B.addGableRoof('corrugatedMetal', 'clapboardOlive', pMat, bx, plinth + bh, bz, bw, bd, 1.65, 0.40, false);
          _addPorch(B, pMat, bx - 0.6, 0, bz + bd * 0.5, 4.2, 1.35, plinth, 2.55, 'corrugatedMetal');
          _addEntryDoor(B, pMat, bx - 0.6, plinth, bz + bd * 0.5, 1.05, 2.10, 'doorWood', false, false);
          _addRecessedWindow(B, pMat, bx + 2.2, plinth + 1.55, bz + bd * 0.5, 1.65, 1.30, 'trimWood', 'glassWarm', 'trimWood');
          _addRecessedWindow(B, pMat, bx, plinth + 1.55, bz - bd * 0.5, 2.20, 1.35, 'trimWood', 'glassWarm', 'trimWood', true);
          // Attached timber workshop / boat-storage bay (transverse gable)
          B.addBox('plinthConc', pMat, wx, plinth * 0.5 - 0.14, wz, ww + 0.14, plinth + 0.28, wd + 0.14);
          B.addBox('clapboardCedar', pMat, wx, plinth + wh * 0.5, wz, ww, wh, wd);
          B.addGableRoof('corrugatedMetal', 'clapboardCedar', pMat, wx, plinth + wh, wz, ww, wd, 1.45, 0.35, true);
          // Double timber barn doors facing Main Street
          B.addBox('trimDark', pMat, wx, plinth + 1.45, wz + wd * 0.5 + 0.04, 3.25, 2.75, 0.10);
          B.addBox('doorWood', pMat, wx - 0.78, plinth + 1.40, wz + wd * 0.5 + 0.06, 1.48, 2.62, 0.08);
          B.addBox('doorWood', pMat, wx + 0.78, plinth + 1.40, wz + wd * 0.5 + 0.06, 1.48, 2.62, 0.08);
          // Low wooden fence framing west yard edge
          _addWoodFence(B, pMat, -11.0, -4.2, -11.0, 3.6, 0, 1.10, ctx, pMat);
          _addWoodFence(B, pMat, -11.0, -4.2, -6.8, -4.2, 0, 1.10, ctx, pMat);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5 + 0.3, bz, bw, bh + plinth + 1.2, bd, ctx);
          _addLocalCollider(pMat, yaw, wx, plinth + wh * 0.5 + 0.3, wz, ww, wh + plinth + 1.1, wd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          _addFoundationSoil(pMat, wx, wz, ww, wd);
          for (const [sx, sz, sc] of [[-7.2, 1.4, 0.72], [-7.4, -2.0, 0.76], [-9.8, -3.4, 0.80], [8.0, -1.8, 0.70], [8.0, 1.8, 0.66]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('RF-04: East Lakefront Caretaker Cabin & Barn-Door Storage Bay (L-shaped timber cabin + metal-roof workshop)');
          break;
        }

        // ===================================================================
        // ZONE B: TOWN MIDDLE (TM-01..TM-06, along Main Street)
        // ===================================================================
        case 'TM-01': {
          // Anchor 1-Story "VALLEY DINER" terminating the north bridge sightline
          const bx = 0.0, bz = -1.8, bw = 13.4, bd = 9.4, bh = 4.15;
          const plinth = 0.24;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.20, plinth + 0.28, bd + 0.20);
          B.addBox('stuccoWarm', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          // Iconic teal enamel mid-band & cantilevered flat diner canopy overhang
          B.addBox('dinerTeal', pMat, bx, plinth + 3.28, bz, bw + 0.14, 0.52, bd + 0.14);
          B.addBox('roofFlat', pMat, bx, plinth + bh + 0.10, bz, bw + 0.16, 0.20, bd + 0.16);
          B.addBox('trimDark', pMat, bx, plinth + bh + 0.22, bz, bw + 0.30, 0.16, bd + 0.30);
          // Cantilevered front soffit overhang + warm strip glow
          B.addBox('trimWood', pMat, bx, plinth + 3.55, bz + bd * 0.5 + 0.95, bw + 0.50, 0.24, 1.95);
          B.addBox('dinerTeal', pMat, bx, plinth + 3.68, bz + bd * 0.5 + 1.88, bw + 0.56, 0.18, 0.12);
          B.addBox('lampGlow', pMat, bx, plinth + 3.41, bz + bd * 0.5 + 0.90, bw - 1.2, 0.06, 0.16);
          // Rust-striped weathered awning over front corner entry
          _addSlopedAwning(B, pMat, bx - 3.6, plinth + 3.15, bz + bd * 0.5, 4.4, 1.75, 0.52, 'awningRust');
          // Wide panoramic glowing booth windows + recessed double entry
          _addEntryDoor(B, pMat, bx - 3.6, plinth, bz + bd * 0.5, 1.75, 2.35, 'trimDark', true, true);
          _addRecessedWindow(B, pMat, bx + 0.6, plinth + 1.65, bz + bd * 0.5, 3.8, 1.85, 'trimDark', 'glassWarm', 'dinerTeal');
          _addRecessedWindow(B, pMat, bx + 4.5, plinth + 1.65, bz + bd * 0.5, 3.0, 1.85, 'trimDark', 'glassWarm', 'dinerTeal');
          _addSideWindow(B, pMat, bx + bw * 0.5, plinth + 1.65, bz + 1.4, 3.2, 1.70, 'trimDark', 'glassWarm', false);
          _addSideWindow(B, pMat, bx - bw * 0.5, plinth + 1.65, bz + 1.6, 2.6, 1.60, 'trimDark', 'glassWarm', true);
          // Rooftop exhaust hood, steel sign rack & painted VALLEY DINER sign
          _addRooftopHVAC(B, pMat, bx - 2.8, plinth + bh + 0.20, bz - 2.2, 2.2, 0.95, 1.8);
          B.addBox('steel', pMat, bx + 0.8, plinth + bh + 0.85, bz + bd * 0.5 - 0.35, 7.2, 1.32, 0.22);
          _placeSign(pMat, _makeSignMesh('VALLEY DINER', 'COFFEE · HOT PLATES · OPEN', '#2f4e52', '#c88c52', '#ece4d0', 7.0, 1.20, ctx), bx + 0.8, plinth + bh + 0.86, bz + bd * 0.5 - 0.22);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 0.3, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-7.3, -1.2, 0.62], [-7.2, -5.8, 0.68], [7.3, -5.8, 0.65], [7.3, -2.0, 0.60]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('TM-01: Valley Diner (1-story weathered stucco & teal-trim anchor diner, panoramic warm windows, rooftop sign)');
          break;
        }

        case 'TM-02': {
          // 2-Story Brick "PINE ST. MARKET" + Walk-Up Apartment
          const bx = 0.0, bz = -1.6, bw = 12.6, bd = 9.4, bh = 7.3;
          const plinth = 0.24;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.18, plinth + 0.28, bd + 0.18);
          B.addBox('brickRed', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          // Stepped brick parapet + precast concrete stone coping & mid-story belt course
          B.addBox('brickRed', pMat, bx, plinth + bh + 0.45, bz + bd * 0.5 - 0.22, bw, 0.90, 0.44);
          B.addBox('brickRed', pMat, bx, plinth + bh + 0.72, bz + bd * 0.5 - 0.22, 6.4, 0.52, 0.48);
          B.addBox('plinthConc', pMat, bx, plinth + bh + 0.95, bz + bd * 0.5 - 0.22, bw + 0.24, 0.14, 0.54);
          B.addBox('plinthConc', pMat, bx, plinth + 3.65, bz, bw + 0.22, 0.18, bd + 0.22);
          B.addBox('roofFlat', pMat, bx, plinth + bh + 0.08, bz, bw - 0.2, 0.16, bd - 0.2);
          // Ground floor storefront + burgundy striped awning
          _addSlopedAwning(B, pMat, bx, plinth + 3.18, bz + bd * 0.5, 11.4, 1.85, 0.62, 'awningBurgundy');
          _addEntryDoor(B, pMat, bx - 0.4, plinth, bz + bd * 0.5, 1.70, 2.35, 'doorWood', true, true);
          _addRecessedWindow(B, pMat, bx - 3.9, plinth + 1.55, bz + bd * 0.5, 3.3, 2.05, 'trimDark', 'glassWarm', 'plinthConc');
          _addRecessedWindow(B, pMat, bx + 3.7, plinth + 1.55, bz + bd * 0.5, 3.6, 2.05, 'trimDark', 'glassWarm', 'plinthConc');
          // 2nd floor walk-up apartment windows (4 tall recessed sash windows)
          for (const wx of [-4.2, -1.4, 1.4, 4.2]) {
            _addRecessedWindow(B, pMat, wx, plinth + 5.35, bz + bd * 0.5, 1.45, 1.75, 'trimWood', wx < 0 ? 'glassWarm' : 'glassCool', 'plinthConc');
          }
          // Side windows + rooftop AC unit
          _addSideWindow(B, pMat, bx - bw * 0.5, plinth + 5.35, bz + 1.2, 1.45, 1.65, 'trimWood', 'glassCool', true);
          _addSideWindow(B, pMat, bx + bw * 0.5, plinth + 5.35, bz - 1.0, 1.45, 1.65, 'trimWood', 'glassWarm', false);
          _addRooftopHVAC(B, pMat, bx + 2.4, plinth + bh + 0.15, bz - 2.0, 2.0, 0.90, 1.6);
          _placeSign(pMat, _makeSignMesh('PINE ST. MARKET', 'GROCERY · DRY GOODS', '#4c2b2c', '#c8b89c', '#ebe2d0', 7.4, 0.96, ctx), bx, plinth + 3.85, bz + bd * 0.5 + 0.14);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 0.8, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-6.9, -5.4, 0.68], [6.9, -5.2, 0.64], [-6.9, -1.6, 0.58]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('TM-02: Pine St. Market (2-story red-brick corner market + upper apartments, stepped parapet, burgundy awning)');
          break;
        }

        case 'TM-03': {
          // 1-Story Warm-Ochre Stucco "EAST MILL LAUNDRY" with stepped Art-Deco-lite parapet
          const bx = 0.0, bz = -1.7, bw = 14.2, bd = 9.4, bh = 4.35;
          const plinth = 0.24;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.18, plinth + 0.28, bd + 0.18);
          B.addBox('stuccoOchre', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          // Stepped parapet front & concrete cornice trim
          B.addBox('stuccoOchre', pMat, bx, plinth + bh + 0.40, bz + bd * 0.5 - 0.20, bw, 0.80, 0.40);
          B.addBox('stuccoOchre', pMat, bx, plinth + bh + 0.95, bz + bd * 0.5 - 0.20, 7.6, 0.55, 0.42);
          B.addBox('plinthConc', pMat, bx, plinth + bh + 0.84, bz + bd * 0.5 - 0.20, bw + 0.24, 0.12, 0.48);
          B.addBox('plinthConc', pMat, bx, plinth + bh + 1.25, bz + bd * 0.5 - 0.20, 7.8, 0.12, 0.48);
          B.addBox('roofFlat', pMat, bx, plinth + bh + 0.08, bz, bw - 0.2, 0.16, bd - 0.2);
          // Slate-blue awning + bright laundromat storefront plate-glass bays
          _addSlopedAwning(B, pMat, bx, plinth + 3.22, bz + bd * 0.5, 13.0, 1.75, 0.55, 'awningBlue');
          _addEntryDoor(B, pMat, bx - 4.4, plinth, bz + bd * 0.5, 1.75, 2.35, 'trimDark', true, true);
          _addRecessedWindow(B, pMat, bx - 0.2, plinth + 1.62, bz + bd * 0.5, 4.2, 2.05, 'trimDark', 'glassCool', 'plinthConc');
          _addRecessedWindow(B, pMat, bx + 4.4, plinth + 1.62, bz + bd * 0.5, 3.8, 2.05, 'trimDark', 'glassWarm', 'plinthConc');
          _addSideWindow(B, pMat, bx - bw * 0.5, plinth + 1.85, bz + 1.6, 2.4, 1.45, 'trimDark', 'glassCool', true);
          // Three industrial dryer exhaust stacks on roof
          for (const vx of [-3.6, -1.8, 0.0]) {
            B.addCyl('steel', pMat, vx, plinth + bh + 0.72, bz - 2.4, 0.20, 0.22, 1.25, 8);
            B.addCyl('trimDark', pMat, vx, plinth + bh + 1.38, bz - 2.4, 0.30, 0.20, 0.16, 8);
          }
          _placeSign(pMat, _makeSignMesh('EAST MILL LAUNDRY', 'WASH · DRY · DROP-OFF', '#344757', '#c8c4b4', '#e6e4dc', 7.2, 0.98, ctx), bx, plinth + bh + 0.46, bz + bd * 0.5 + 0.04);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 0.9, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-7.6, -5.6, 0.66], [7.6, -5.4, 0.64], [7.6, -1.8, 0.58]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('TM-03: East Mill Laundry (1-story ochre stucco storefront, stepped parapet, blue awning, rooftop dryer stacks)');
          break;
        }

        case 'TM-04': {
          // 2-Story Mixed Brick + Slate-Clapboard "MILLWARD HARDWARE" with timber porch canopy
          const bx = 0.0, bz = -1.8, bw = 13.6, bd = 10.2, h1 = 3.85, h2 = 3.35, bh = h1 + h2;
          const plinth = 0.24;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.18, plinth + 0.28, bd + 0.18);
          // Brick ground story + clapboard upper story
          B.addBox('brickRed', pMat, bx, plinth + h1 * 0.5, bz, bw, h1, bd);
          B.addBox('clapboardSlate', pMat, bx, plinth + h1 + h2 * 0.5, bz, bw - 0.12, h2, bd - 0.12);
          B.addGableRoof('corrugatedMetal', 'clapboardSlate', pMat, bx, plinth + bh, bz, bw - 0.12, bd - 0.12, 1.95, 0.44, false);
          // Front covered timber-post hardware walkway canopy
          _addPorch(B, pMat, bx, 0, bz + bd * 0.5, 13.2, 2.0, plinth, 3.25, 'corrugatedMetal');
          _addEntryDoor(B, pMat, bx, plinth, bz + bd * 0.5, 1.85, 2.40, 'doorWood', true, true);
          _addRecessedWindow(B, pMat, bx - 4.1, plinth + 1.60, bz + bd * 0.5, 3.6, 1.90, 'trimDark', 'glassWarm', 'trimWood');
          _addRecessedWindow(B, pMat, bx + 4.1, plinth + 1.60, bz + bd * 0.5, 3.6, 1.90, 'trimDark', 'glassWarm', 'trimWood');
          // 2nd floor wood-trimmed windows
          for (const wx of [-4.4, -1.5, 1.5, 4.4]) {
            _addRecessedWindow(B, pMat, wx, plinth + h1 + 1.65, bz + bd * 0.5 - 0.06, 1.50, 1.55, 'trimWood', 'glassCool', 'trimWood');
          }
          // Side roll-up receiving door (east side)
          B.addBox('corrugatedDoor', pMat, bx + bw * 0.5 + 0.04, plinth + 1.45, bz - 1.8, 0.10, 2.75, 2.8);
          B.addBox('trimDark', pMat, bx + bw * 0.5 + 0.06, plinth + 2.88, bz - 1.8, 0.16, 0.16, 3.0);
          _placeSign(pMat, _makeSignMesh('MILLWARD HARDWARE', 'LUMBER · TOOLS · REPAIR', '#3d3730', '#c29852', '#ebe4d2', 8.2, 1.05, ctx), bx, plinth + h1 + 0.02, bz + bd * 0.5 + 1.96);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5 + 0.4, bz, bw, bh + plinth + 1.4, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-7.4, -5.8, 0.72], [7.4, -6.0, 0.68], [-7.4, -1.2, 0.60]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('TM-04: Millward Hardware (2-story brick & slate-siding hardware store, pitched metal roof, timber canopy)');
          break;
        }

        case 'TM-05': {
          // 1.5-Story Dignified Buff-Brick "POST & CIVIC OFFICE" + blue mail dropbox
          const bx = 0.0, bz = -1.6, bw = 12.6, bd = 9.2, bh = 5.35;
          const plinth = 0.42;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.24, plinth + 0.28, bd + 0.24);
          B.addBox('brickBuff', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          // Heavy concrete civic cornice, pilasters & entry pediment
          B.addBox('plinthConc', pMat, bx, plinth + bh + 0.18, bz, bw + 0.48, 0.36, bd + 0.48);
          B.addBox('roofFlat', pMat, bx, plinth + bh + 0.38, bz, bw - 0.1, 0.14, bd - 0.1);
          for (const px of [-5.8, -2.0, 2.0, 5.8]) {
            B.addBox('plinthConc', pMat, px, plinth + bh * 0.5, bz + bd * 0.5 + 0.08, 0.48, bh, 0.22);
          }
          // Recessed civic portico steps & double doors
          B.addBox('plinthConc', pMat, bx, plinth * 0.5, bz + bd * 0.5 + 0.85, 3.8, plinth, 1.7);
          B.addBox('plinthConc', pMat, bx, plinth * 0.26, bz + bd * 0.5 + 1.85, 3.8, plinth * 0.52, 0.42);
          B.addBox('plinthConc', pMat, bx, plinth + 3.25, bz + bd * 0.5 + 0.72, 4.2, 0.28, 1.45);
          _addEntryDoor(B, pMat, bx, plinth, bz + bd * 0.5, 1.90, 2.45, 'trimDark', true, true);
          // Tall recessed vertical civic windows
          for (const wx of [-3.9, 3.9]) {
            _addRecessedWindow(B, pMat, wx, plinth + 2.35, bz + bd * 0.5, 2.15, 2.55, 'trimDark', 'glassWarm', 'plinthConc');
          }
          _addSideWindow(B, pMat, bx - bw * 0.5, plinth + 2.35, bz + 1.0, 1.90, 2.30, 'trimDark', 'glassCool', true);
          _addSideWindow(B, pMat, bx + bw * 0.5, plinth + 2.35, bz + 1.0, 1.90, 2.30, 'trimDark', 'glassCool', false);
          // Anchored blue municipal mail dropbox beside entry steps
          B.addBox('postBlue', pMat, bx + 2.9, 0.62, bz + bd * 0.5 + 1.25, 0.62, 1.04, 0.58);
          B.addCyl('postBlue', pMat, bx + 2.9, 1.14, bz + bd * 0.5 + 1.25, 0.29, 0.29, 0.62, 10, 0, 0, Math.PI * 0.5);
          _placeSign(pMat, _makeSignMesh('POST & CIVIC OFFICE', 'VALLEY DISTRICT · BRANCH 02', '#2c343c', '#b4ae9e', '#e4e0d6', 6.8, 0.92, ctx), bx, plinth + 4.35, bz + bd * 0.5 + 0.14);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 0.4, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-6.9, 3.2, 0.64], [6.9, 3.2, 0.64], [-6.9, -5.4, 0.72], [6.9, -5.4, 0.72]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('TM-05: Post & Civic Office (1.5-story buff-brick civic annex, concrete pilasters, entry steps, mail dropbox)');
          break;
        }

        case 'TM-06': {
          // 2-Story Sage-Stucco & Brick-Base "WEST CREEK CAFE" + Walk-Up Apartments
          const bx = 0.0, bz = -1.7, bw = 14.4, bd = 9.4, h1 = 3.9, h2 = 3.7, bh = h1 + h2;
          const plinth = 0.24;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.18, plinth + 0.28, bd + 0.18);
          B.addBox('brickBuff', pMat, bx, plinth + h1 * 0.5, bz, bw, h1, bd);
          B.addBox('stuccoSage', pMat, bx, plinth + h1 + h2 * 0.5, bz, bw - 0.10, h2, bd - 0.10);
          B.addBox('plinthConc', pMat, bx, plinth + h1, bz, bw + 0.24, 0.20, bd + 0.24);
          B.addBox('plinthConc', pMat, bx, plinth + bh + 0.14, bz, bw + 0.26, 0.28, bd + 0.26);
          B.addShedRoof('roofFlat', pMat, bx, plinth + bh + 0.12, bz, bw - 0.4, bd - 0.4, 0.55, true);
          // Ground floor corner cafe + sage awning + warm interior windows
          _addSlopedAwning(B, pMat, bx - 1.6, plinth + 3.20, bz + bd * 0.5, 9.6, 1.85, 0.58, 'awningSage');
          _addEntryDoor(B, pMat, bx - 1.6, plinth, bz + bd * 0.5, 1.65, 2.35, 'doorWood', true, true);
          _addRecessedWindow(B, pMat, bx - 4.8, plinth + 1.60, bz + bd * 0.5, 2.9, 1.95, 'trimDark', 'glassWarm', 'plinthConc');
          _addRecessedWindow(B, pMat, bx + 1.6, plinth + 1.60, bz + bd * 0.5, 2.9, 1.95, 'trimDark', 'glassWarm', 'plinthConc');
          // Separate walk-up residential stairwell door on east bay
          _addEntryDoor(B, pMat, bx + 5.1, plinth, bz + bd * 0.5, 1.20, 2.25, 'doorWood', false, false);
          // 2nd floor apartment windows + small iron Juliet railings
          for (const wx of [-4.8, -1.6, 1.6, 4.8]) {
            _addRecessedWindow(B, pMat, wx, plinth + h1 + 1.85, bz + bd * 0.5 - 0.05, 1.65, 1.95, 'trimWood', wx === -1.6 || wx === 4.8 ? 'glassWarm' : 'glassCool', 'plinthConc');
            B.addBox('trimDark', pMat, wx, plinth + h1 + 1.25, bz + bd * 0.5 + 0.26, 1.85, 0.06, 0.06);
            B.addBox('trimDark', pMat, wx, plinth + h1 + 0.90, bz + bd * 0.5 + 0.14, 1.85, 0.06, 0.30);
            for (const bx2 of [-0.85, -0.42, 0, 0.42, 0.85]) {
              B.addBox('trimDark', pMat, wx + bx2, plinth + h1 + 1.08, bz + bd * 0.5 + 0.26, 0.04, 0.38, 0.04);
            }
          }
          _addRooftopHVAC(B, pMat, bx + 3.2, plinth + bh + 0.45, bz - 2.0, 2.1, 0.85, 1.6);
          _placeSign(pMat, _makeSignMesh('WEST CREEK CAFE', 'BAKERY · COFFEE · WALK-UP', '#324438', '#c4bcac', '#ece6d8', 6.8, 0.94, ctx), bx - 1.6, plinth + 3.72, bz + bd * 0.5 + 0.14);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 0.5, bd, ctx);
          _addFoundationSoil(pMat, bx, bz, bw, bd);
          for (const [sx, sz, sc] of [[-7.8, -5.6, 0.72], [7.8, -5.6, 0.68], [-7.8, -1.6, 0.60]]) _addShrub(pMat, sx, sz, sc);
          builtSummary.push('TM-06: West Creek Cafe & Walk-Up (2-story sage stucco & buff brick mixed-use building, Juliet railings, cafe awning)');
          break;
        }

        // ===================================================================
        // ZONE C: CITY FRINGE (CF-01..CF-03, z = 210..250, bridging to brutalist city)
        // ===================================================================
        case 'CF-01': {
          // East City-Fringe Concrete Freight Warehouse (3 loading bays + clerestory monitor)
          const bx = 0.0, bz = -2.2, bw = 21.4, bd = 14.8, bh = 7.4;
          const plinth = 0.30;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.24, plinth + 0.28, bd + 0.24);
          B.addBox('concretePrecast', pMat, bx, plinth + bh * 0.5, bz, bw, bh, bd);
          B.addBox('plinthConc', pMat, bx, plinth + bh + 0.16, bz, bw + 0.34, 0.32, bd + 0.34);
          // Raised corrugated clerestory monitor roof running E-W
          B.addBox('corrugatedMetal', pMat, bx, plinth + bh + 1.10, bz - 1.0, bw - 3.6, 1.75, 5.4);
          B.addBox('glassCool', pMat, bx, plinth + bh + 1.15, bz + 1.72, bw - 5.2, 0.92, 0.06);
          B.addShedRoof('roofFlat', pMat, bx, plinth + bh + 1.92, bz - 1.0, bw - 3.6, 5.4, 0.42, true);
          // Heavy cantilevered steel loading canopy over 3 roll-up freight bay doors
          B.addBox('steel', pMat, bx - 1.6, plinth + 4.45, bz + bd * 0.5 + 1.35, 16.4, 0.24, 2.75);
          for (const rx of [-7.6, -2.4, 2.8]) {
            _addRollupBay(B, pMat, rx, plinth, bz + bd * 0.5, 3.8, 3.9);
          }
          // Side dispatcher office entry + high ribbon windows
          _addEntryDoor(B, pMat, 7.6, plinth, bz + bd * 0.5, 1.35, 2.30, 'trimDark', true, false);
          _addRecessedWindow(B, pMat, 7.6, plinth + 5.65, bz + bd * 0.5, 3.6, 1.15, 'trimDark', 'glassCool', 'plinthConc');
          _addRecessedWindow(B, pMat, -3.5, plinth + 5.65, bz + bd * 0.5, 8.4, 1.15, 'trimDark', 'glassCool', 'plinthConc');
          _addRooftopHVAC(B, pMat, 6.2, plinth + bh + 0.32, bz - 3.8, 2.8, 1.15, 2.4);
          _placeSign(pMat, _makeSignMesh('FREIGHT DEPOT 01', 'LOCAL TRANSFER & STORAGE', '#363c42', '#9da4aa', '#d8dcde', 7.8, 1.05, ctx), bx - 2.4, plinth + 5.65, bz + bd * 0.5 + 0.14);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5, bz, bw, bh + plinth + 0.4, bd, ctx);
          builtSummary.push('CF-01: Freight Depot 01 (concrete precast & clerestory warehouse, 3 roll-up loading bays, steel dock canopy)');
          break;
        }

        case 'CF-02': {
          // West Municipal Garage & Fenced Utility Yard (L-shaped precast garage + clean municipal equipment)
          const gx = -4.8, gz = -3.2, gw = 17.6, gd = 11.4, gh = 6.2;
          const ox = 7.4, oz = -4.6, ow = 6.8, od = 8.4, oh = 4.1;
          const plinth = 0.28;
          // Main concrete garage bay building
          B.addBox('plinthConc', pMat, gx, plinth * 0.5 - 0.14, gz, gw + 0.22, plinth + 0.28, gd + 0.22);
          B.addBox('concretePrecast', pMat, gx, plinth + gh * 0.5, gz, gw, gh, gd);
          B.addBox('plinthConc', pMat, gx, plinth + gh + 0.16, gz, gw + 0.30, 0.32, gd + 0.30);
          B.addShedRoof('corrugatedMetal', pMat, gx, plinth + gh + 0.14, gz, gw - 0.3, gd - 0.3, 0.72, true);
          for (const bx2 of [gx - 4.2, gx + 1.2]) {
            _addRollupBay(B, pMat, bx2, plinth, gz + gd * 0.5, 4.2, 4.0);
          }
          _addEntryDoor(B, pMat, gx + 6.4, plinth, gz + gd * 0.5, 1.25, 2.25, 'trimDark', false, false);
          _addRecessedWindow(B, pMat, gx - 1.5, plinth + 5.05, gz + gd * 0.5, 9.2, 1.05, 'trimDark', 'glassCool', 'plinthConc');
          // Attached dispatch office wing on NE side
          B.addBox('plinthConc', pMat, ox, plinth * 0.5 - 0.14, oz, ow + 0.18, plinth + 0.28, od + 0.18);
          B.addBox('brickBuff', pMat, ox, plinth + oh * 0.5, oz, ow, oh, od);
          B.addBox('plinthConc', pMat, ox, plinth + oh + 0.12, oz, ow + 0.24, 0.24, od + 0.24);
          _addRecessedWindow(B, pMat, ox, plinth + 2.05, oz + od * 0.5, 3.6, 1.50, 'trimDark', 'glassWarm', 'plinthConc');
          // Fenced municipal utility storage yard on SE corner (neat pallets, steel conduit reels, utility cabinet)
          _addChainLinkFence(B, pMat, 4.2, -0.2, 14.2, -0.2, 0, 2.35, ctx, pMat);
          _addChainLinkFence(B, pMat, 14.2, -0.2, 14.2, 10.2, 0, 2.35, ctx, pMat);
          _addChainLinkFence(B, pMat, 4.2, 10.2, 9.8, 10.2, 0, 2.35, ctx, pMat); // leaves 4.4m gate opening
          _addChainLinkFence(B, pMat, 4.2, -0.2, 4.2, 10.2, 0, 2.35, ctx, pMat);
          // Clean municipal yard equipment (NO broken cars or apocalyptic junk!)
          B.addBox('steel', pMat, 7.0, 1.25, 2.6, 2.8, 2.4, 2.0); // municipal transformer cabinet
          B.addBox('trimDark', pMat, 7.0, 2.52, 2.6, 2.95, 0.16, 2.15);
          B.addBox('timber', pMat, 11.4, 0.45, 3.4, 2.2, 0.85, 1.8); // neatly stacked timber pallets
          B.addBox('timber', pMat, 11.4, 1.02, 3.4, 1.9, 0.30, 1.5);
          B.addCyl('timber', pMat, 11.2, 0.72, 6.8, 0.72, 0.72, 0.92, 12, 0, 0, Math.PI * 0.5); // cable spool
          B.addCyl('steel', pMat, 11.2, 0.72, 6.8, 0.46, 0.46, 0.96, 10, 0, 0, Math.PI * 0.5);
          _placeSign(pMat, _makeSignMesh('MUNICIPAL WORKS', 'PUBLIC UTILITIES · GARAGE', '#353c42', '#b89c4c', '#e2e0d4', 7.4, 1.0, ctx), gx - 1.5, plinth + 5.15, gz + gd * 0.5 + 0.14);

          _addLocalCollider(pMat, yaw, gx, plinth + gh * 0.5, gz, gw, gh + plinth + 0.4, gd, ctx);
          _addLocalCollider(pMat, yaw, ox, plinth + oh * 0.5, oz, ow, oh + plinth + 0.3, od, ctx);
          _addLocalCollider(pMat, yaw, 7.0, 1.25, 2.6, 2.8, 2.5, 2.0, ctx);
          builtSummary.push('CF-02: Municipal Works Garage & Utility Yard (2-bay precast garage, buff-brick office, chain-link utility yard)');
          break;
        }

        case 'CF-03': {
          // Far-East Fringe Corrugated Storage Depot + Fenced Electrical Substation
          const bx = -2.4, bz = -3.4, bw = 14.6, bd = 10.2, bh = 5.4;
          const plinth = 0.24;
          B.addBox('plinthConc', pMat, bx, plinth * 0.5 - 0.14, bz, bw + 0.18, plinth + 0.28, bd + 0.18);
          B.addBox('concretePrecast', pMat, bx, plinth + 1.15, bz, bw, 2.30, bd);
          B.addBox('corrugatedMetal', pMat, bx, plinth + 2.30 + (bh - 2.30) * 0.5, bz, bw - 0.08, bh - 2.30, bd - 0.08);
          B.addGableRoof('corrugatedMetal', 'corrugatedMetal', pMat, bx, plinth + bh, bz, bw, bd, 1.55, 0.36, false);
          _addRollupBay(B, pMat, bx - 2.2, plinth, bz + bd * 0.5, 4.0, 3.8);
          _addEntryDoor(B, pMat, bx + 4.2, plinth, bz + bd * 0.5, 1.25, 2.25, 'trimDark', false, false);
          _addRecessedWindow(B, pMat, bx + 4.2, plinth + 3.65, bz + bd * 0.5, 3.2, 1.05, 'trimDark', 'glassCool', 'plinthConc');
          // Fenced electrical substation pad on south-east portion of lot
          B.addBox('plinthConc', pMat, 4.6, 0.10, 5.2, 10.2, 0.20, 6.4);
          _addChainLinkFence(B, pMat, -0.8, 1.8, 10.2, 1.8, 0, 2.35, ctx, pMat);
          _addChainLinkFence(B, pMat, 10.2, 1.8, 10.2, 9.2, 0, 2.35, ctx, pMat);
          _addChainLinkFence(B, pMat, -0.8, 9.2, 10.2, 9.2, 0, 2.35, ctx, pMat);
          _addChainLinkFence(B, pMat, -0.8, 1.8, -0.8, 6.2, 0, 2.35, ctx, pMat);
          // Two clean industrial transformer units + steel busbar gantry
          for (const tx of [2.2, 7.0]) {
            B.addBox('steel', pMat, tx, 1.45, 5.4, 2.4, 2.5, 2.2);
            for (const ix of [-0.6, 0, 0.6]) {
              B.addCyl('plinthConc', pMat, tx + ix, 3.10, 5.4, 0.11, 0.14, 0.85, 8);
            }
          }
          B.addBox('steel', pMat, 4.6, 4.25, 5.4, 7.6, 0.16, 0.16);
          for (const gx2 of [0.8, 8.4]) {
            B.addBox('steel', pMat, gx2, 2.25, 5.4, 0.18, 4.3, 0.18);
          }
          _placeSign(pMat, _makeSignMesh('GRID SUBSTATION 04', 'STORAGE & POWER TRANSFER', '#343a40', '#c09a44', '#e0e0da', 6.8, 0.96, ctx), bx - 1.5, plinth + 4.55, bz + bd * 0.5 + 0.12);

          _addLocalCollider(pMat, yaw, bx, plinth + bh * 0.5 + 0.3, bz, bw, bh + plinth + 1.0, bd, ctx);
          _addLocalCollider(pMat, yaw, 4.6, 1.5, 5.4, 8.0, 3.0, 2.6, ctx);
          builtSummary.push('CF-03: Grid Substation 04 & Storage Depot (corrugated metal/concrete depot + fenced transformer yard)');
          break;
        }
      }
    }
    return { summary: builtSummary, foundationShrubs };
  }

  // =========================================================================
  // CONTEXTUAL STREET LIFE (PARENT-ANCHORED TO SIDEWALKS & CURBS ONLY)
  // =========================================================================
  function _buildStreetLife(townGroup, townMats, sharedMats, ctx) {
    const cfg = SOUTH_RIVER_CFG;
    const dummy = new THREE.Object3D();

    // Helper: sample Main Street point + unit normal pointing SOUTH (+Z)
    function _mainFrame(x) {
      const z = townMainStreetZ(x);
      const dz = townMainStreetZ(x + 0.5) - townMainStreetZ(x - 0.5);
      const len = Math.hypot(1.0, dz) || 1;
      const tx = 1.0 / len, tz = dz / len;
      return { x, z, tx, tz, nx: -tz, nz: tx, yaw: -Math.atan2(tz, tx) };
    }

    // 1. Modest warm town street lamps (anchored strictly to sidewalk curb edges, skipping junctions)
    const lampSpots = [];
    const mainLampXs = [-80, -48, -12, 14, 52, 82];
    const curbOff = cfg.mainStreetRoadHW + 0.52;
    for (let i = 0; i < mainLampXs.length; i++) {
      const x = mainLampXs[i];
      // Alternate north & south sidewalks for rhythmic small-town lighting
      const side = (i % 2 === 0) ? -1 : 1;
      if (side > 0 && Math.abs(x) < 11.5) continue;
      const f = _mainFrame(x);
      const lx = f.x + f.nx * (side * curbOff);
      const lz = f.z + f.nz * (side * curbOff);
      // Arm projects inward toward road center
      const armYaw = f.yaw + (side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      lampSpots.push({ x: lx, y: ctx.groundY(lx, lz), z: lz, ry: armYaw });
    }
    // Plus 2 lamps along south side (opposite rhythm) & 3 along North Connector south of z = 232
    for (const [x, side] of [[-68, 1], [-32, 1], [30, 1], [68, 1]]) {
      const f = _mainFrame(x);
      const lx = f.x + f.nx * (side * curbOff);
      const lz = f.z + f.nz * (side * curbOff);
      lampSpots.push({ x: lx, y: ctx.groundY(lx, lz), z: lz, ry: f.yaw + Math.PI * 0.5 });
    }
    for (const [z, side] of [[236, -1], [274, 1], [292, -1]]) {
      const cx = townConnectorX(z);
      const dx = townConnectorX(z + 0.5) - townConnectorX(z - 0.5);
      const len = Math.hypot(dx, 1.0) || 1;
      const nx = -1.0 / len, nz = dx / len; // points west (-X)
      const hw = 5.5 + 1.5 * (1.0 - Math.max(0, Math.min(1, (z - 210) / 38)));
      const off = side * (hw + 0.55);
      const lx = cx + nx * off, lz = z + nz * off;
      const yaw = Math.atan2(nx * (-side), nz * (-side));
      lampSpots.push({ x: lx, y: ctx.groundY(lx, lz), z: lz, ry: yaw });
    }

    if (lampSpots.length) {
      const poleGeo = new THREE.CylinderGeometry(0.065, 0.095, 5.4, 8);
      poleGeo.translate(0, 2.7, 0);
      const armGeo = new THREE.BoxGeometry(0.09, 0.09, 1.35);
      armGeo.translate(0, 5.32, 0.62);
      const headGeo = new THREE.BoxGeometry(0.30, 0.14, 0.44);
      headGeo.translate(0, 5.26, 1.24);
      const lensGeo = new THREE.BoxGeometry(0.24, 0.06, 0.36);
      lensGeo.translate(0, 5.18, 1.24);

      const poleIM = new THREE.InstancedMesh(poleGeo, townMats.trimDark, lampSpots.length);
      const armIM  = new THREE.InstancedMesh(armGeo, townMats.trimDark, lampSpots.length);
      const headIM = new THREE.InstancedMesh(headGeo, sharedMats.steelMat, lampSpots.length);
      const lensIM = new THREE.InstancedMesh(lensGeo, townMats.lampGlow, lampSpots.length);
      poleIM.name = 'TOWN_STREET_LAMP_POLES';
      armIM.name  = 'TOWN_STREET_LAMP_ARMS';
      headIM.name = 'TOWN_STREET_LAMP_HEADS';
      lensIM.name = 'TOWN_STREET_LAMP_LENSES';
      poleIM.castShadow = poleIM.receiveShadow = true;
      poleIM.frustumCulled = armIM.frustumCulled = headIM.frustumCulled = lensIM.frustumCulled = false;

      for (let i = 0; i < lampSpots.length; i++) {
        const s = lampSpots[i];
        dummy.position.set(s.x, s.y, s.z);
        dummy.rotation.set(0, s.ry, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poleIM.setMatrixAt(i, dummy.matrix);
        armIM.setMatrixAt(i, dummy.matrix);
        headIM.setMatrixAt(i, dummy.matrix);
        lensIM.setMatrixAt(i, dummy.matrix);
        ctx.addColliderBox(s.x, s.y + 1.4, s.z, 0.12, 1.4, 0.12, 0, true);
      }
      poleIM.instanceMatrix.needsUpdate = true;
      armIM.instanceMatrix.needsUpdate = true;
      headIM.instanceMatrix.needsUpdate = true;
      lensIM.instanceMatrix.needsUpdate = true;
      townGroup.add(poleIM, armIM, headIM, lensIM);
    }

    // 2. Wooden & iron sidewalk benches (anchored strictly to Main Street sidewalk outer half)
    const benchSpecs = [
      { x: -42, side: -1 }, { x: 2, side: -1 }, { x: 22, side: -1 },
      { x: 61, side: -1 }, { x: -34, side: 1 }, { x: 26, side: 1 },
      { x: 56, side: 1 }, { x: -74, side: -1 },
    ];
    const benchOff = cfg.mainStreetRoadHW + 1.65;
    // Merge bench wood slats (seat + backrest) & iron legs into 2 compact InstancedMeshes
    const seatGeo = new THREE.BoxGeometry(1.75, 0.08, 0.48);
    seatGeo.translate(0, 0.44, 0);
    const backGeo = new THREE.BoxGeometry(1.75, 0.36, 0.07);
    backGeo.translate(0, 0.72, -0.22);
    // Combine seat + back into 1 BufferGeometry
    const benchWoodGeo = _mergeTwoBoxes(seatGeo, backGeo);
    const legGeoL = new THREE.BoxGeometry(0.10, 0.46, 0.48);
    legGeoL.translate(-0.74, 0.23, 0);
    const legGeoR = new THREE.BoxGeometry(0.10, 0.46, 0.48);
    legGeoR.translate(0.74, 0.23, 0);
    const benchLegGeo = _mergeTwoBoxes(legGeoL, legGeoR);

    const benchWoodIM = new THREE.InstancedMesh(benchWoodGeo, sharedMats.timberMat, benchSpecs.length);
    const benchLegIM  = new THREE.InstancedMesh(benchLegGeo, townMats.trimDark, benchSpecs.length);
    benchWoodIM.name = 'TOWN_SIDEWALK_BENCHES_WOOD';
    benchLegIM.name  = 'TOWN_SIDEWALK_BENCHES_LEGS';
    benchWoodIM.castShadow = benchWoodIM.receiveShadow = true;
    benchLegIM.castShadow = benchLegIM.receiveShadow = true;
    benchWoodIM.frustumCulled = benchLegIM.frustumCulled = false;

    for (let i = 0; i < benchSpecs.length; i++) {
      const bs = benchSpecs[i];
      const f = _mainFrame(bs.x);
      const bx = f.x + f.nx * (bs.side * benchOff);
      const bz = f.z + f.nz * (bs.side * benchOff);
      const by = ctx.groundY(bx, bz);
      // Face toward Main Street
      const ry = f.yaw + (bs.side > 0 ? Math.PI : 0);
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0, ry, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      benchWoodIM.setMatrixAt(i, dummy.matrix);
      benchLegIM.setMatrixAt(i, dummy.matrix);
      ctx.addYawColliderBox(bx, by + 0.42, bz, 0.90, 0.42, 0.28, ry);
    }
    benchWoodIM.instanceMatrix.needsUpdate = true;
    benchLegIM.instanceMatrix.needsUpdate = true;
    townGroup.add(benchWoodIM, benchLegIM);

    // 3. Weathered sidewalk trash cans anchored next to benches & storefronts
    //    When tk_progression_world.js is loaded, hand these 9 bins over as lazy TK-grabbable props
    //    (replaces 1 static draw call + 9 static colliders with 0 bodies on load).
    const binSpecs = [
      { x: -39.5, side: -1 }, { x: 4.8, side: -1 }, { x: 24.5, side: -1 },
      { x: 63.8, side: -1 }, { x: 84.5, side: -1 }, { x: -76.5, side: -1 },
      { x: -31.5, side: 1 }, { x: 28.5, side: 1 }, { x: 58.5, side: 1 },
    ];
    const binPlaced = [];
    for (let i = 0; i < binSpecs.length; i++) {
      const sp = binSpecs[i];
      const f = _mainFrame(sp.x);
      const bx = f.x + f.nx * (sp.side * (cfg.mainStreetRoadHW + 1.55));
      const bz = f.z + f.nz * (sp.side * (cfg.mainStreetRoadHW + 1.55));
      const by = ctx.groundY(bx, bz);
      binPlaced.push({ x: bx, y: by, z: bz, ry: f.yaw });
      if (ctx.tkAnchors && ctx.tkAnchors.trashCans) {
        ctx.tkAnchors.trashCans.push({ x: bx, y: by, z: bz, ry: f.yaw });
      }
    }
    if (typeof initTkProgressionWorld !== 'function') {
      const binGeo = new THREE.CylinderGeometry(0.24, 0.21, 0.86, 10);
      binGeo.translate(0, 0.43, 0);
      const binMat = new THREE.MeshStandardMaterial({ color: 0x3b4942, roughness: 0.78, metalness: 0.34 });
      ctx.materials.push(binMat);
      const binIM = new THREE.InstancedMesh(binGeo, binMat, binPlaced.length);
      binIM.name = 'TOWN_SIDEWALK_TRASH_CANS';
      binIM.castShadow = binIM.receiveShadow = true;
      binIM.frustumCulled = false;

      for (let i = 0; i < binPlaced.length; i++) {
        const bp = binPlaced[i];
        dummy.position.set(bp.x, bp.y, bp.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        binIM.setMatrixAt(i, dummy.matrix);
        ctx.addColliderBox(bp.x, bp.y + 0.43, bp.z, 0.25, 0.43, 0.25, 0, true);
      }
      binIM.instanceMatrix.needsUpdate = true;
      townGroup.add(binIM);
    }

    // 4. Timber utility poles along Main Street outer south verge + subtle draped power lines
    const poleXs = [-122, -96, -50, -14, 14, 46, 78, 108, 134];
    const poleVergeOff = cfg.mainStreetRoadHW + cfg.mainStreetWalkW + 0.65;
    const uPoleGeo = new THREE.CylinderGeometry(0.11, 0.16, 8.6, 8);
    uPoleGeo.translate(0, 4.3, 0);
    const uCrossGeo = new THREE.BoxGeometry(0.14, 0.14, 2.2);
    uCrossGeo.translate(0, 8.05, 0);

    const uPoleIM = new THREE.InstancedMesh(uPoleGeo, sharedMats.timberMat, poleXs.length);
    const uCrossIM = new THREE.InstancedMesh(uCrossGeo, sharedMats.timberMat, poleXs.length);
    uPoleIM.name = 'TOWN_UTILITY_POLES';
    uCrossIM.name = 'TOWN_UTILITY_CROSSBARS';
    uPoleIM.castShadow = uPoleIM.receiveShadow = true;
    uPoleIM.frustumCulled = uCrossIM.frustumCulled = false;

    const poleTops = [];
    for (let i = 0; i < poleXs.length; i++) {
      const f = _mainFrame(poleXs[i]);
      const px = f.x + f.nx * poleVergeOff;
      const pz = f.z + f.nz * poleVergeOff;
      const py = (typeof heightAt === 'function') ? heightAt(px, pz) : 0;
      dummy.position.set(px, py - 0.1, pz);
      dummy.rotation.set(0, f.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      uPoleIM.setMatrixAt(i, dummy.matrix);
      uCrossIM.setMatrixAt(i, dummy.matrix);
      ctx.addColliderBox(px, py + 2.2, pz, 0.18, 2.2, 0.18, 0, true);
      poleTops.push({ x: px, y: py + 8.0, z: pz, nx: f.nx, nz: f.nz });
    }
    uPoleIM.instanceMatrix.needsUpdate = true;
    uCrossIM.instanceMatrix.needsUpdate = true;
    townGroup.add(uPoleIM, uCrossIM);

    // Subtle catenary power lines linking utility poles (1 single LineSegments draw call)
    const wireVerts = [];
    const segs = 6;
    for (let i = 0; i < poleTops.length - 1; i++) {
      const a = poleTops[i], b = poleTops[i + 1];
      for (const wireOff of [-0.75, 0.75]) {
        const ax = a.x + a.nx * wireOff, az = a.z + a.nz * wireOff;
        const bx = b.x + b.nx * wireOff, bz = b.z + b.nz * wireOff;
        const span = Math.hypot(bx - ax, bz - az);
        const sag = Math.min(0.95, span * 0.022);
        for (let s = 0; s < segs; s++) {
          const t0 = s / segs, t1 = (s + 1) / segs;
          const y0 = a.y + (b.y - a.y) * t0 - 4 * sag * t0 * (1 - t0);
          const y1 = a.y + (b.y - a.y) * t1 - 4 * sag * t1 * (1 - t1);
          wireVerts.push(
            ax + (bx - ax) * t0, y0, az + (bz - az) * t0,
            ax + (bx - ax) * t1, y1, az + (bz - az) * t1
          );
        }
      }
    }
    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));
    const wireMat = new THREE.LineBasicMaterial({ color: 0x22262a, transparent: true, opacity: 0.72 });
    ctx.materials.push(wireMat);
    const wireLines = new THREE.LineSegments(wireGeo, wireMat);
    wireLines.name = 'TOWN_OVERHEAD_WIRES';
    townGroup.add(wireLines);
  }

  function _mergeTwoBoxes(gA, gB) {
    const pos = [], norm = [], uv = [], idx = [];
    let base = 0;
    for (const g of [gA, gB]) {
      const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
      for (let i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i));
        norm.push(n.getX(i), n.getY(i), n.getZ(i));
        uv.push(u.getX(i), u.getY(i));
      }
      const ix = g.index.array;
      for (let i = 0; i < ix.length; i++) idx.push(base + ix[i]);
      base += p.count;
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    out.setIndex(idx);
    return out;
  }

  // =========================================================================
  // CONTEXTUAL WOODLAND POCKET FOLIAGE & SOFT GROUND VARIATION
  // Strictly clears all roads, sidewalks, parcel pads, parking aprons, alleys.
  // =========================================================================
  function _buildPocketFoliage(townGroup, ctx, foundationShrubs) {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let seed = 0x544f574e;
    const rnd = () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // Strict clearance check against every road, sidewalk, parcel pad, parking cutout, and service alley
    function isClear(x, z, pad) {
      const m = pad || 2.0;
      if (z < 214.0) return false;
      if (Math.abs(x) < 11.5 + m && z > 302.0) return false;
      if (typeof southRiverSurfaceY === 'function') {
        const offsets = [[0, 0], [m, 0], [-m, 0], [0, m], [0, -m]];
        for (let i = 0; i < offsets.length; i++) {
          if (southRiverSurfaceY(x + offsets[i][0], z + offsets[i][1]) !== null) return false;
        }
      }
      if (typeof heightAt === 'function' && heightAt(x, z) < -0.42) return false;
      if (typeof SOUTH_RIVER_TOWN_PARCELS !== 'undefined') {
        for (let i = 0; i < SOUTH_RIVER_TOWN_PARCELS.length; i++) {
          const p = SOUTH_RIVER_TOWN_PARCELS[i];
          const extraS = (p.frontDir === 'south' && p.parkingCutout) ? p.parkingCutout.d : 0;
          const extraN = (p.frontDir === 'north' && p.parkingCutout) ? p.parkingCutout.d : 0;
          const dx = x - p.x, dz = z - p.z;
          const cy = Math.cos(-(p.rotY || 0)), sy = Math.sin(-(p.rotY || 0));
          const lx = dx * cy - dz * sy;
          const lz = dx * sy + dz * cy;
          if (Math.abs(lx) < p.width * 0.5 + m &&
              lz > -(p.depth * 0.5 + extraN + m) &&
              lz <  (p.depth * 0.5 + extraS + m)) {
            return false;
          }
        }
      }
      // Keep driveway access stubs for CF-01..CF-03 clear of trees/bushes
      if (x > 4 && x < 20 && z > 231 && z < 241) return false;
      if (x > 22 && x < 33 && z > 238 && z < 254) return false;
      if (x > -22 && x < -6 && z > 233 && z < 243) return false;
      if (x > -41 && x < -30 && z > 239 && z < 261) return false;
      if (x > 42 && x < 62 && z > 232 && z < 259) return false;
      if (Math.abs(x - 12.0) < 2.2 + m && Math.abs(z - 295.0) < 9.5 + m) return false;
      if (Math.abs(x - 73.4) < 2.4 + m && Math.abs(z - 297.2) < 9.5 + m) return false;
      return true;
    }

    // ---- 1. Subtle mossy loam ground variation (NO pale circular polka-dots under pines!) ----
    const patchTex = ctx.makeCanvasTex(256, (c, s) => {
      c.clearRect(0, 0, s, s);
      const lobes = [
        [0.48, 0.52, 0.46, 0.34],
        [0.26, 0.42, 0.30, 0.24],
        [0.72, 0.48, 0.32, 0.22],
        [0.44, 0.28, 0.28, 0.18],
        [0.60, 0.72, 0.28, 0.18],
      ];
      for (const [cx, cy, r, a] of lobes) {
        const g = c.createRadialGradient(cx * s, cy * s, r * s * 0.05, cx * s, cy * s, r * s);
        g.addColorStop(0.0, `rgba(60,72,46,${a})`);
        g.addColorStop(0.50, `rgba(54,66,42,${a * 0.45})`);
        g.addColorStop(1.0, 'rgba(50,62,38,0.0)');
        c.fillStyle = g;
        c.beginPath(); c.arc(cx * s, cy * s, r * s, 0, Math.PI * 2); c.fill();
      }
      ctx.applyGrit(c, s, 10, 673);
    }, true, 1, 1);
    if (patchTex) patchTex.wrapS = patchTex.wrapT = THREE.ClampToEdgeWrapping;

    const patchGeo = new THREE.PlaneGeometry(1, 1);
    patchGeo.rotateX(-Math.PI * 0.5);
    const patchMat = new THREE.MeshStandardMaterial({
      map: patchTex, color: 0xffffff, roughness: 0.99, metalness: 0.0,
      transparent: true, opacity: 0.26, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    ctx.materials.push(patchMat);

    const pocketZones = [
      { x0:   -6, x1:  40, z0: 256, z1: 286, nP:  7, nT: 14, nB: 20 },
      { x0:  -54, x1: -22, z0: 263, z1: 284, nP:  5, nT: 10, nB: 16 },
      { x0: -138, x1: -56, z0: 218, z1: 302, nP:  9, nT: 24, nB: 26 },
      { x0: -138, x1: -82, z0: 314, z1: 342, nP:  4, nT: 12, nB: 14 },
      { x0:   88, x1: 148, z0: 218, z1: 306, nP:  9, nT: 24, nB: 26 },
      { x0:   76, x1: 142, z0: 320, z1: 344, nP:  4, nT: 12, nB: 14 },
      { x0:   44, x1:  86, z0: 250, z1: 284, nP:  5, nT: 12, nB: 16 },
      { x0:  -54, x1: -46, z0: 320, z1: 339, nP:  2, nT:  4, nB:  8 },
      { x0:   39, x1:  48, z0: 326, z1: 340, nP:  2, nT:  4, nB:  8 },
      { x0:  -12, x1:  16, z0: 238, z1: 250, nP:  2, nT:  4, nB:  6 },
    ];

    const patchSpots = [];
    for (const pz of pocketZones) {
      let placed = 0;
      for (let t = 0; t < pz.nP * 10 && placed < pz.nP; t++) {
        const x = pz.x0 + rnd() * (pz.x1 - pz.x0);
        const z = pz.z0 + rnd() * (pz.z1 - pz.z0);
        if (!isClear(x, z, 1.5)) continue;
        patchSpots.push({ x, z, sx: 14 + rnd() * 14, sz: 12 + rnd() * 14 });
        placed++;
      }
    }
    if (patchSpots.length) {
      const patchIM = new THREE.InstancedMesh(patchGeo, patchMat, patchSpots.length);
      patchIM.name = 'TOWN_POCKET_GROUND_PATCHES';
      patchIM.receiveShadow = true;
      patchIM.frustumCulled = false;
      for (let i = 0; i < patchSpots.length; i++) {
        const s = patchSpots[i];
        const y = ((typeof heightAt === 'function') ? heightAt(s.x, s.z) : 0) + 0.011;
        dummy.position.set(s.x, y, s.z);
        dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
        dummy.scale.set(s.sx, 1, s.sz);
        dummy.updateMatrix();
        patchIM.setMatrixAt(i, dummy.matrix);
        const v = 0.62 + rnd() * 0.22;
        color.setRGB(0.84 * v, 0.94 * v, 0.72 * v);
        patchIM.setColorAt(i, color);
      }
      patchIM.instanceMatrix.needsUpdate = true;
      if (patchIM.instanceColor) patchIM.instanceColor.needsUpdate = true;
      townGroup.add(patchIM);
    }

    // ---- 2. Varied Pine Clusters (2 InstancedMeshes: trunks + 3-tier canopies) ----
    const trunkGeo = new THREE.CylinderGeometry(0.15, 0.28, 3.8, 7);
    trunkGeo.translate(0, 1.9, 0);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.94, metalness: 0.02, flatShading: true,
    });
    const tierSpecs = [
      { r: 2.30, h: 3.0, y: 3.3 },
      { r: 1.80, h: 2.7, y: 5.1 },
      { r: 1.20, h: 2.3, y: 6.7 },
    ];
    const cPos = [], cNorm = [], cIdx = [];
    for (const ts of tierSpecs) {
      const cg = new THREE.ConeGeometry(ts.r, ts.h, 7, 1);
      cg.translate(0, ts.y, 0);
      const base = cPos.length / 3;
      const p = cg.attributes.position, n = cg.attributes.normal;
      for (let i = 0; i < p.count; i++) {
        cPos.push(p.getX(i), p.getY(i), p.getZ(i));
        cNorm.push(n.getX(i), n.getY(i), n.getZ(i));
      }
      const ix = cg.index.array;
      for (let i = 0; i < ix.length; i++) cIdx.push(base + ix[i]);
      cg.dispose();
    }
    const canopyGeo = new THREE.BufferGeometry();
    canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
    canopyGeo.setAttribute('normal', new THREE.Float32BufferAttribute(cNorm, 3));
    canopyGeo.setIndex(cIdx);
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.88, metalness: 0.0, flatShading: true,
    });
    ctx.materials.push(trunkMat, canopyMat);

    const treeSpots = [];
    for (const pz of pocketZones) {
      let placed = 0;
      for (let t = 0; t < pz.nT * 18 && placed < pz.nT; t++) {
        const x = pz.x0 + rnd() * (pz.x1 - pz.x0);
        const z = pz.z0 + rnd() * (pz.z1 - pz.z0);
        if (!isClear(x, z, 2.6)) continue;
        let tooClose = false;
        for (let k = 0; k < treeSpots.length; k++) {
          const dx = treeSpots[k].x - x, dz = treeSpots[k].z - z;
          if (dx * dx + dz * dz < 4.8 * 4.8) { tooClose = true; break; }
        }
        if (tooClose) continue;
        treeSpots.push({ x, y: (typeof heightAt === 'function') ? heightAt(x, z) : 0, z });
        placed++;
      }
    }
    if (treeSpots.length) {
      if (ctx.tkAnchors && ctx.tkAnchors.townTrees) {
        for (let i = 0; i < treeSpots.length; i++) ctx.tkAnchors.townTrees.push(treeSpots[i]);
      }
      const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);
      const canopyIM = new THREE.InstancedMesh(canopyGeo, canopyMat, treeSpots.length);
      trunkIM.name = 'TOWN_POCKET_PINE_TRUNKS';
      canopyIM.name = 'TOWN_POCKET_PINE_CANOPIES';
      trunkIM.castShadow = trunkIM.receiveShadow = true;
      canopyIM.castShadow = canopyIM.receiveShadow = true;
      trunkIM.frustumCulled = canopyIM.frustumCulled = false;

      for (let i = 0; i < treeSpots.length; i++) {
        const s = treeSpots[i];
        const sc = 0.78 + rnd() * 0.56;
        dummy.position.set(s.x, s.y - 0.12, s.z);
        dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
        dummy.scale.set(sc * (0.88 + rnd() * 0.24), sc, sc * (0.88 + rnd() * 0.24));
        dummy.updateMatrix();
        trunkIM.setMatrixAt(i, dummy.matrix);
        canopyIM.setMatrixAt(i, dummy.matrix);

        const tv = 0.26 + rnd() * 0.10;
        color.setRGB(tv * 1.15, tv * 0.85, tv * 0.62);
        trunkIM.setColorAt(i, color);
        const gv = 0.80 + rnd() * 0.34;
        color.setRGB(0.15 * gv, 0.27 * gv, 0.14 * gv);
        canopyIM.setColorAt(i, color);

        ctx.addColliderBox(s.x, s.y + 1.8 * sc, s.z, 0.30 * sc, 1.8 * sc, 0.30 * sc, 0, true);
      }
      trunkIM.instanceMatrix.needsUpdate = true;
      canopyIM.instanceMatrix.needsUpdate = true;
      if (trunkIM.instanceColor) trunkIM.instanceColor.needsUpdate = true;
      if (canopyIM.instanceColor) canopyIM.instanceColor.needsUpdate = true;
      townGroup.add(trunkIM, canopyIM);
    }

    // ---- 3. Low Woodland Bushes / Shrubs (1 InstancedMesh, parent-anchored near tree trunks & pocket edges) ----
    const bushGeo = new THREE.DodecahedronGeometry(0.68, 1);
    const bp = bushGeo.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const vx = bp.getX(i), vy = bp.getY(i), vz = bp.getZ(i);
      const j = 0.80 + 0.36 * ctx.hash(Math.round(vx * 40) + i * 5, Math.round(vz * 40));
      bp.setXYZ(i, vx * j * 1.18, Math.max(-0.22, vy * j * 0.72), vz * j * 1.18);
    }
    bushGeo.translate(0, 0.38, 0);
    bushGeo.computeVertexNormals();
    const bushMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.92, metalness: 0.0, flatShading: true,
    });
    ctx.materials.push(bushMat);

    const bushSpots = [];
    // Anchor ~half near pocket pine trunks and ~half along pocket edges & riverfront fence corners
    for (let i = 0; i < treeSpots.length; i++) {
      if (rnd() > 0.62) continue;
      const tr = treeSpots[i];
      const ang = rnd() * Math.PI * 2;
      const rad = 1.6 + rnd() * 1.8;
      const bx = tr.x + Math.cos(ang) * rad;
      const bz = tr.z + Math.sin(ang) * rad;
      if (!isClear(bx, bz, 1.2)) continue;
      bushSpots.push({ x: bx, y: (typeof heightAt === 'function') ? heightAt(bx, bz) : 0, z: bz });
    }
    for (const pz of pocketZones) {
      let placed = 0;
      const target = Math.ceil(pz.nB * 0.45);
      for (let t = 0; t < target * 10 && placed < target; t++) {
        const x = pz.x0 + rnd() * (pz.x1 - pz.x0);
        const z = pz.z0 + rnd() * (pz.z1 - pz.z0);
        if (!isClear(x, z, 1.4)) continue;
        bushSpots.push({ x, y: (typeof heightAt === 'function') ? heightAt(x, z) : 0, z });
        placed++;
      }
    }
    // Merge tightly anchored foundation/fence grounding shrubs right into the existing bush InstancedMesh
    if (foundationShrubs && foundationShrubs.length) {
      for (let i = 0; i < foundationShrubs.length; i++) {
        const fs = foundationShrubs[i];
        bushSpots.push({
          x: fs.x,
          y: (typeof heightAt === 'function') ? heightAt(fs.x, fs.z) : 0,
          z: fs.z,
          sc: fs.sc,
        });
      }
    }
    if (bushSpots.length) {
      const bushIM = new THREE.InstancedMesh(bushGeo, bushMat, bushSpots.length);
      bushIM.name = 'TOWN_POCKET_BUSHES';
      bushIM.castShadow = true;
      bushIM.receiveShadow = true;
      bushIM.frustumCulled = false;
      for (let i = 0; i < bushSpots.length; i++) {
        const s = bushSpots[i];
        const sc = s.sc || (0.65 + rnd() * 0.72);
        dummy.position.set(s.x, s.y - 0.04, s.z);
        dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
        dummy.scale.set(sc * (0.9 + rnd() * 0.35), sc * (0.75 + rnd() * 0.35), sc * (0.9 + rnd() * 0.35));
        dummy.updateMatrix();
        bushIM.setMatrixAt(i, dummy.matrix);
        const gv = 0.78 + rnd() * 0.36;
        color.setRGB(0.20 * gv, 0.31 * gv, 0.16 * gv);
        bushIM.setColorAt(i, color);
      }
      bushIM.instanceMatrix.needsUpdate = true;
      if (bushIM.instanceColor) bushIM.instanceColor.needsUpdate = true;
      townGroup.add(bushIM);
    }
  }

  // =========================================================================
  // PUBLIC ENTRYPOINT — called from initSouthRiver() in js/south_river.js
  // =========================================================================
  function buildSouthTown(root, sharedMats, ctx) {
    if (!root || !sharedMats || !ctx || typeof THREE === 'undefined') return null;
    const townGroup = new THREE.Group();
    townGroup.name = 'SOUTH_RIVER_TOWN_BUILDINGS_ROOT';

    const townMats = _buildTownMaterials(sharedMats, ctx);
    const merger = _createBucketMerger(townMats);
    const signGroup = new THREE.Group();
    signGroup.name = 'SOUTH_TOWN_SIGNS';

    const popResult = _populateParcels(townGroup, merger, signGroup, ctx);
    const summary = popResult.summary || [];
    const batchDrawCalls = merger.finalize(townGroup, 'SOUTH_TOWN_BATCH_');
    townGroup.add(signGroup);

    _buildStreetLife(townGroup, townMats, sharedMats, ctx);
    _buildPocketFoliage(townGroup, ctx, popResult.foundationShrubs || []);

    townGroup.userData.summary = summary;
    townGroup.userData.batchDrawCalls = batchDrawCalls;
    root.add(townGroup);
    return townGroup;
  }

  global.buildSouthTown = buildSouthTown;
  if (typeof globalThis !== 'undefined') {
    globalThis.buildSouthTown = buildSouthTown;
  }
})(typeof window !== 'undefined' ? window : globalThis);
