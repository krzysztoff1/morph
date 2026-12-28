(() => {
  document.getElementById("raw").textContent = window.RAW.join("\n");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pull = document.getElementById("pull"), range = document.getElementById("range");
  const set = (value) => { pull.style.setProperty("--at", `${value}%`); };
  const REST = 33;
  let touched = false;
  range.addEventListener("input", () => { touched = true; set(range.value); });
  range.addEventListener("pointerdown", () => { touched = true; });
  // The paper covers the board, then goes back once so that the reader sees what is under it.
  if (still) { range.value = REST; set(REST); }
  else {
    set(100);
    let start = 0;
    const roll = (now) => {
      if (touched) return;
      start ||= now;
      const t = Math.min(Math.max((now - start - 700) / 1500, 0), 1), eased = 1 - (1 - t) ** 4;
      const value = 100 - (100 - REST) * eased;
      range.value = value; set(value);
      if (t < 1) requestAnimationFrame(roll);
    };
    requestAnimationFrame(roll);
  }
  // The red pencil draws its circle when the block comes into view.
  const marked = document.querySelector(".marked");
  if (!still && "IntersectionObserver" in window) {
    marked.classList.add("waits");
    new IntersectionObserver(([entry], watch) => { if (entry.isIntersecting) { marked.classList.add("draws"); watch.disconnect(); } }, { threshold: 0.55 }).observe(marked);
  }
})();
