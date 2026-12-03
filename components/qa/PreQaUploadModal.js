'use client';

export default function PreQaUploadModal({
  open,
  candidates = [],
  allSessions = {},
  selectedRef,
  deletingRef = null,
  fileName = '',
  onSelectRef,
  onDeleteRef,
  onConfirmPreQa,
  onUseReference,
  onSkip,
  onClose,
}) {
  if (!open) return null;
  return (
    <div className="upqa-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="upqa-modal" onClick={(e) => e.stopPropagation()}>
        <div className="upqa-header">
          <div className="upqa-header-title">Document Upload — Pre-QA Check</div>
          <div className="upqa-header-file">
            {fileName ? `"${fileName}" — ` : ''}Link this upload to a prior QA baseline or save it as the new pre-QA reference.
          </div>
        </div>
        <div className="upqa-body">
          <div className="upqa-question">
            Is this document a Pre-QA original draft that should be saved as a reference for future reviews?
          </div>
          <div className="upqa-btn-row">
            <button className="upqa-btn yes" onClick={onConfirmPreQa}>Yes — Save as Pre-QA</button>
            <button className="upqa-btn cancel" onClick={onSkip}>Skip</button>
          </div>

          {candidates.length > 0 && (
            <>
              <hr className="upqa-divider" />
              <div className="upqa-ref-label">Or use a previous Pre-QA file as reference:</div>
              <div className="upqa-file-list">
                {candidates.map(({ filename, score }) => (
                  <div
                    key={filename}
                    className={`upqa-file-option${selectedRef === filename ? ' active' : ''}`}
                    onClick={() => onSelectRef(filename)}
                  >
                    <span className="upqa-file-icon">PDF</span>
                    <div className="upqa-file-main">
                      <div className="upqa-file-name">{filename}</div>
                      <div className="upqa-file-match">{Math.round(score * 100)}% filename similarity</div>
                    </div>
                    {onDeleteRef && (
                      <button
                        className="upqa-file-delete"
                        type="button"
                        disabled={deletingRef === filename}
                        onClick={(e) => { e.stopPropagation(); onDeleteRef(filename); }}
                      >
                        {deletingRef === filename ? 'Deleting…' : 'Delete'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <button className="upqa-select-btn" disabled={!selectedRef} onClick={onUseReference}>
                Use Selected File as Pre-QA Reference
              </button>
            </>
          )}

          {candidates.length === 0 && Object.keys(allSessions).filter((k) => k !== fileName).length > 0 && (
            <>
              <hr className="upqa-divider" />
              <div className="upqa-ref-label">Select any previous Pre-QA file as reference:</div>
              <div className="upqa-file-list">
                {Object.keys(allSessions)
                  .filter((k) => k !== fileName)
                  .map((name) => (
                    <div
                      key={name}
                      className={`upqa-file-option${selectedRef === name ? ' active' : ''}`}
                      onClick={() => onSelectRef(name)}
                    >
                      <span className="upqa-file-icon">📄</span>
                      <div className="upqa-file-main">
                        <div className="upqa-file-name">{name}</div>
                      </div>
                    </div>
                  ))}
              </div>
              <button className="upqa-select-btn" disabled={!selectedRef} onClick={onUseReference}>
                Use Selected File as Pre-QA Reference
              </button>
            </>
          )}

          {candidates.length === 0 && Object.keys(allSessions).filter((k) => k !== fileName).length === 0 && (
            <>
              <hr className="upqa-divider" />
              <div className="upqa-ref-label">No similar reference files were found.</div>
              <div className="upqa-no-refs">You can still save this upload as the new pre-QA baseline or continue without reference history.</div>
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
            <button className="upqa-btn cancel" onClick={onClose}>Cancel</button>
          </div>
        </div>
      </div>
    </div>
  );
}
