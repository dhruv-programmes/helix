// The page works without this. It only makes the copy buttons do something, and hides them where they cannot.
for (const button of document.querySelectorAll("[data-copy]")) {
  if (!navigator.clipboard) {
    button.remove();
    continue;
  }
  let back;
  button.addEventListener("click", async () => {
    const text = button.parentElement.querySelector("code").textContent;
    button.textContent = await navigator.clipboard.writeText(text).then(
      () => "Copied",
      () => "Select it and copy",
    );
    clearTimeout(back);
    back = setTimeout(() => {
      button.textContent = "Copy";
    }, 2000);
  });
}
