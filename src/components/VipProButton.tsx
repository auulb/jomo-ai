import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

export const PRO_CTA_INITIAL_SWEEP_DELAY_MS = 1000;
export const PRO_CTA_SWEEP_INTERVAL_MS = 600_000; // 10 minutes
export const PRO_CTA_SWEEP_DURATION_MS = 3000;

export function CrownIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3 18.5h18v2.2H3v-2.2zm.5-2.2L2 7.5l5.5 4L12 4.5l4.5 7 5.5-4-1.5 8.8h-17z" />
    </svg>
  );
}

/** Crisp solid dark-ink 3-peak crown matching the G2 Liquid Gold bar aesthetic */
export function ProCrownEmblem() {
  return (
    <svg
      class="vip-emblem"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M3.2 16.4L1.8 7.8l5.5 3.6L12 4.6l4.7 6.8 5.5-3.6-1.4 8.6H3.2z" />
      <rect x="4" y="18.4" width="16" height="1.9" rx="0.95" />
    </svg>
  );
}

export interface VipProButtonProps {
  isPro: boolean;
  onClick: () => void;
}

/**
 * G2 Liquid Gold "获取 Pro" CTA:
 * - Rests quietly in warm still 24K gold (zero infinite distracting animation)
 * - Plays a ~3s silky liquid-gold sweep once 1s after mount, then every 10 minutes (600,000ms),
 *   and immediately on hover.
 * - Switches to emerald metallic "Pro 会员" when unlocked.
 */
export function VipProButton({ isPro, onClick }: VipProButtonProps) {
  const [isSweeping, setIsSweeping] = useState(false);
  const sweepEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerSweep = useCallback(() => {
    if (sweepEndTimerRef.current !== null) {
      clearTimeout(sweepEndTimerRef.current);
    }
    setIsSweeping(true);
    sweepEndTimerRef.current = setTimeout(() => {
      setIsSweeping(false);
      sweepEndTimerRef.current = null;
    }, PRO_CTA_SWEEP_DURATION_MS);
  }, []);

  useEffect(() => {
    if (isPro) {
      setIsSweeping(false);
      if (sweepEndTimerRef.current !== null) {
        clearTimeout(sweepEndTimerRef.current);
        sweepEndTimerRef.current = null;
      }
      return undefined;
    }

    const initialTimer = setTimeout(() => {
      triggerSweep();
    }, PRO_CTA_INITIAL_SWEEP_DELAY_MS);

    const periodicTimer = setInterval(() => {
      triggerSweep();
    }, PRO_CTA_SWEEP_INTERVAL_MS);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(periodicTimer);
      if (sweepEndTimerRef.current !== null) {
        clearTimeout(sweepEndTimerRef.current);
        sweepEndTimerRef.current = null;
      }
    };
  }, [isPro, triggerSweep]);

  const cls = [
    'vip-cta-gold',
    'vip-cta-gold--g2',
    isPro ? 'is-unlocked' : '',
    !isPro && isSweeping ? 'is-sweeping' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      class={cls}
      onClick={onClick}
      onMouseEnter={() => {
        if (!isPro) triggerSweep();
      }}
    >
      {!isPro && <span class="vip-liquid-sheen" aria-hidden="true" />}
      <ProCrownEmblem />
      <span class="vip-cta-text">{isPro ? 'Pro 会员' : '获取 Pro'}</span>
    </button>
  );
}
