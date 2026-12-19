import { useEffect, useRef, useState } from 'react';

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

export function useTabVisibilityPause(): boolean {
  const [hidden, setHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.hidden : false
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => {
      const isHidden = document.hidden;
      setHidden(isHidden);
      document.documentElement.dataset.tabHidden = isHidden ? 'true' : 'false';
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  return hidden;
}

export function useCountUp(target: number, durationMs = 760): number {
  const reducedMotion = usePrefersReducedMotion();
  const [value, setValue] = useState<number>(() => (reducedMotion ? target : 0));
  const prevTargetRef = useRef<number>(0);

  useEffect(() => {
    if (reducedMotion || (typeof document !== 'undefined' && document.hidden)) {
      setValue(target);
      prevTargetRef.current = target;
      return;
    }

    const from = prevTargetRef.current;
    prevTargetRef.current = target;

    if (Math.abs(target - from) < 0.000001) {
      setValue(target);
      return;
    }

    let rafId = 0;
    const start = performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      // Smooth cubic ease-out
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = from + (target - from) * eased;
      setValue(progress >= 1 ? target : current);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, durationMs, reducedMotion]);

  return value;
}

export function staggerStyle(index: number, stepMs = 60, maxDelayMs = 480): { animationDelay: string } {
  return {
    animationDelay: `${Math.min(index * stepMs, maxDelayMs)}ms`,
  };
}
