type Point = { x: number; y: number };

const cornerRadius = 56;

// Rounds every interior corner of an orthogonal polyline.
function roundedPath(points: Point[]): string {
  let d = `M${points[0].x} ${points[0].y}`;
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1];
    const corner = points[index];
    const next = points[index + 1];
    const radius = Math.min(
      cornerRadius,
      Math.hypot(corner.x - previous.x, corner.y - previous.y) / 2,
      Math.hypot(next.x - corner.x, next.y - corner.y) / 2,
    );
    const toward = (from: Point, to: Point, distance: number): Point => {
      const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      return {
        x: from.x + ((to.x - from.x) / length) * distance,
        y: from.y + ((to.y - from.y) / length) * distance,
      };
    };
    const entry = toward(corner, previous, radius);
    const exit = toward(corner, next, radius);
    d += `L${entry.x} ${entry.y}Q${corner.x} ${corner.y} ${exit.x} ${exit.y}`;
  }
  const last = points[points.length - 1];
  return `${d}L${last.x} ${last.y}`;
}

// Draws the hero route so that it enters at the top of the panel, passes
// through the centre of each stop's icon, and leaves at the bottom. Between
// two stops it turns only in the gap between their rows, so it never crosses
// their text.
export function initializeHomeRoute(): void {
  const panel = document.querySelector<HTMLElement>(".home-route");
  const svg = panel?.querySelector<SVGSVGElement>(".home-route__line");
  const path = svg?.querySelector<SVGPathElement>("[data-route-path]");
  const stops = panel
    ? Array.from(panel.querySelectorAll<HTMLElement>("li"))
    : [];
  if (!panel || !svg || !path || stops.length === 0) return;

  const draw = () => {
    const bounds = panel.getBoundingClientRect();
    const centers = stops.map((stop) => {
      const icon = stop.querySelector("svg")?.getBoundingClientRect();
      const box = icon ?? stop.getBoundingClientRect();
      return {
        x: Math.round(box.left + box.width / 2 - bounds.left),
        y: Math.round(box.top + box.height / 2 - bounds.top),
      };
    });
    const rows = stops.map((stop) => stop.getBoundingClientRect());

    const points: Point[] = [{ x: centers[0].x, y: 0 }, centers[0]];
    for (let index = 1; index < centers.length; index += 1) {
      const from = centers[index - 1];
      const to = centers[index];
      if (Math.abs(to.x - from.x) >= 1) {
        const turn = Math.round(
          (rows[index - 1].bottom + rows[index].top) / 2 - bounds.top,
        );
        points.push({ x: from.x, y: turn }, { x: to.x, y: turn });
      }
      points.push(to);
    }
    const last = centers[centers.length - 1];
    points.push({ x: last.x, y: Math.round(bounds.height) });

    svg.setAttribute(
      "viewBox",
      `0 0 ${Math.round(bounds.width)} ${Math.round(bounds.height)}`,
    );
    path.setAttribute("d", roundedPath(points));
  };

  draw();
  new ResizeObserver(draw).observe(panel);
  document.fonts?.ready.then(draw);
}
