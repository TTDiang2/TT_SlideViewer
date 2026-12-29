import { useEffect, useRef, useState } from "react";
import { slideThumb } from "@/lib/ipc";
import { screenToLayer0, type Viewport } from "@/lib/coords";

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

    // Viewport quad: project all four screen corners through the affine
    // transform, so rotation and flips show the exact visible orientation.
    const quad = [
      screenToLayer0(viewport, 0, 0),
      screenToLayer0(viewport, viewSize.w, 0),
      screenToLayer0(viewport, viewSize.w, viewSize.h),
      screenToLayer0(viewport, 0, viewSize.h),
    ].map((p) => ({ x: p.x * kx, y: p.y * ky }));

    const xs = quad.map((p) => p.x);
    const ys = quad.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const outside = maxX < 0 || minX > w || maxY < 0 || minY > h;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.fillStyle = "rgba(201,162,39,0.18)";
    if (!outside) {
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      for (let i = 1; i < quad.length; i++) ctx.lineTo(quad[i].x, quad[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      // the viewport lies completely outside the slide: mark the nearest edge
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const px = Math.max(0, Math.min(cx, w));
      const py = Math.max(0, Math.min(cy, h));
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
