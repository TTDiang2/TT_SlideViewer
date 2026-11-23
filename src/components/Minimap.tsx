import { useEffect, useRef, useState } from "react";
import { slideThumb } from "@/lib/ipc";
import type { Viewport } from "@/lib/coords";

interface Props {
  slideId: string;
  /** full slide size in layer-0 px (the minimap thumbnail covers all of it) */
  canvasW: number;
  canvasH: number;
  /** tissue bbox [x, y, w, h] in layer-0 px — drawn as an outline only */
  bbox: [number, number, number, number];
  viewport: Viewport;
  viewSize: { w: number; h: number };
  onJump: (x: number, y: number) => void;
}

const MAX = 168;

export function Minimap({
  slideId,
  canvasW,
  canvasH,
  bbox,
  viewport,
  viewSize,
  onJump,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [thumb, setThumb] = useState<{ w: number; h: number; px: Uint8ClampedArray } | null>(null);
  const [hover, setHover] = useState(false);

  useEffect(() => {
    let alive = true;
    setThumb(null);
    slideThumb(slideId, "minimap")
      .then((t) => {
        if (alive && t) setThumb(t);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [slideId]);

  const scale = thumb ? Math.min(MAX / thumb.w, MAX / thumb.h) : 0.2;
  const w = thumb ? Math.round(thumb.w * scale) : Math.round(canvasW * scale);
  const h = thumb ? Math.round(thumb.h * scale) : Math.round(canvasH * scale);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !thumb) return;
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const img = new ImageData(thumb.px as unknown as Uint8ClampedArray<ArrayBuffer>, thumb.w, thumb.h);
    const off = document.createElement("canvas");
    off.width = thumb.w;
    off.height = thumb.h;
    off.getContext("2d")!.putImageData(img, 0, 0);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(off, 0, 0, w, h);

    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#c9a227";

    // The minimap thumbnail spans the WHOLE slide (layer-0 space), so the
    // viewport rectangle is mapped through the slide extent, not the tissue
    // bbox — otherwise the box drifts off the image as soon as the user
    // leaves the tissue band.
    // NOTE: the mapping must use the *displayed* canvas size (w/h), not the
    // raw thumbnail size — the canvas is the thumbnail scaled down to MAX,
    // so using thumb.w would inflate the box by the scale factor.
    const kx = w / canvasW;
    const ky = h / canvasH;

    // tissue outline, for orientation
    ctx.save();
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = "rgba(150,150,158,0.55)";
    ctx.lineWidth = 1;
    ctx.strokeRect(bbox[0] * kx, bbox[1] * ky, bbox[2] * kx, bbox[3] * ky);
    ctx.restore();

    // viewport rectangle, in thumbnail pixels
    const l0x0 = (0 - viewport.tx) / viewport.scale;
    const l0y0 = (0 - viewport.ty) / viewport.scale;
    const l0x1 = (viewSize.w - viewport.tx) / viewport.scale;
    const l0y1 = (viewSize.h - viewport.ty) / viewport.scale;
    const vx = l0x0 * kx;
    const vy = l0y0 * ky;
    const vw = (l0x1 - l0x0) * kx;
    const vh = (l0y1 - l0y0) * ky;

    const clampX = (v: number) => Math.max(0, Math.min(v, w));
    const clampY = (v: number) => Math.max(0, Math.min(v, h));
    const x0 = clampX(vx);
    const x1 = clampX(vx + vw);
    const y0 = clampY(vy);
    const y1 = clampY(vy + vh);

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.fillStyle = "rgba(201,162,39,0.18)";
    if (x1 - x0 >= 1 && y1 - y0 >= 1) {
      // keep a hairline visible even when the viewport is a tiny sliver
      const rw = Math.max(2, x1 - x0);
      const rh = Math.max(2, y1 - y0);
      ctx.fillRect(x0, y0, rw, rh);
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, rw - 1, rh - 1);
    } else {
      // the viewport lies completely outside the slide: mark the edge
      const px = clampX(vx + vw / 2);
      const py = clampY(vy + vh / 2);
      ctx.beginPath();
      ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
    }
  }, [thumb, w, h, viewport, viewSize, bbox, canvasW, canvasH]);

  const handle = (e: React.MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    onJump(fx * canvasW, fy * canvasH);
  };

  return (
    <div
      className="absolute bottom-3 right-3 z-20 overflow-hidden rounded-lg border border-border bg-[color-mix(in_srgb,var(--bg-panel)_86%,transparent)] p-1.5 backdrop-blur-[12px] transition-colors duration-[120ms]"
      style={{ borderColor: hover ? "var(--border-strong)" : undefined }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <canvas
        ref={canvasRef}
        width={w}
        height={h}
        style={{ width: w, height: h, display: "block", cursor: "crosshair" }}
        onClick={handle}
      />
    </div>
  );
}
