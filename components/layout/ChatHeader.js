'use client';

import { AGENT_CONFIG } from '../../lib/agentConfig';

export default function ChatHeader({ agentKey, hasFile, onOpenIntakeRules, intakeRuleConfig, readerOpen, onToggleReader, scoreModelProvider, onScoreModelChange }) {
  const cfg = AGENT_CONFIG[agentKey];
  const showIntakeRulesButton = agentKey === 'intake';
  const showReaderToggle = agentKey === 'qa' && hasFile;
  const showScoringModelSwitch = agentKey === 'score';

  return (
    <div className="kp-chat-header">
      <div className="kp-chat-agent">
        <div className="kp-chat-agent-icon" style={{ background: cfg.gradient }}>
          {cfg.icon}
        </div>
        <div>
          <div className="kp-chat-agent-name">{cfg.name}</div>
          <div className="kp-chat-agent-sub">{cfg.subtitle}</div>
        </div>
      </div>
      <div className="kp-chat-header-actions">
        {showScoringModelSwitch && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>Model</span>
            <select
              value={scoreModelProvider || 'gpt'}
              onChange={(e) => onScoreModelChange?.(e.target.value)}
              style={{ border: '1px solid rgba(15,30,55,.16)', borderRadius: 8, background: '#fff', color: '#0f1e37', fontSize: 12, fontWeight: 600, padding: '6px 10px', outline: 'none' }}
              title="Scoring model provider"
            >
              <option value="gpt">GPT (Azure OpenAI)</option>
              <option value="anthropic">Sonnet (Azure Anthropic)</option>
            </select>
          </div>
        )}
        {showReaderToggle && (
          <div className="qa-reader-tab-btns">
            <button
              className={`qa-reader-tab${!readerOpen ? ' active' : ''}`}
              onClick={() => onToggleReader?.(false)}
            >
              Chat
            </button>
            <button
              className={`qa-reader-tab${readerOpen ? ' active' : ''}`}
              onClick={() => onToggleReader?.(true)}
            >
              Document Reader
            </button>
          </div>
        )}
        {showIntakeRulesButton && (
          <button className="kp-rules-btn" onClick={() => onOpenIntakeRules?.()}>
            Manage rules
          </button>
        )}
        <div className="kp-status-pill">
          <span className="kp-status-dot" />
          Online
        </div>
      </div>
    </div>
  );
}
