/* Zabra marketing pages: navigation, hero stripes, viewing-key demo, lattice demo. */
(() => {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const $ = (id) => document.getElementById(id);

  // --- Navigation ---
  const toggle = $("navToggle");
  const nav = $("siteNav");
  const setNav = (open) => {
    nav.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Close" : "Menu";
  };
  toggle?.addEventListener("click", () => setNav(!nav.classList.contains("open")));
  nav?.addEventListener("click", (e) => e.target.closest("a") && setNav(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && nav?.classList.contains("open")) { setNav(false); toggle.focus(); }
  });

  // --- Viewing keys: each key opens only the fields in its scope ---
  const NOTES = {
    public: "Without a key, the ledger shows that a record exists and nothing about it. Example invoice.",
    auditor: "A key scoped to the 2026 tax audit opens the parties and the amounts. Commercial terms stay sealed. Example invoice.",
    party: "The counterparty’s key opens the full invoice. Revoking records that access ended and stops future serving, though a copy already opened can be kept. Example invoice.",
  };
  const keys = $("keys");
  const showAs = (who) => {
    $("invoice").querySelectorAll("dd").forEach((dd) => {
      const open = dd.dataset.for.split(" ").includes(who);
      dd.classList.toggle("open", open);
      if (open) dd.removeAttribute("aria-label");
      else dd.setAttribute("aria-label", "Sealed");
    });
    $("keyNote").textContent = NOTES[who];
  };
  keys?.addEventListener("change", (e) => showAs(e.target.value));
  if (keys) showAs(keys.querySelector(":checked").value);

  // --- Lattice: the nearest lattice point to the pointer ---
  const lattice = $("lattice");
  if (lattice) {
    const NS = "http://www.w3.org/2000/svg";
    const add = (tag, attrs) => {
      const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      return lattice.appendChild(el);
    };
    const points = [];
    for (let i = -14; i <= 24; i++) {
      for (let j = -6; j <= 12; j++) {
        const x = 20 + i * 66 + j * 29;
        const y = 24 + j * 60 - i * 13;
        if (x > 8 && x < 632 && y > 8 && y < 432) points.push([x, y]);
      }
    }
    for (const [x, y] of points) add("circle", { cx: x, cy: y, r: 7, fill: "#8CCB9B" });
    const line = add("line", { stroke: "#fff", "stroke-width": 4 });
    const near = add("circle", { r: 13, fill: "#fff" });
    const free = add("circle", { r: 8, fill: "#00431F", stroke: "#fff", "stroke-width": 4 });
    const place = (x, y) => {
      let best = points[0];
      let d = Infinity;
      for (const p of points) {
        const q = (p[0] - x) ** 2 + (p[1] - y) ** 2;
        if (q < d) { d = q; best = p; }
      }
      line.setAttribute("x1", x); line.setAttribute("y1", y);
      line.setAttribute("x2", best[0]); line.setAttribute("y2", best[1]);
      near.setAttribute("cx", best[0]); near.setAttribute("cy", best[1]);
      free.setAttribute("cx", x); free.setAttribute("cy", y);
    };
    place(329, 237);
    lattice.addEventListener("pointermove", (e) => {
      const r = lattice.getBoundingClientRect();
      place(((e.clientX - r.left) / r.width) * 640, ((e.clientY - r.top) / r.height) * 440);
    });
  }

  // --- Hero: a field of stripes with the Zabra mark hidden in it ---
  // The mark is never drawn. Stripes simply invert inside its outline.
  const host = $("heroField");
  if (!host) return;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl || !gl.getExtension("OES_standard_derivatives")) return; // the SVG fallback stays

  const FRAG = `
    #extension GL_OES_standard_derivatives : enable
    precision highp float;
    uniform vec2 size; uniform float t; uniform vec3 ptr; uniform vec4 mark; uniform vec2 fade; uniform sampler2D tex;
    float vortex(vec2 p, vec2 c, float s) { return s * atan(p.y - c.y, p.x - c.x); }
    void main() {
      vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size.y;
      p.x -= mark.x;
      vec2 d = p - ptr.xy;
      vec2 q = p - d * ptr.z * 0.55 * exp(-dot(d, d) * 16.0);
      float x = q.x + 1.33, y = q.y;
      float a = 36.0 * (x * 0.42 + y * 0.9) + 1.5 * sin(x * 2.1 + y * 1.3 + t * 0.31) + 1.1 * sin(y * 3.1 - x * 1.7 - t * 0.23);
      vec2 r = vec2(x, y);
      a += vortex(r, vec2(0.95, 0.2), 1.0) + vortex(r, vec2(1.45, 0.75), -1.0)
         + vortex(r, vec2(0.75, 0.8), 1.0) + vortex(r, vec2(1.25, 0.42), -1.0);
      float v = sin(a - t * 0.35) + 0.32 * sin(x * 2.7 - y * 2.2);
      v -= 1.5 * (1.0 - smoothstep(fade.x, fade.y, p.x));
      float m = texture2D(tex, (p - vec2(0.0, mark.y)) / mark.z + 0.5).a;
      v = v * (1.0 - 2.0 * m);
      float w = max(fwidth(v), 0.0001);
      gl_FragColor = vec4(smoothstep(-0.7 * w, 0.7 * w, v));
    }`;
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(prog, 0, "p");
  gl.vertexAttribPointer(gl.getAttribLocation(prog, "p"), 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ["size", "t", "ptr", "mark", "fade"]) U[n] = gl.getUniformLocation(prog, n);

  const art = document.createElement("canvas");
  art.width = art.height = 1024;
  const g = art.getContext("2d");
  g.scale(16, 16);
  g.fill(new Path2D("M4 4H60V60H4ZM4 17.5C20 19.5 38 19.5 54 14.5C42 25 24 31.5 4 36ZM60 46.5C44 44.5 26 44.5 10 49.5C22 39 40 32.5 60 28Z"), "evenodd");
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const ptr = { x: 0, y: 0.5, k: 0, tx: 0, ty: 0.5, tk: 0 };
  let markX = 0;
  let raf = 0;
  let seen = true;

  function resize() {
    const r = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const aspect = r.width / r.height;
    const phone = window.innerWidth <= 700;
    // Centre of the mark, its size, and where stripes taper away, all in units of field height.
    markX = phone ? aspect * 0.5 : aspect * 0.78;
    const span = phone ? 0.95 : Math.min(0.74, aspect * 0.42);
    gl.uniform2f(U.size, canvas.width, canvas.height);
    gl.uniform4f(U.mark, markX, 0.5, span, 0);
    if (phone) gl.uniform2f(U.fade, -9, -8);
    else {
      // Stripes never start left of the headline, so the type always sits on solid green.
      const edge = (document.querySelector(".hero h1").getBoundingClientRect().right - r.left) / r.height;
      gl.uniform2f(U.fade, edge - markX, edge + 0.3 - markX);
    }
    draw(performance.now());
  }

  function draw(ms) {
    ptr.x += (ptr.tx - ptr.x) * 0.09;
    ptr.y += (ptr.ty - ptr.y) * 0.09;
    ptr.k += (ptr.tk - ptr.k) * 0.06;
    gl.uniform1f(U.t, still.matches ? 0 : ms * 0.001);
    gl.uniform3f(U.ptr, ptr.x, ptr.y, ptr.k);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function loop(ms) {
    draw(ms);
    raf = seen && !document.hidden && !still.matches ? requestAnimationFrame(loop) : 0;
  }
  const wake = () => { if (!raf) raf = requestAnimationFrame(loop); };

  host.parentElement.addEventListener("pointermove", (e) => {
    if (still.matches) return;
    const r = host.getBoundingClientRect();
    ptr.tx = (e.clientX - r.left) / r.height - markX;
    ptr.ty = (e.clientY - r.top) / r.height;
    ptr.tk = 1;
  });
  host.parentElement.addEventListener("pointerleave", () => { ptr.tk = 0; });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) wake(); }).observe(host);
  document.addEventListener("visibilitychange", wake);
  still.addEventListener("change", wake);
  new ResizeObserver(resize).observe(host);
  document.fonts?.ready.then(resize);

  host.classList.add("live");
  host.appendChild(canvas);
  resize();
  wake();
})();
