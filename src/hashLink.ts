// Scrolls to an element and puts its shareable link in the address bar.
// The page path must be spelled out: public/index.html has <base href="/">, so
// a bare "#ohmwood" resolves to "/#ohmwood" instead of "/plugins#ohmwood".
export function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    window.history.replaceState(window.history.state, "", `${path}${window.location.search}#${id}`);
  } catch {
    /* ignore */
  }
}
