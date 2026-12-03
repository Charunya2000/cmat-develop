'use client';

import { useEffect, useState } from 'react';
import { AGENT_CONFIG } from '../../lib/agentConfig';

const fmtSize = (b) => {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(1)} MB`;
};
const fileExtIcon = (name) => {
  const ext = (name || '').split('.').pop().toLowerCase();
  if (ext === 'pdf') return '📄';
  if (['doc', 'docx'].includes(ext)) return '📝';
  if (['xls', 'xlsx'].includes(ext)) return '📊';
  return '📎';
};

export default function GreetingCard({ agentKey, uploadedFile, onRemoveFile }) {
  const cfg = AGENT_CONFIG[agentKey];
  const g = cfg.greeting;
  const hasFile = !!uploadedFile;

  const renderBody = () => {
    if (!hasFile) {
      const parts = g.body.split(/(Upload (?:an RFP|a draft|a final draft) to get started)/);
      return (
        <>
          {parts.map((p, i) =>
            /Upload .* to get started/.test(p)
              ? <strong key={i}>{p}</strong>
              : <span key={i}>{p}</span>
          )}
        </>
      );
    }
    return (
      <>
        <strong>{uploadedFile.name}</strong> {g.bodyWithFile}
      </>
    );
  };

  return (
    <div className="kp-greeting">
      <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div className="kp-greeting-card" style={{ flex: 1, minWidth: '300px' }}>
          <div className="kp-greeting-headline">
            {hasFile ? g.headlineWithFile : g.headline}
          </div>
          <div className="kp-greeting-body">{renderBody()}</div>

          {hasFile && (
            <div className="kp-file-pill">
              <div className="kp-file-pill-icon">{fileExtIcon(uploadedFile.name)}</div>
              <div className="kp-file-pill-info">
                <div className="kp-file-pill-name">{uploadedFile.name}</div>
                <div className="kp-file-pill-meta">{fmtSize(uploadedFile.size)} · Loaded</div>
              </div>
              <button className="kp-file-pill-remove" onClick={onRemoveFile} title="Remove file" aria-label="Remove file">×</button>
            </div>
          )}

          {!hasFile && (
            <div className="kp-quick-prompts-section">
              <div className="kp-quick-prompts-label">{g.capabilitiesLabel || 'Capabilities'}</div>
              <div className="kp-capability-grid">
                {g.capabilities.map((c) => (
                  <div key={c.label} className="kp-capability">
                    <div className="kp-capability-icon">{c.icon}</div>
                    <div className="kp-capability-label">{c.label}</div>
                    <div className="kp-capability-desc">{c.desc}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
