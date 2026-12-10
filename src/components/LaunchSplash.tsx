import React from 'react';

interface LaunchSplashProps {
  statusText?: string;
}

export const LaunchSplash: React.FC<LaunchSplashProps> = ({ statusText = 'Verifying session' }) => {
  return (
    <div
      data-testid="shreyx-launch-splash"
      role="status"
      aria-live="polite"
      aria-label="Launching ShreyX Code"
      className="relative flex min-h-screen w-screen flex-col items-center justify-center overflow-hidden bg-[var(--sx-canvas)] px-6 text-[var(--sx-text-primary)]"
    >
      {/* Subtle architectural radial graphite illumination */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          background:
            'radial-gradient(480px 320px at 50% 44%, rgba(255, 255, 255, 0.035), transparent 72%)',
        }}
      />

      <div className="relative flex flex-col items-center motion-safe:animate-[sxFadeUp_240ms_cubic-bezier(0.16,1,0.3,1)]">
        <div className="flex h-12 w-12 items-center justify-center rounded-[12px] bg-[var(--sx-cta-bg)] font-mono text-[16px] font-bold tracking-tighter text-[var(--sx-cta-fg)] shadow-sm">
          SX
        </div>

        <h1 className="mt-5 text-[18px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
          ShreyX Code
        </h1>

        <div className="mt-5 h-[2px] w-40 overflow-hidden rounded-full bg-[var(--sx-border-subtle)]">
          <div className="h-full w-1/2 rounded-full bg-[var(--sx-text-secondary)] motion-safe:animate-[sxIndeterminate_1.35s_cubic-bezier(0.4,0,0.2,1)_infinite]" />
        </div>

        <p className="mt-3 font-mono text-[11.5px] tracking-wide text-[var(--sx-text-muted)]">
          {statusText}
        </p>
      </div>
    </div>
  );
};
