'use client';

export default function RubricPromptModal({ open, onUpload, onUseDefault, onClose }) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rubric-prompt-title"
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(15,23,42,0.55)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 9999, padding: 24,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff', borderRadius: 14,
          maxWidth: 520, width: '100%',
          padding: '28px 28px 24px',
          boxShadow: '0 20px 60px rgba(15,23,42,0.25)',
          border: '1px solid rgba(15,23,42,0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <span style={{ fontSize: 22 }}>🎯</span>
          <h2 id="rubric-prompt-title" style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>
            Do you have a scoring rubric?
          </h2>
        </div>
        <p style={{ margin: '8px 0 18px', color: '#475569', fontSize: 14, lineHeight: 1.5 }}>
          If the client provided their own scoring rubric (criteria + weights), upload it now and
          I'll score the response against <em>their</em> criteria. Otherwise I'll use the default
          QA job-aid metrics.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button
            type="button"
            onClick={onUpload}
            style={{
              background: '#0f3a82', color: '#fff', border: 'none',
              borderRadius: 8, padding: '10px 14px',
              fontSize: 14, fontWeight: 600, cursor: 'pointer', textAlign: 'left',
            }}
          >
            📎 Upload rubric file&nbsp;&nbsp;
            <span style={{ opacity: 0.8, fontWeight: 400 }}>(recommended)</span>
          </button>
          <button
            type="button"
            onClick={onUseDefault}
            style={{
              background: '#f1f5f9', color: '#0f172a',
              border: '1px solid #cbd5e1', borderRadius: 8,
              padding: '10px 14px', fontSize: 14, fontWeight: 500,
              cursor: 'pointer', textAlign: 'left',
            }}
          >
            📐 Use default metrics&nbsp;&nbsp;
            <span style={{ opacity: 0.7, fontWeight: 400 }}>(QA job aid)</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'transparent', color: '#64748b', border: 'none',
              padding: '4px 6px', fontSize: 13, cursor: 'pointer',
              alignSelf: 'flex-end', marginTop: 4,
            }}
          >
            Decide later
          </button>
        </div>
      </div>
    </div>
  );
}
