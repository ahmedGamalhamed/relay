/** Goes on once no dialog is open, wherever it is on the page, as what is typed in it would be lost. Gives what stops the wait. */
export function whenNoDialog(then: () => void) {
  const watch = new MutationObserver(look);
  function look() {
    if (document.querySelector("dialog[open]")) return;
    watch.disconnect();
    then();
  }
  watch.observe(document.body, { childList: true, subtree: true, attributeFilter: ["open"] });
  look();
  return () => watch.disconnect();
}
