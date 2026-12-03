'use client';

import { useRef, useEffect, useState } from 'react';
import GreetingCard from './GreetingCard';

const THINKING_STEPS = {
  intake: ['Reading uploaded files', 'Extracting profile fields', 'Matching consultant fit', 'Drafting recommendation'],
  qa:     ['Reading selected question', 'Checking style and clarity', 'Applying QA rules', 'Preparing suggestions'],
  score:  ['Inspecting workbook structure', 'Extracting Q/A pairs', 'Scoring rubric dimensions', 'Drafting scoring summary'],
};

function ThinkingStream({ agentKey, snippets = [] }) {
  const steps = THINKING_STEPS[agentKey] || THINKING_STEPS.score;
  const tick = useTick(420);
  const spinner = ['|', '/', '-', '\\'][tick % 4];
  const visibleCount = Math.max(1, Math.min(steps.length, 1 + Math.floor(tick / 3)));
  const liveText = `${spinner} ${steps[Math.min(steps.length - 1, Math.floor(tick / 3))]}...`;
  const liveSnippets = snippets.slice(-3);

  return (
    <div className="kp-thinking">
      <div className="kp-thinking-live">{liveText}</div>
      <div className="kp-thinking-steps">
        {steps.slice(0, visibleCount).map((step, i) => (
          <div key={i} className="kp-thinking-step">
            <span className="kp-thinking-step-dot" />
            <span>{step}</span>
          </div>
        ))}
      </div>
      {liveSnippets.length > 0 && (
        <div className="kp-thinking-snippets">
          {liveSnippets.map((s, i) => (
            <div key={i} className="kp-thinking-snippet">
              <span className="kp-thinking-snippet-dot" />
              <span>{s}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function useTick(ms) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((v) => v + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

// Simple inline markdown renderer for message bubbles
function renderMarkdown(text) {
  if (!text) return null;
  const lines = String(text).split('\n');
  const result = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Heading
    if (/^#{1,3}\s/.test(line)) {
      const level = line.match(/^(#+)/)[1].length;
      const content = line.replace(/^#+\s*/, '');
      result.push(<div key={i} style={{ fontWeight: 700, fontSize: level === 1 ? 16 : level === 2 ? 14.5 : 13, marginTop: 10, marginBottom: 4, color: 'var(--kp-blue-dark)' }}>{content}</div>);
      i++; continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      result.push(<hr key={i} style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '10px 0' }} />);
      i++; continue;
    }

    // Bullet list
    if (/^[-*•]\s/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s/.test(lines[i])) {
        items.push(<li key={i} style={{ marginBottom: 4 }}><FormattedLine text={lines[i].replace(/^[-*•]\s/, '')} /></li>);
        i++;
      }
      result.push(<ul key={`ul-${i}`} style={{ paddingLeft: 20, margin: '6px 0' }}>{items}</ul>);
      continue;
    }

    // Numbered list
    if (/^\d+\.\s/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i])) {
        items.push(<li key={i} style={{ marginBottom: 4 }}><FormattedLine text={lines[i].replace(/^\d+\.\s/, '')} /></li>);
        i++;
      }
      result.push(<ol key={`ol-${i}`} style={{ paddingLeft: 20, margin: '6px 0' }}>{items}</ol>);
      continue;
    }

    // Empty line
    if (!line.trim()) { result.push(<div key={i} style={{ height: 8 }} />); i++; continue; }

    // Normal paragraph line
    result.push(<p key={i} style={{ margin: 0, lineHeight: 1.6 }}><FormattedLine text={line} /></p>);
    i++;
  }
  return result;
}

function FormattedLine({ text }) {
  const parts = text.split(/(\*\*.*?\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>;
        if (p.startsWith('`') && p.endsWith('`')) return <code key={i} style={{ background: '#F1F5F9', padding: '1px 5px', borderRadius: 4, fontSize: 13 }}>{p.slice(1, -1)}</code>;
        return <span key={i}>{p}</span>;
      })}
    </>
  );
}

function MessageBubble({ message, onPromptClick }) {
  const isUser = message.role === 'user';
  const suggestedPrompts = message.suggestedPrompts || [];

  return (
    <div className={`kp-msg ${isUser ? 'user' : 'assistant'}`}>
      {!isUser && (
        <div className="kp-msg-avatar">🤖</div>
      )}
      <div className="kp-msg-content">
        <div className="kp-bubble">
          {isUser
            ? <span style={{ whiteSpace: 'pre-wrap' }}>{message.content}</span>
            : renderMarkdown(message.content)
          }
        </div>
        {suggestedPrompts.length > 0 && (
          <div className="kp-suggested-prompts">
            {suggestedPrompts.map((prompt) => (
              <button
                key={prompt}
                className="kp-suggested-prompt-btn"
                onClick={() => onPromptClick?.(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>
        )}
        {message.time && <div className="kp-msg-time">{message.time}</div>}
      </div>
      {isUser && <div className="kp-msg-avatar user">U</div>}
    </div>
  );
}

export default function MessageList({
  agentKey,
  messages = [],
  isLoading,
  thinkingSnippets = [],
  onPromptClick,
  uploadedFile,
  onRemoveFile,
}) {
  const bottomRef = useRef(null);
  const containerRef = useRef(null);

  useEffect(() => {
    if (containerRef.current) containerRef.current.scrollTop = 0;
  }, [agentKey]);

  useEffect(() => {
    if (isLoading) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [isLoading]);

  return (
    <div className="kp-messages" ref={containerRef}>
      <GreetingCard
        agentKey={agentKey}
        uploadedFile={uploadedFile}
        onRemoveFile={onRemoveFile}
      />
      {messages.filter((m) => !m.hidden).map((m) => (
        <MessageBubble key={m.id} message={m} onPromptClick={onPromptClick} />
      ))}
      {isLoading && (
        <div className="kp-msg assistant">
          <div className="kp-msg-avatar">🤖</div>
          <div className="kp-msg-content">
            <div className="kp-bubble">
              <ThinkingStream agentKey={agentKey} snippets={thinkingSnippets} />
            </div>
          </div>
        </div>
      )}
      <div ref={bottomRef} />
    </div>
  );
}
