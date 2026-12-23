(function installPressure() {
  // Text links, menus and rows keep their normal hover and selection feedback.
  const targets = ".glass-button,.popover-close,.switch,.theme-choice,.vendor-group,.upload-zone";
  const reduced = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
  const contact = document.getElementById("gelContact");
  const front = document.getElementById("gelFront");
  const dent = document.getElementById("gelDent");
  const ripple = document.getElementById("gelRipple");
  let active = null, frame = 0;

  // Red and green encode X/Y refraction. All surfaces share the same maps.
  function displacement(image, field) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(128, 128);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const x = ((i / 4) % 128 - 63.5) / 64;
      const y = (Math.floor(i / 512) - 63.5) / 64;
      const [dx, dy] = field(x, y);
      pixels.data[i] = 128 + 126 * dx;
      pixels.data[i + 1] = 128 + 126 * dy;
      pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    image.setAttribute("href", canvas.toDataURL());
  }
  // A rounded bevel bends the backdrop toward the inside, never the label.
  displacement(document.getElementById("glassNormals"), (x, y) => {
    const nx = Math.max(0, Math.abs(x) * 3 - 2.5);
    const ny = Math.max(0, Math.abs(y) - .5);
    const length = Math.hypot(nx, ny);
    if (length <= .18) return [0, 0];
    const bend = -(Math.min(1, (length - .18) / .32) ** 2) / length;
    return [Math.sign(x) * nx * bend, Math.sign(y) * ny * bend];
  });
  displacement(contact, (x, y) => {
    const amount = 3.5 * Math.max(0, 1 - x * x - y * y) ** 3;
    return [x * amount, y * amount];
  });
  displacement(front, (x, y) => {
    const r = Math.hypot(x, y);
    const d = (r - .71) / .12;
    const amount = r < 1 ? 2.3 * d * Math.exp(-d * d) / r : 0;
    return [x * amount, y * amount];
  });

  function place(image, x, y, radius) {
    image.setAttribute("x", x - radius);
    image.setAttribute("y", y - radius);
    image.setAttribute("width", radius * 2);
    image.setAttribute("height", radius * 2);
  }

  function stop() {
    if (!active) return;
    cancelAnimationFrame(frame);
    frame = 0;
    active.target.classList.remove("gel-contact");
    for (const key of ["--gel-x","--gel-y","--gel-radius","--gel-light","--gel-depth"]) {
      active.target.style.removeProperty(key);
    }
    active = null;
  }

  function paint(now) {
    frame = 0;
    const { target, x, y, start, released, radius } = active;
    const age = Math.max(0, now - start);
    const free = Math.max(0, now - released);
    if (!target.isConnected || target.closest("[hidden],[inert]") || free >= 440) return stop();
    // The dent stays under a held pointer after the travelling wave settles.
    const depth = (1 - Math.exp(-age / 30)) * Math.exp(-free / 105) * Math.cos(free / 44);
    const rebound = released - start > 430 && now >= released;
    const phase = Math.min(1, (rebound ? free : age) / 430);
    const reach = 7 + radius * phase;
    const strength = (1 - phase) ** 1.45 * (1 - Math.exp(-phase * 18)) * (rebound ? .68 : 1);
    place(front, x, y, reach / .71);
    dent.setAttribute("scale", 4.5 * depth);
    ripple.setAttribute("scale", (rebound ? -4 : 4) * strength);
    target.style.setProperty("--gel-radius", reach + "px");
    target.style.setProperty("--gel-light", strength.toFixed(3));
    target.style.setProperty("--gel-depth", Math.abs(depth).toFixed(3));
    if (age < 430 || Number.isFinite(released)) frame = requestAnimationFrame(paint);
  }

  document.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    stop();
    const target = event.target.closest(targets);
    if (!target || target.matches(":disabled") || target.closest(".reduced-transparency") || reduced.matches) return;
    const box = target.getBoundingClientRect();
    if (box.width < 20 || box.height < 16) return;
    const x = event.clientX - box.left, y = event.clientY - box.top;
    const radius = Math.min(235, Math.hypot(Math.max(x, box.width - x), Math.max(y, box.height - y)) * 1.24);
    active = { target, x, y, radius, id: event.pointerId, start: performance.now(), released: Infinity };
    place(contact, x, y, Math.min(54, Math.max(25, box.height * 1.1)));
    target.style.setProperty("--gel-x", x + "px");
    target.style.setProperty("--gel-y", y + "px");
    target.classList.add("gel-contact");
    paint(active.start);
  }, true);

  function release(event) {
    if (!active || event.pointerId !== active.id || Number.isFinite(active.released)) return;
    active.released = Math.max(performance.now(), active.start + 75);
    if (!frame) frame = requestAnimationFrame(paint);
  }
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  window.addEventListener("blur", stop);
  document.addEventListener("visibilitychange", stop);
  reduced.addEventListener("change", stop);
})();
