'use client';

import { useState } from 'react';
import {
  DEFAULT_INTAKE_RULE_CONFIG,
  normalizeIntakeRuleConfig,
  readStoredIntakeRuleConfig,
  serializeIntakeRuleConfig,
  INTAKE_RULE_CONFIG_STORAGE_KEY,
} from '../../src/intake/ruleConfig.js';

const INTAKE_RULE_MARKETS = ['California', 'Colorado', 'Hawaii', 'Mid-Atlantic', 'Northwest', 'Washington'];

export default function IntakeRulesModal({ open, config, onSave, onCancel }) {
  const [draft, setDraft] = useState(null);

  // Sync draft from incoming config whenever modal opens
  const effectiveDraft = draft ?? normalizeIntakeRuleConfig(config || DEFAULT_INTAKE_RULE_CONFIG);

  if (!open) return null;

  const update = (path, value) => {
    const next = JSON.parse(JSON.stringify(effectiveDraft));
    let cursor = next;
    for (let i = 0; i < path.length - 1; i++) cursor = cursor[path[i]];
    cursor[path[path.length - 1]] = value;
    setDraft(normalizeIntakeRuleConfig(next));
  };

  const handleReset = () => {
    setDraft(normalizeIntakeRuleConfig(DEFAULT_INTAKE_RULE_CONFIG));
  };

  const handleSave = () => {
    onSave?.(effectiveDraft);
    setDraft(null);
  };

  const handleCancel = () => {
    setDraft(null);
    onCancel?.();
  };

  const cfg = effectiveDraft;
  const weights = cfg.complexity.weights;
  const thresholds = cfg.complexity.volumeThresholds;

  return (
    <div className="kp-rules-overlay" role="dialog" aria-modal="true" onClick={handleCancel}>
      <div className="kp-rules-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kp-rules-header">
          <div>
            <div className="kp-rules-title">Intake and Assignment Rule Manager</div>
            <div className="kp-rules-sub">Update deterministic rule settings and reassess directly in chat.</div>
          </div>
          <button className="kp-rules-close" onClick={handleCancel}>Close</button>
        </div>

        <div className="kp-rules-body">
          <div className="kp-rules-section">
            <div className="kp-rules-section-title">Complexity Weights</div>
            <div className="kp-rules-grid">
              <div className="kp-rules-field"><label>Content weight</label><input type="number" step="0.01" min="0" max="1" value={weights.content} onChange={(e) => update(['complexity', 'weights', 'content'], Number(e.target.value || 0))} /></div>
              <div className="kp-rules-field"><label>Volume weight</label><input type="number" step="0.01" min="0" max="1" value={weights.volume} onChange={(e) => update(['complexity', 'weights', 'volume'], Number(e.target.value || 0))} /></div>
              <div className="kp-rules-field"><label>Opportunity weight</label><input type="number" step="0.01" min="0" max="1" value={weights.opportunity} onChange={(e) => update(['complexity', 'weights', 'opportunity'], Number(e.target.value || 0))} /></div>
              <div className="kp-rules-field"><label>Additional factors weight</label><input type="number" step="0.01" min="0" max="1" value={weights.additional} onChange={(e) => update(['complexity', 'weights', 'additional'], Number(e.target.value || 0))} /></div>
            </div>
          </div>

          <div className="kp-rules-section">
            <div className="kp-rules-section-title">Volume Thresholds (Response Items)</div>
            <div className="kp-rules-grid">
              <div className="kp-rules-field"><label>Level 1 upper bound</label><input type="number" min="1" value={thresholds[0]} onChange={(e) => update(['complexity', 'volumeThresholds', 0], Number(e.target.value || 1))} /></div>
              <div className="kp-rules-field"><label>Level 2 upper bound</label><input type="number" min="1" value={thresholds[1]} onChange={(e) => update(['complexity', 'volumeThresholds', 1], Number(e.target.value || 1))} /></div>
              <div className="kp-rules-field"><label>Level 3 upper bound</label><input type="number" min="1" value={thresholds[2]} onChange={(e) => update(['complexity', 'volumeThresholds', 2], Number(e.target.value || 1))} /></div>
              <div className="kp-rules-field"><label>Level 4 upper bound</label><input type="number" min="1" value={thresholds[3]} onChange={(e) => update(['complexity', 'volumeThresholds', 3], Number(e.target.value || 1))} /></div>
            </div>
          </div>

          <div className="kp-rules-section">
            <div className="kp-rules-section-title">Risk Thresholds</div>
            <div className="kp-rules-grid">
              <div className="kp-rules-field"><label>Compliance-heavy trigger hits</label><input type="number" min="1" value={cfg.risk.complianceHitsMedium} onChange={(e) => update(['risk', 'complianceHitsMedium'], Number(e.target.value || 1))} /></div>
              <div className="kp-rules-field"><label>Senior review min complexity</label><input type="number" min="1" max="5" value={cfg.risk.seniorReviewMinLevel} onChange={(e) => update(['risk', 'seniorReviewMinLevel'], Number(e.target.value || 1))} /></div>
            </div>
          </div>

          <div className="kp-rules-section">
            <div className="kp-rules-section-title">Assignment Rules</div>
            <div className="kp-rules-grid">
              <div className="kp-rules-field"><label>Support min complexity</label><input type="number" min="1" max="5" value={cfg.assignment.supportMinComplexityLevel} onChange={(e) => update(['assignment', 'supportMinComplexityLevel'], Number(e.target.value || 1))} /></div>
              <div className="kp-rules-field"><label>Support min response items</label><input type="number" min="1" value={cfg.assignment.supportMinQuestionVolume} onChange={(e) => update(['assignment', 'supportMinQuestionVolume'], Number(e.target.value || 1))} /></div>
            </div>
            <label className="kp-rules-checkbox">
              <input
                type="checkbox"
                checked={cfg.assignment.supportOnMultiMarket}
                onChange={(e) => update(['assignment', 'supportOnMultiMarket'], Boolean(e.target.checked))}
              />
              Require support automatically for multi-market requests
            </label>
          </div>

          <div className="kp-rules-section">
            <div className="kp-rules-section-title">Market Capsule Overrides</div>
            <div className="kp-rules-grid">
              {INTAKE_RULE_MARKETS.map((market) => (
                <div className="kp-rules-field" key={market}>
                  <label>{market}</label>
                  <select
                    value={cfg.assignment.marketCapsuleOverrides?.[market] || 'auto'}
                    onChange={(e) => update(['assignment', 'marketCapsuleOverrides', market], e.target.value)}
                  >
                    <option value="auto">Auto (default logic)</option>
                    <option value="Capsule I">Capsule I</option>
                    <option value="Capsule II">Capsule II</option>
                  </select>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="kp-rules-footer">
          <div className="kp-rules-help">Changes apply to future intake reassessments in this browser after you save.</div>
          <div className="kp-rules-actions">
            <button className="kp-rules-btn-danger" onClick={handleReset}>Reset to defaults</button>
            <button className="kp-rules-btn-secondary" onClick={handleCancel}>Cancel</button>
            <button className="kp-rules-btn-primary" onClick={handleSave}>Save rules</button>
          </div>
        </div>
      </div>
    </div>
  );
}
