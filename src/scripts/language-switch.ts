import { siteLocaleCookie } from "../components/pages/site-locale";

// The homepage language switch is a list of links and works without this
// script. The script adds two things:
//
// - on the invitation page, which has one URL for every language, it shows
//   the switch, stores the chosen language in a cookie that the page reads,
//   and reloads;
// - it closes the list on Escape and on a press outside it.
export function initializeLanguageSwitch(): void {
  const switches = document.querySelectorAll<HTMLDetailsElement>(
    "[data-language-switch]",
  );
  if (switches.length === 0) return;

  for (const element of switches) {
    element.hidden = false;
    for (const control of element.querySelectorAll<HTMLButtonElement>(
      "button[data-set-language]",
    )) {
      control.addEventListener("click", () => {
        const locale = control.dataset.setLanguage;
        if (!locale) return;
        const secure = location.protocol === "https:" ? "; Secure" : "";
        document.cookie = `${siteLocaleCookie}=${encodeURIComponent(locale)}; Path=/join; Max-Age=31536000; SameSite=Lax${secure}`;
        location.reload();
      });
    }
  }

  document.addEventListener("click", (event) => {
    for (const element of switches) {
      if (element.open && !element.contains(event.target as Node)) {
        element.open = false;
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const element of switches) {
      if (!element.open) continue;
      element.open = false;
      element.querySelector("summary")?.focus();
    }
  });
}
