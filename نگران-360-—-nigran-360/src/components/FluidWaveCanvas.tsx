import React, { useEffect, useRef } from 'react';

interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
}

interface FluidWaveCanvasProps {
  className?: string;
}

/**
 * Interactive pointer & touch-responsive fluid wave and ripple surface.
 * Used intentionally on welcome & authentication hero surfaces (never in the active exam).
 * Respects prefers-reduced-motion gracefully.
 */
export const FluidWaveCanvas: React.FC<FluidWaveCanvasProps> = ({ className = '' }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef({ x: 0.5, y: 0.5, active: false, vx: 0, vy: 0 });
  const ripplesRef = useRef<Ripple[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let rafId = 0;
    let time = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const drawFrame = () => {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);

      const px = pointerRef.current.x * width;
      const py = pointerRef.current.y * height;

      // Subtle organic fluid backdrop gradient shifting softly with pointer
      const grad = ctx.createRadialGradient(
        px || width * 0.65,
        py || height * 0.4,
        24,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.85
      );
      grad.addColorStop(0, 'rgba(13, 115, 119, 0.11)');
      grad.addColorStop(0.5, 'rgba(13, 115, 119, 0.04)');
      grad.addColorStop(1, 'rgba(246, 245, 242, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Layered responsive kinetic waves
      const waveConfigs = [
        { amp: 16, freq: 0.0055, speed: 0.018, yRatio: 0.68, stroke: 'rgba(13, 115, 119, 0.24)', width: 1.5 },
        { amp: 22, freq: 0.0042, speed: 0.013, yRatio: 0.76, stroke: 'rgba(13, 115, 119, 0.14)', width: 1.25 },
        { amp: 12, freq: 0.007, speed: 0.022, yRatio: 0.84, stroke: 'rgba(22, 27, 34, 0.10)', width: 1 },
      ];

      for (let wIdx = 0; wIdx < waveConfigs.length; wIdx += 1) {
        const cfg = waveConfigs[wIdx];
        ctx.beginPath();
        const baseY = height * cfg.yRatio;
        for (let x = 0; x <= width; x += 10) {
          const distToPointer = pointerRef.current.active ? Math.hypot(x - px, baseY - py) : 9999;
          const pointerPull = Math.exp(-distToPointer / 180) * 26 * Math.sin(distToPointer * 0.035 - time * 2.5);
          const y =
            baseY +
            Math.sin(x * cfg.freq + time * (1 + wIdx * 0.35)) * cfg.amp +
            Math.cos(x * cfg.freq * 0.5 - time * 0.6) * (cfg.amp * 0.35) +
            pointerPull;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = cfg.stroke;
        ctx.lineWidth = cfg.width;
        ctx.stroke();
      }

      // Tap / Click ripples
      const nextRipples: Ripple[] = [];
      for (const r of ripplesRef.current) {
        r.radius += 2.6;
        r.alpha *= 0.965;
        if (r.alpha > 0.015 && r.radius < r.maxRadius) {
          ctx.beginPath();
          ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(13, 115, 119, ${r.alpha.toFixed(3)})`;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          nextRipples.push(r);
        }
      }
      ripplesRef.current = nextRipples;

      if (!prefersReduced) {
        time += 0.024;
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    return () => {
      window.removeEventListener('resize', resize);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const updatePointer = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    pointerRef.current.x = (clientX - rect.left) / Math.max(1, rect.width);
    pointerRef.current.y = (clientY - rect.top) / Math.max(1, rect.height);
    pointerRef.current.active = true;
  };

  const spawnRipple = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    ripplesRef.current.push({
      x: clientX - rect.left,
      y: clientY - rect.top,
      radius: 8,
      maxRadius: 190,
      alpha: 0.42,
    });
  };

  return (
    <canvas
      ref={canvasRef}
      data-testid="fluid-wave-canvas"
      aria-hidden="true"
      onPointerMove={(e) => updatePointer(e.clientX, e.clientY)}
      onPointerDown={(e) => {
        updatePointer(e.clientX, e.clientY);
        spawnRipple(e.clientX, e.clientY);
      }}
      onPointerLeave={() => {
        pointerRef.current.active = false;
      }}
      className={`block w-full h-full touch-none ${className}`}
    />
  );
};
