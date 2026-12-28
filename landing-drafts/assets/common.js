// Copy buttons, shared by the three pages. <button data-copy="text">Label</button>
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;
  const label = button.querySelector("[data-label]") || button;
  const before = button.dataset.before || (button.dataset.before = label.textContent);
  let done = true;
  try { await navigator.clipboard.writeText(button.dataset.copy); } catch { done = false; }
  label.textContent = done ? "Copied" : "Select the text to copy it";
  clearTimeout(button.timer);
  button.timer = setTimeout(() => { label.textContent = before; }, 1800);
});
