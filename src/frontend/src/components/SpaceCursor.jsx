import { useEffect, useRef } from 'react';

export default function SpaceCursor() {
  const dotRef = useRef(null);
  const ringRef = useRef(null);

  useEffect(() => {
    const finePointer = window.matchMedia?.('(pointer: fine)').matches;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!finePointer || reduced) return undefined;

    document.body.classList.add('custom-cursor-active');

    let targetX = -100;
    let targetY = -100;
    let ringX = -100;
    let ringY = -100;
    let scale = 1;
    let targetScale = 1;
    let isSolar = false;
    let isInteractive = false;
    let isDown = false;
    let visible = false;
    let rafId = 0;

    const onMove = (e) => {
      targetX = e.clientX;
      targetY = e.clientY;
      visible = true;

      const hit = e.target?.closest?.('button, a, select, input, [data-cursor="interactive"], .glass-panel-interactive');
      isInteractive = Boolean(hit);
      isSolar = Boolean(window.__flarecastSunHovered) && !isInteractive;
      targetScale = isDown ? 0.78 : isInteractive ? 1.55 : isSolar ? 1.85 : 1;
    };

    const onDown = () => {
      isDown = true;
      targetScale = 0.76;
    };

    const onUp = () => {
      isDown = false;
      targetScale = isInteractive ? 1.55 : isSolar ? 1.85 : 1;
    };

    const onLeave = () => {
      visible = false;
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    document.addEventListener('mouseleave', onLeave);

    const tick = () => {
      rafId = requestAnimationFrame(tick);
      ringX += (targetX - ringX) * 0.22;
      ringY += (targetY - ringY) * 0.22;
      scale += (targetScale - scale) * 0.20;

      if (dotRef.current) {
        dotRef.current.style.opacity = visible ? '1' : '0';
        dotRef.current.style.transform = `translate3d(${targetX}px, ${targetY}px, 0) translate(-50%, -50%) scale(${isDown ? 1.4 : 1})`;
        dotRef.current.style.backgroundColor = isSolar ? '#fbbf24' : isInteractive ? '#34d399' : '#38bdf8';
      }
      if (ringRef.current) {
        ringRef.current.style.opacity = visible ? '1' : '0';
        ringRef.current.style.transform = `translate3d(${ringX}px, ${ringY}px, 0) translate(-50%, -50%) scale(${scale})`;
        ringRef.current.style.borderColor = isSolar
          ? 'rgba(251, 191, 36, 0.75)'
          : isInteractive
            ? 'rgba(52, 211, 153, 0.7)'
            : 'rgba(56, 189, 248, 0.52)';
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      document.body.classList.remove('custom-cursor-active');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      document.removeEventListener('mouseleave', onLeave);
    };
  }, []);

  return (
    <>
      <div
        ref={ringRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-[9999] h-8 w-8 rounded-full border transition-colors duration-150 opacity-0"
        style={{ willChange: 'transform, opacity' }}
      />
      <div
        ref={dotRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-[9999] h-1.5 w-1.5 rounded-full shadow-[0_0_10px_currentColor] opacity-0"
        style={{ willChange: 'transform, opacity' }}
      />
    </>
  );
}
