// The demo video of the homepage. Without this script the page shows the
// picture of the first frame. The script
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

  // The static assets of Workers do not answer range requests. Safari on iOS 27
  // accepts that only while the response has a Content-Length; other versions
  // are not tested. A file in memory does not depend on the server.
  let loading = false;
  const load = async () => {
    if (loading) return;
    loading = true;
    try {
      const response = await fetch(video.dataset.src ?? "");
      if (!response.ok) throw new Error(`${response.status}`);
      video.src = URL.createObjectURL(await response.blob());
      update();
    } catch {
      // The picture stays, and the next press on the button tries again.
      loading = false;
    }
  };

  const update = () => {
    if (wanted && visible && ready) {
      if (!video.src) {
        load();
        return;
      }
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
  video.addEventListener("playing", () => {
    root.toggleAttribute("data-started", true);
  });
  toggle.addEventListener("click", () => {
    wanted = video.paused;
    ready = true;
    update();
  });
  // A browser that cannot decode the video keeps the picture.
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
  // The labels cover the name of a past event. "timeupdate" comes only about
  // four times a second, so a label must start early, also when the video loops.
  const lead = 0.4;
  video.addEventListener("timeupdate", () => {
    const time = (video.currentTime + lead) % video.duration;
    const current = Math.max(
      ...stops.map((stop) => stop.start).filter((start) => start <= time),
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
