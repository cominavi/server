// The demo video of the homepage. Without this script the page shows the
// poster. The script
//
// - starts the video after the page is loaded and its button was on the screen,
//   unless the visitor asks for reduced motion;
// - stops it while it is outside the screen;
// - shows a button that stops and starts it;
// - marks the feature that the video shows (`data-demo-start`, in seconds).
export function initializeHomeDemo(): void {
  const root = document.querySelector<HTMLElement>("[data-home-demo]");
  const video = root?.querySelector("video");
  const toggle = root?.querySelector<HTMLButtonElement>(".home-demo__toggle");
  if (!root || !video || !toggle) return;

  // React's server rendering leaves out `muted`, and a browser starts only a
  // muted video by itself.
  video.muted = true;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let wanted = !reducedMotion.matches;
  let visible = false;
  let ready = false;

  const update = () => {
    if (wanted && visible && ready) {
      // Low Power Mode refuses. The button then stays a play button.
      video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };
  const showState = () => {
    const playing = !video.paused;
    root.toggleAttribute("data-playing", playing);
    toggle.ariaLabel =
      (playing ? toggle.dataset.pauseLabel : toggle.dataset.playLabel) ?? "";
  };
  video.addEventListener("play", showState);
  video.addEventListener("pause", showState);
  toggle.addEventListener("click", () => {
    wanted = video.paused;
    ready = true;
    update();
  });
  // A browser that cannot decode the video keeps the poster.
  video.addEventListener("error", () => {
    toggle.hidden = true;
  });
  reducedMotion.addEventListener("change", () => {
    wanted = !reducedMotion.matches;
    update();
  });

  const stops = [
    ...root.querySelectorAll<HTMLElement>("[data-demo-start]"),
  ].map((element) => ({ element, start: Number(element.dataset.demoStart) }));
  video.addEventListener("timeupdate", () => {
    const current = Math.max(
      ...stops
        .map((stop) => stop.start)
        .filter((start) => start <= video.currentTime),
    );
    for (const stop of stops) {
      stop.element.toggleAttribute("data-current", stop.start === current);
    }
  });

  toggle.hidden = false;
  const start = () => {
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      seen.disconnect();
      ready = true;
      update();
    });
    seen.observe(toggle);
  };
  if (document.readyState === "complete") start();
  else addEventListener("load", start, { once: true });
  new IntersectionObserver(
    ([entry]) => {
      visible = entry.isIntersecting;
      update();
    },
    { threshold: 0.2 },
  ).observe(video);
}
