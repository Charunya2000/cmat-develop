'use client';

import KaiserLogo from '../shared/KaiserLogo';

export default function Topbar() {
  return (
    <header className="kp-topbar">
      <div className="kp-brand">
        <div className="kp-logo-wrap">
          <KaiserLogo />
        </div>
        <div className="kp-brand-text">
          <span className="kp-brand-eyebrow">Kaiser Permanente</span>
          <span className="kp-brand-wordmark">
            CMAT AI Assistant
            <span className="kp-brand-wordmark-sub"> for RFP Processing</span>
          </span>
        </div>
      </div>

      <div className="kp-topbar-right">
        <div className="kp-status-pill">
          <span className="kp-status-dot" />
          All agents online
        </div>
        <div className="kp-avatar" title="User profile">U</div>
      </div>
    </header>
  );
}
