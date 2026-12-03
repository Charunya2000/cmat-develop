'use client';

import { useState, useRef, useEffect } from 'react';
import { AGENT_CONFIG } from '../../lib/agentConfig';

export default function InputBar({ agentKey, isLoading, onSend, onAttach, promptDraft, hidden }) {
  const cfg = AGENT_CONFIG[agentKey];
  const [text, setText] = useState('');
  const textareaRef = useRef(null);

  const autoResize = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 140) + 'px';
  };

  useEffect(() => {
    if (!promptDraft?.id) return;
    setText(promptDraft.text);
    requestAnimationFrame(() => {
      autoResize();
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = promptDraft.text.length;
      el.setSelectionRange(pos, pos);
    });
  }, [promptDraft]);

  const handleSend = () => {
    const val = text.trim();
    if (!val || isLoading) return;
    onSend(val);
    setText('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
  };

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className={`kp-input-area${hidden ? ' hidden-for-reader' : ''}`}>
      <div className="kp-input-wrap">
        <textarea
          ref={textareaRef}
          className="kp-textarea"
          rows={1}
          placeholder={cfg.placeholder}
          value={text}
          onChange={(e) => { setText(e.target.value); autoResize(); }}
          onKeyDown={handleKey}
          tabIndex={hidden ? -1 : 0}
        />
        <div className="kp-input-actions">
          <button className="kp-attach-btn" onClick={onAttach} title="Attach file" tabIndex={hidden ? -1 : 0}>📎</button>
          <button
            className="kp-send-btn"
            onClick={handleSend}
            disabled={isLoading || !text.trim()}
            title="Send"
            tabIndex={hidden ? -1 : 0}
          >
            ➤
          </button>
        </div>
      </div>
      <div className="kp-input-hint">Enter to send · Shift+Enter for new line</div>
    </div>
  );
}
