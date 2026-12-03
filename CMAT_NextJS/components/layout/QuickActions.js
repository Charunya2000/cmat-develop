'use client';

import { AGENT_CONFIG } from '../../lib/agentConfig';

export default function QuickActions({ agentKey, hasFile, hasValidatedState, onPromptClick }) {
  const cfg = AGENT_CONFIG[agentKey];
  const isEnabled = hasFile && hasValidatedState;
  const disabledTitle = !hasFile
    ? 'Upload a file to enable this action'
    : 'Provide the missing classification details first';

  return (
    <div className="kp-sticky-quick-actions">
      <div className="kp-quick-prompts-label">
        Quick actions
        {!hasFile && <span className="kp-gating-badge">File needed</span>}
        {hasFile && !hasValidatedState && <span className="kp-gating-badge">Details needed</span>}
      </div>
      <div className="kp-quick-prompts">
        {cfg.suggestions.map((s) => (
          <button
            key={s.text}
            className={`kp-quick-prompt${!isEnabled ? ' disabled' : ''}`}
            onClick={() => isEnabled && onPromptClick(s.text)}
            disabled={!isEnabled}
            title={!isEnabled ? disabledTitle : ''}
          >
            <span className="kp-quick-prompt-icon">{s.icon}</span>
            {s.text}
          </button>
        ))}
      </div>
    </div>
  );
}
