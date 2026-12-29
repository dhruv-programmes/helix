// Runs before the page is drawn, so that a chosen theme never flashes the other one. Without a choice the system decides.
{
  const root = document.documentElement;
  root.classList.add("js");
  let chosen = null;
  try {
    chosen = localStorage.getItem("theme");
  } catch {
    // Storage can be switched off. The system's theme is right then.
  }
  if (chosen === "light" || chosen === "dark") root.dataset.theme = chosen;
}
