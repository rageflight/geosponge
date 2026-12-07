/* GeoSponge 张力地球：没有 WebGL 时的保底渲染（Canvas 2D）
 *
 * 做法：用一个「假地球」对象顶替 globe.gl，只实现 app.js 用到的那部分接口
 * （pointOfView、controls、camera、polygon*、rings*、htmlElements* 等）。
 * 因素网的模拟、冲击飞行、传导演示全部照旧在 app.js 里跑，这里每帧只读它们算好的数组，
 * 用 three.js 的相机做投影（纯数学，不需要 WebGL），再用 Canvas 2D 画出来。
 * 画面比 3D 版简化：管子画成带亮芯的弧线，节点画成发光圆点。
 */
(function () {
  const THREE = window.THREE;
  const R = 100;
  const D2R = Math.PI / 180;
  const unit = (lat, lng) => {
    const phi = (90 - lat) * D2R, th = (90 - lng) * D2R;
    return [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
  // three.js 内部颜色是线性空间，画到 Canvas 前转回 sRGB
  const lin2s = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  const hex2 = (v) => Math.round(clamp(lin2s(v), 0, 1) * 15).toString(16);

  function FlatGlobe(el) {
    this.el = el;
    this.cv = document.createElement("canvas");
    this.cv.className = "flat-canvas";
    el.appendChild(this.cv);
    this.ctx = this.cv.getContext("2d");
    this.overlay = document.createElement("div");
    this.overlay.className = "flat-overlay";
    el.appendChild(this.overlay);
    this.ptip = document.createElement("div");
    this.ptip.className = "tooltip"; this.ptip.hidden = true;
    document.body.appendChild(this.ptip);
    this.cam = new THREE.PerspectiveCamera(50, 1, 1, 5000);
    this.pov = { lat: 20, lng: 0, altitude: 2.5 };
    this.tween = null;
    this.opts = { polygonsData: [], polygonCapColor: () => "#1c2836", polygonStrokeColor: () => "rgba(150,180,210,0.22)",
      polygonLabel: () => "", onPolygonClick: null, ringsData: [], ringLat: (d) => d.lat, ringLng: (d) => d.lng,
      ringColor: () => () => "#fff", ringMaxRadius: () => 3, ringPropagationSpeed: 1, ringRepeatPeriod: 1000,
      htmlElementsData: [], htmlLat: (d) => d.lat, htmlLng: (d) => d.lng, htmlAltitude: 0, htmlElement: null };
    this.htmlDirty = true; this.html = [];
    const self = this;
    this.ctl = { autoRotate: false, autoRotateSpeed: 0.22, minDistance: R * 1.06, maxDistance: R * 6, _l: [],
      addEventListener(type, fn) { if (type === "start") this._l.push(fn); } };
    this.scn = { add() {} };
    this.mat = {};
    this.size(innerWidth, innerHeight);
    this.bindInput();
    // 链式设置：和 globe.gl 一样，传参就设置并返回自己，不传就读
    ["backgroundColor", "showAtmosphere", "atmosphereColor", "atmosphereAltitude", "polygonAltitude", "polygonSideColor",
      "polygonsTransitionDuration", "polygonsData", "polygonCapColor", "polygonStrokeColor", "polygonLabel", "onPolygonClick",
      "ringsData", "ringLat", "ringLng", "ringAltitude", "ringColor", "ringMaxRadius", "ringPropagationSpeed", "ringRepeatPeriod",
      "htmlElementsData", "htmlLat", "htmlLng", "htmlAltitude", "htmlElement"].forEach((k) => {
      self[k] = function (v) {
        if (!arguments.length) return self.opts[k];
        self.opts[k] = v;
        if (k === "polygonsData") self.prepPolys();
        if (k === "ringsData") self.ringT0 = performance.now();
        if (k.startsWith("html")) self.htmlDirty = true;
        return self;
      };
    });
  }
  const G = FlatGlobe.prototype;
  G.controls = function () { return this.ctl; };
  G.camera = function () { return this.cam; };
  G.scene = function () { return this.scn; };
  G.globeMaterial = function () { return this.mat; };
  G.width = function (w) { this.size(w, this.H); return this; };
  G.height = function (h) { this.size(this.W, h); return this; };
  G.size = function (w, h) {
    this.W = w; this.H = h;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cv.width = Math.round(w * this.dpr); this.cv.height = Math.round(h * this.dpr);
    this.cv.style.width = w + "px"; this.cv.style.height = h + "px";
    this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
    this.updateCam();
  };
  G.pointOfView = function (p, ms) {
    if (!p) return { ...this.pov };
    const to = { lat: p.lat ?? this.pov.lat, lng: p.lng ?? this.pov.lng, altitude: p.altitude ?? this.pov.altitude };
    let dl = ((to.lng - this.pov.lng + 540) % 360) - 180;
    to.lng = this.pov.lng + dl;
    if (!ms) { this.pov = to; this.tween = null; this.updateCam(); }
    else this.tween = { from: { ...this.pov }, to, t0: performance.now(), ms };
    return this;
  };
  G.updateCam = function () {
    const p = this.pov;
    p.lat = clamp(p.lat, -85, 85);
    p.altitude = clamp(p.altitude, this.ctl.minDistance / R - 1, this.ctl.maxDistance / R - 1);
    const u = unit(p.lat, p.lng), d = R * (1 + p.altitude);
    this.cam.position.set(u[0] * d, u[1] * d, u[2] * d);
    this.cam.up.set(0, 1, 0);
    this.cam.lookAt(0, 0, 0);
    this.cam.updateMatrixWorld();
    const m = new THREE.Matrix4().multiplyMatrices(this.cam.projectionMatrix, this.cam.matrixWorldInverse);
    this.M = m.elements;
    this.C = [this.cam.position.x, this.cam.position.y, this.cam.position.z];
    this.dist = d;
  };
  // 投影：返回屏幕 x、y 和深度 w
  G.proj = function (x, y, z, out) {
    const m = this.M;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    out[0] = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * this.W;
    out[1] = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * this.H;
    out[2] = w;
    return out;
  };
  // 点是否在地球正面（没被球体挡住）
  G.front = function (x, y, z, slack) {
    const C = this.C, r = Math.sqrt(x * x + y * y + z * z) || 1;
    return (x * C[0] + y * C[1] + z * C[2]) / (r * this.dist) > (R / this.dist) * (R / r) - (slack || 0);
  };

  G.prepPolys = function () {
    this.polys = (this.opts.polygonsData || []).map((f) => {
      const g = f.geometry, rings = [];
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      let minx = 999, maxx = -999, miny = 999, maxy = -999;
      for (const poly of polys) poly.forEach((ring, ri) => {
        const a = new Float32Array(ring.length * 3);
        ring.forEach(([lng, lat], k) => {
          a.set(unit(lat, lng), k * 3);
          if (ri === 0) { minx = Math.min(minx, lng); maxx = Math.max(maxx, lng); miny = Math.min(miny, lat); maxy = Math.max(maxy, lat); }
        });
        rings.push({ a, ll: ring, outer: ri === 0 });
      });
      return { f, rings, bb: [minx, miny, maxx, maxy] };
    });
  };

  // ---------------------------------------------------------------- 交互
  G.bindInput = function () {
    const cv = this.cv, ptrs = new Map();
    let drag = null, pinch = null;
    cv.style.touchAction = "none";
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      this.tween = null;
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), alt: this.pov.altitude }; drag = null;
      } else drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, moved: false };
    });
    cv.addEventListener("pointermove", (e) => {
      if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinch && ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.pov.altitude = pinch.alt * pinch.d / Math.max(10, d); this.updateCam();
        return;
      }
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 4) { drag.moved = true; this.ctl._l.forEach((f) => f()); }
        if (drag.moved) {
          const k = 0.18 * Math.max(0.15, this.pov.altitude);
          this.pov.lng -= dx * k; this.pov.lat += dy * k; this.updateCam();
        }
        drag.x = e.clientX; drag.y = e.clientY;
        return;
      }
      this.hoverPoly(e.clientX, e.clientY);
    });
    const up = (e) => {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (drag && !drag.moved && e.type === "pointerup") this.clickAt(e.clientX, e.clientY);
      drag = null;
    };
    cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
    cv.addEventListener("pointerleave", () => { this.ptip.hidden = true; });
    cv.addEventListener("wheel", (e) => {
      e.preventDefault(); this.tween = null;
      this.ctl._l.forEach((f) => f());
      this.pov.altitude *= Math.exp(e.deltaY * 0.0012); this.updateCam();
    }, { passive: false });
  };
  G.latLngAt = function (mx, my) {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(mx / this.W * 2 - 1, 1 - my / this.H * 2), this.cam);
    const hit = rc.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), R), new THREE.Vector3());
    if (!hit) return null;
    return { lat: Math.asin(clamp(hit.y / R, -1, 1)) / D2R, lng: Math.atan2(hit.x, hit.z) / D2R };
  };
  const inRing = (ring, x, y) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  G.polyAt = function (mx, my) {
    const ll = this.latLngAt(mx, my);
    if (!ll || !this.polys) return null;
    for (const p of this.polys) {
      const [x0, y0, x1, y1] = p.bb;
      if (ll.lat < y0 || ll.lat > y1 || ll.lng < x0 || ll.lng > x1) continue;
      let inside = false;
      for (const r of p.rings) if (inRing(r.ll, ll.lng, ll.lat)) inside = r.outer ? true : false;
      if (inside) return p.f;
    }
    return null;
  };
  G.netHit = function (mx, my) {
    const app = window.GeoSponge;
    if (!app || !app.hit) return false;
    return app.hit(mx, my);
  };
  G.hoverPoly = function (mx, my) {
    if (this.netHit(mx, my)) { this.ptip.hidden = true; return; }
    const f = this.polyAt(mx, my);
    const html = f ? this.opts.polygonLabel(f) : "";
    if (!html) { this.ptip.hidden = true; return; }
    this.ptip.innerHTML = html; this.ptip.hidden = false;
    this.ptip.style.left = Math.min(innerWidth - this.ptip.offsetWidth - 8, mx + 14) + "px";
    this.ptip.style.top = Math.min(innerHeight - this.ptip.offsetHeight - 8, my + 14) + "px";
  };
  G.clickAt = function (mx, my) {
    if (this.netHit(mx, my)) return;
    const f = this.polyAt(mx, my);
    if (f && this.opts.onPolygonClick) this.opts.onPolygonClick(f);
  };

  // ---------------------------------------------------------------- 绘制
  G.render = function (net, S) {
    const now = performance.now(), t = now / 1000;
    if (this.tween) {
      const tw = this.tween, k = clamp((now - tw.t0) / tw.ms, 0, 1), e = ease(k);
      for (const key of ["lat", "lng", "altitude"]) this.pov[key] = tw.from[key] + (tw.to[key] - tw.from[key]) * e;
      if (k >= 1) this.tween = null;
    } else if (this.ctl.autoRotate) {
      this.lastRot = this.lastRot || now;
      this.pov.lng += 1.3 * this.ctl.autoRotateSpeed / 0.22 * Math.min(0.05, (now - this.lastRot) / 1000) * 1.0;
    }
    this.lastRot = now;
    this.pov.lng = ((this.pov.lng + 540) % 360) - 180;
    this.updateCam();

    const ctx = this.ctx, W = this.W, H = this.H, f = this.cam.projectionMatrix.elements[5];
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
    ctx.fillStyle = "#05080d"; ctx.fillRect(0, 0, W, H);
    const o = this.proj(0, 0, 0, [0, 0, 0]);
    const rad = Math.tan(Math.asin(R / this.dist)) * f * H / 2;
    this.disc = [o[0], o[1], rad];
    // 大气光晕 + 地球本体
    const g1 = ctx.createRadialGradient(o[0], o[1], rad * 0.98, o[0], o[1], rad * 1.22);
    g1.addColorStop(0, "rgba(59,110,168,0.45)"); g1.addColorStop(1, "rgba(59,110,168,0)");
    ctx.fillStyle = g1; ctx.beginPath(); ctx.arc(o[0], o[1], rad * 1.22, 0, Math.PI * 2); ctx.fill();
    const g2 = ctx.createRadialGradient(o[0] - rad * 0.3, o[1] - rad * 0.35, rad * 0.1, o[0], o[1], rad);
    g2.addColorStop(0, "#102236"); g2.addColorStop(1, "#060d17");
    ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(o[0], o[1], rad, 0, Math.PI * 2); ctx.fill();

    this.drawPolys(ctx);
    if (net && net.E && net.tubeSets) { this.drawEdges(ctx, net, t, f); this.drawNodes(ctx, net, f); }
    this.drawEvents(ctx, S, f, now);
    this.drawHtml();
  };

  G.drawPolys = function (ctx) {
    if (!this.polys) return;
    const out = [0, 0, 0], C = this.C, dist = this.dist, h = R * R / dist, rr = Math.sqrt(Math.max(0, R * R - h * h));
    const cx = C[0] / dist, cy = C[1] / dist, cz = C[2] / dist;
    const capFn = this.opts.polygonCapColor, strokeFn = this.opts.polygonStrokeColor;
    const r0 = R * 1.004;
    for (const p of this.polys) {
      const fill = capFn(p.f);
      const path = new Path2D();
      let any = false;
      for (const ring of p.rings) {
        const a = ring.a, n = a.length / 3;
        let vis = 0, started = false;
        for (let k = 0; k < n; k++) {
          let x = a[k * 3], y = a[k * 3 + 1], z = a[k * 3 + 2];
          const d = x * cx + y * cy + z * cz;
          if (d * r0 > h) vis++;
          else {   // 背面的点压到地平圈上，这样国家在边缘处被整齐地切开
            let px = x - d * cx, py = y - d * cy, pz = z - d * cz;
            const pl = Math.hypot(px, py, pz) || 1;
            x = (px / pl * rr + cx * h) / r0; y = (py / pl * rr + cy * h) / r0; z = (pz / pl * rr + cz * h) / r0;
          }
          this.proj(x * r0, y * r0, z * r0, out);
          if (!started) { path.moveTo(out[0], out[1]); started = true; } else path.lineTo(out[0], out[1]);
        }
        if (vis) { any = true; path.closePath(); }
      }
      if (!any) continue;
      ctx.fillStyle = fill; ctx.fill(path, "evenodd");
      ctx.strokeStyle = strokeFn(p.f); ctx.lineWidth = 0.6; ctx.stroke(path);
    }
  };

  G.drawEdges = function (ctx, net, t, f) {
    const P = net.P, H = this.H;
    const A = [0, 0, 0], B = [0, 0, 0], M = [0, 0, 0];
    const buckets = new Map(), heads = [];
    for (const e of net.E) {
      const ts = net.tubeSets[e.mesh], k = e.inst;
      const wid = ts.iWidth[k], al = ts.iAlpha[k];
      if (!(wid > 0) || al < 0.02) continue;
      const i = e.i * 3, j = e.j * 3;
      const ax = P[i], ay = P[i + 1], az = P[i + 2], bx = P[j], by = P[j + 1], bz = P[j + 2];
      if (!this.front(ax, ay, az, 0.01) || !this.front(bx, by, bz, 0.01)) continue;
      const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2, ml = Math.hypot(mx, my, mz) || 1;
      const len = Math.hypot(bx - ax, by - ay, bz - az);
      const lift = Math.min(0.22 * R, ts.iLift[k] * len);
      const mr = (Math.hypot(ax, ay, az) + Math.hypot(bx, by, bz)) / 2 + lift;
      this.proj(ax, ay, az, A); this.proj(bx, by, bz, B); this.proj(mx / ml * mr, my / ml * mr, mz / ml * mr, M);
      if (A[2] <= 0 || B[2] <= 0) continue;
      const sl = Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]);
      const pulse = ts.iPulse[k];
      if (sl < 1.5 && pulse < 0.5) continue;
      let px = wid * 0.85 * f * H * 0.5 / M[2];
      const fade = clamp(px / 0.9, 0, 1);
      px = clamp(px, 0.7, 9);
      const alpha = Math.min(1, al * (0.35 + 0.65 * fade));
      const cx = 2 * M[0] - (A[0] + B[0]) / 2, cy = 2 * M[1] - (A[1] + B[1]) / 2;
      const r = ts.iColor[k * 3], g = ts.iColor[k * 3 + 1], b = ts.iColor[k * 3 + 2];
      const key = "#" + hex2(r) + hex2(g) + hex2(b) + "|" + Math.round(alpha * 10) + "|" + Math.round(px * 2);
      let bk = buckets.get(key);
      if (!bk) { bk = { col: "#" + hex2(r) + hex2(g) + hex2(b), a: Math.round(alpha * 10) / 10, w: Math.round(px * 2) / 2, path: new Path2D(), r, g, b }; buckets.set(key, bk); }
      bk.path.moveTo(A[0], A[1]); bk.path.quadraticCurveTo(cx, cy, B[0], B[1]);
      if (pulse > 0.3 && alpha > 0.15) heads.push([A[0], A[1], cx, cy, B[0], B[1], ((ts.iPhase[k] + t * (0.25 + 0.35 * pulse)) % 1 + 1) % 1, px, r, g, b, alpha * pulse]);
    }
    ctx.lineCap = "round";
    const list = [...buckets.values()].sort((x, y) => x.w * x.a - y.w * y.a);
    for (const bk of list) {
      if (bk.a <= 0) continue;
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = bk.a * 0.85; ctx.strokeStyle = bk.col; ctx.lineWidth = bk.w; ctx.stroke(bk.path);
      if (bk.w >= 2) {   // 管子的亮芯，让粗管有立体感
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = bk.a * 0.35; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = Math.max(0.6, bk.w * 0.28); ctx.stroke(bk.path);
      }
    }
    // 冲击的光头：沿弧线移动的亮点和一小段拖尾
    ctx.globalCompositeOperation = "lighter";
    const bz = (a, c, b, s) => (1 - s) * (1 - s) * a + 2 * (1 - s) * s * c + s * s * b;
    if (heads.length > 2500) heads.sort((x, y) => y[11] - x[11]).length = 2500;
    for (const hd of heads) {
      const [ax, ay, cx, cy, bx, by, s, px, r, g, b, a] = hd;
      const x = bz(ax, cx, bx, s), y = bz(ay, cy, by, s);
      const s0 = Math.max(0, s - 0.12), x0 = bz(ax, cx, bx, s0), y0 = bz(ay, cy, by, s0);
      const col = `rgb(${Math.round(160 + 95 * lin2s(r))},${Math.round(160 + 95 * lin2s(g))},${Math.round(160 + 95 * lin2s(b))})`;
      ctx.globalAlpha = Math.min(1, a * 0.9); ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, px * 0.9);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x, y); ctx.stroke();
      ctx.globalAlpha = Math.min(1, a); ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(x, y, Math.max(1.2, px * 0.75), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  };

  G.drawNodes = function (ctx, net, f) {
    const P = net.P, out = [0, 0, 0], uScale = this.H * 0.5 * f * 0.06;
    const buckets = new Map();
    for (let i = 0; i < net.N; i++) {
      const a = net.pAlpha[i];
      if (!(a > 0.02)) continue;
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      if (!this.front(x, y, z, 0)) continue;
      this.proj(x, y, z, out);
      if (out[0] < -20 || out[0] > this.W + 20 || out[1] < -20 || out[1] > this.H + 20) continue;
      const d = clamp(net.pSize[i] * uScale / out[2], 1, 22);
      const c = net.pColor;
      const key = "#" + hex2(c[i * 3]) + hex2(c[i * 3 + 1]) + hex2(c[i * 3 + 2]) + "|" + Math.round(a * 8);
      let bk = buckets.get(key);
      if (!bk) { bk = { col: key.split("|")[0], a: Math.round(a * 8) / 8, halo: new Path2D(), core: new Path2D() }; buckets.set(key, bk); }
      const rr = d / 2;
      bk.halo.moveTo(out[0] + rr, out[1]); bk.halo.arc(out[0], out[1], rr, 0, Math.PI * 2);
      bk.core.moveTo(out[0] + rr * 0.45, out[1]); bk.core.arc(out[0], out[1], rr * 0.45, 0, Math.PI * 2);
    }
    ctx.globalCompositeOperation = "lighter";
    for (const bk of buckets.values()) {
      ctx.fillStyle = bk.col;
      ctx.globalAlpha = bk.a * 0.35; ctx.fill(bk.halo);
      ctx.globalAlpha = Math.min(1, bk.a * 1.1); ctx.fill(bk.core);
    }
    ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  };

  G.drawEvents = function (ctx, S, f, now) {
    const app = window.GeoSponge, ev = app && app.events && app.events();
    const out = [0, 0, 0], H = this.H;
    ctx.globalCompositeOperation = "lighter";
    if (ev && ev.points && ev.points.visible && ev.evs) {
      const sz = ev.points.geometry.attributes.aSize, col = ev.points.geometry.attributes.aColor, uScale = H * 0.5 * f * 0.06 * 0.8;
      ev.evs.forEach((e, k) => {
        const v = unit(e.lat, e.lon), r = R * 1.006;
        if (!this.front(v[0] * r, v[1] * r, v[2] * r, 0)) return;
        this.proj(v[0] * r, v[1] * r, v[2] * r, out);
        const d = clamp(sz.array[k] * uScale / out[2], 1.5, 22);
        ctx.fillStyle = `rgb(${lin2s(col.array[k * 3]) * 255 | 0},${lin2s(col.array[k * 3 + 1]) * 255 | 0},${lin2s(col.array[k * 3 + 2]) * 255 | 0})`;
        ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.arc(out[0], out[1], d / 2, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 0.95; ctx.beginPath(); ctx.arc(out[0], out[1], d / 5, 0, Math.PI * 2); ctx.fill();
      });
    }
    // 涟漪
    const o = this.opts, rings = o.ringsData || [];
    const period = (typeof o.ringRepeatPeriod === "function" ? 1800 : o.ringRepeatPeriod) || 1800;
    const speed = (typeof o.ringPropagationSpeed === "function" ? 1.2 : o.ringPropagationSpeed) || 1;
    ctx.lineWidth = 1.2;
    for (const d of rings) {
      const lat = o.ringLat(d), lng = o.ringLng(d), maxR = o.ringMaxRadius(d);
      const v = unit(lat, lng), r = R * 1.007;
      if (!this.front(v[0] * r, v[1] * r, v[2] * r, 0)) continue;
      this.proj(v[0] * r, v[1] * r, v[2] * r, out);
      const colFn = o.ringColor(d), col = typeof colFn === "function" ? colFn(0) : colFn;
      const life = maxR / speed * 1000;
      for (let start = -life; start < 0; start += period) {
        const age = ((now - (this.ringT0 || 0)) % period) - start;
        if (age < 0 || age > life) continue;
        const deg = age / 1000 * speed, px = deg * D2R * R * f * H * 0.5 / out[2];
        ctx.strokeStyle = col; ctx.globalAlpha = 0.8 * (1 - age / life);
        ctx.beginPath(); ctx.arc(out[0], out[1], px, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  };

  G.drawHtml = function () {
    const o = this.opts;
    if (this.htmlDirty) {
      this.overlay.innerHTML = "";
      this.html = (o.htmlElementsData || []).map((d) => {
        const el = o.htmlElement ? o.htmlElement(d) : document.createElement("div");
        el.style.position = "absolute";
        this.overlay.appendChild(el);
        return { d, el };
      });
      this.htmlDirty = false;
    }
    const out = [0, 0, 0];
    for (const h of this.html) {
      const v = unit(o.htmlLat(h.d), o.htmlLng(h.d)), r = R * 1.012;
      const vis = this.front(v[0] * r, v[1] * r, v[2] * r, 0);
      h.el.style.display = vis ? "" : "none";
      if (!vis) continue;
      this.proj(v[0] * r, v[1] * r, v[2] * r, out);
      h.el.style.left = out[0] + "px"; h.el.style.top = out[1] + "px";
    }
  };

  window.FlatGlobe = FlatGlobe;
})();
