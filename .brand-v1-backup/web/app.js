/* ==========================================================================
   Zabra Landing Page — Subtle Atmospheric Emerald Ribbon Field & Navigation
   ========================================================================== */

(() => {
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // --- Sticky Header ---
  const header = document.getElementById("siteHeader");
  const syncHeader = () => header?.classList.toggle("scrolled", window.scrollY > 20);
  window.addEventListener("scroll", syncHeader, { passive: true });
  syncHeader();

  // --- Mobile Drawer ---
  const navToggle = document.getElementById("navToggle");
  const mobileNav = document.getElementById("mobileNav");
  navToggle?.addEventListener("click", () => {
    const open = mobileNav.classList.toggle("open");
    navToggle.setAttribute("aria-expanded", String(open));
  });
  mobileNav?.querySelectorAll("a").forEach((a) =>
    a.addEventListener("click", () => {
      mobileNav.classList.remove("open");
      navToggle?.setAttribute("aria-expanded", "false");
    })
  );

  // --- Smooth Scroll Reveal ---
  const reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !prefersReducedMotion) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("visible");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add("visible"));
  }

  // --- Atmospheric Emerald Light-Wave Canvas (Hero) ---
  const canvas = document.getElementById("emeraldField");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");

  let w = 0;
  let h = 0;
  let dpr = 1;
  let rafId = null;

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = rect.width;
    h = rect.height;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function render(t) {
    ctx.clearRect(0, 0, w, h);

    // Sculptural flowing emerald meridian ribbons sweeping across the right/center canvas
    const ribbonCount = 16;
    const baseCenterY = h * 0.52;
    const startX = w * 0.24;
    const spanX = w * 0.88;

    for (let i = 0; i < ribbonCount; i++) {
      const ratio = i / (ribbonCount - 1);
      const phase = t * 0.32 + ratio * 2.2;
      const spread = (ratio - 0.5) * Math.min(h * 0.62, 420);

      ctx.beginPath();
      const steps = 48;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = startX + u * spanX;
        const wave1 = Math.sin(u * 3.4 - phase) * (36 + ratio * 28);
        const wave2 = Math.cos(u * 1.9 + phase * 0.7) * 24;
        const lift = -u * h * 0.16;
        const y = baseCenterY + spread * (0.65 + u * 0.45) + wave1 + wave2 + lift;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      const grad = ctx.createLinearGradient(startX, 0, startX + spanX, 0);
      const peakAlpha = 0.06 + (1 - Math.abs(ratio - 0.5) * 1.8) * 0.22;
      grad.addColorStop(0, "rgba(52, 211, 153, 0)");
      grad.addColorStop(0.35, `rgba(23, 105, 78, ${(peakAlpha * 1.25).toFixed(3)})`);
      grad.addColorStop(0.68, `rgba(110, 231, 183, ${peakAlpha.toFixed(3)})`);
      grad.addColorStop(1, "rgba(52, 211, 153, 0)");

      ctx.strokeStyle = grad;
      ctx.lineWidth = ratio > 0.4 && ratio < 0.6 ? 1.5 : 0.9;
      ctx.stroke();
    }

    if (!prefersReducedMotion) {
      rafId = requestAnimationFrame((ms) => render(ms * 0.001));
    }
  }

  resize();
  render(0);

  window.addEventListener("resize", () => {
    resize();
    if (prefersReducedMotion) render(0);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    } else if (!document.hidden && !prefersReducedMotion && !rafId) {
      rafId = requestAnimationFrame((ms) => render(ms * 0.001));
    }
  });
})();
