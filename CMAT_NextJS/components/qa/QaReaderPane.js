'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  parseFilesWithBackend,
  answerCustomQaQuestion,
  addWordComments,
  loadQaSessions,
  compareQaReviews,
} from '../../src/intake/llmClient.js';
import { runQaReview } from '../../src/qa/qaEngine.js';

// ── Helpers ────────────────────────────────────────────────────────────────

const fileListSignature = (files = []) =>
  (files || []).map((f) => `${f?.name || ''}:${f?.size || 0}`).join('|');

const SEVERITY_COLOR = { High: '#DC2626', Medium: '#D97706', Low: '#059669' };
const SEVERITY_BG = { High: '#FEF2F2', Medium: '#FFFBEB', Low: '#F0FDF4' };
const RESPONSE_LINE_RE = /^(\*+\s*)?(.*?response)\s*:\s*(.*)/i;

function normalizeInlineLetteredList(text = '') {
  const source = String(text || '').replace(/\r\n/g, '\n');
  const markers = source.match(/\b[a-z]\)\s+/gi) || [];
  if (markers.length < 2) return source.trim();
  const splitByMarkers = source.replace(/\s+([a-z])\)\s+/gi, '\n$1) ');
  return splitByMarkers
    .replace(
      /(^|\n)([a-z]\)\s+[^.\n]{8,140}?)(\s+)([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\s+(?:is|are|was|were|uses|use|supports|provides|offers|will|can)\b)/gm,
      '$1$2\n$4'
    )
    .replace(/(^|\n)\s*([a-z]\))\s+/gi, '$1$2 ')
    .trim();
}

function normalizeParsedQaItems(items = []) {
  return items.map((item) => ({
    ...item,
    question: String(item.question || '').trim(),
    responses: (item.responses || []).map((r) => ({
      ...r,
      value: normalizeInlineLetteredList(r.value || ''),
    })),
    comments: normalizeInlineLetteredList(item.comments || ''),
  }));
}

function extractQaItems(rawText = '') {
  const lines = rawText.split('\n');
  const items = [];

  if (lines.some((l) => /^Q\d+:/i.test(l.trim()))) {
    let current = null;
    let activeResponseIndex = -1;
    let readingComments = false;
    for (const line of lines) {
      const t = line.trim();
      if (t === '---') {
        if (current) { items.push(current); current = null; }
        activeResponseIndex = -1;
        readingComments = false;
        continue;
      }
      if (!t || t.startsWith('##')) continue;
      const qMatch = t.match(/^Q(\d+):\s*(.*)/i);
      const cMatch = t.match(/^Comments:\s*(.*)/i);
      const rMatch = t.match(RESPONSE_LINE_RE);
      if (qMatch) {
        if (current) items.push(current);
        current = { id: Number(qMatch[1]), question: qMatch[2].trim(), responses: [], comments: '' };
        activeResponseIndex = -1;
        readingComments = false;
      } else if (cMatch && current) {
        current.comments = cMatch[1].trim();
        activeResponseIndex = -1;
        readingComments = true;
      } else if (rMatch && current) {
        const label = rMatch[2].trim();
        const value = rMatch[3].trim();
        current.responses.push({ label, value });
        activeResponseIndex = current.responses.length - 1;
        readingComments = false;
      } else if (current) {
        if (readingComments) {
          current.comments = current.comments ? `${current.comments}\n${t}` : t;
        } else if (activeResponseIndex >= 0) {
          const prev = current.responses[activeResponseIndex].value || '';
          current.responses[activeResponseIndex].value = prev ? `${prev}\n${t}` : t;
        }
      }
    }
    if (current) items.push(current);
    if (items.length) return normalizeParsedQaItems(items);
  }

  if (lines.some((l) => l.includes(' | '))) {
    let headerCols = null;
    let qIdx = -1, rIdxs = [], cIdx = -1;
    let itemId = 0;
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('##')) { headerCols = null; qIdx = -1; rIdxs = []; cIdx = -1; continue; }
      const cols = t.split('|').map((c) => c.trim());
      if (!headerCols) {
        headerCols = cols.map((c) => c.replace(/\*/g, '').trim());
        qIdx = headerCols.findIndex((h) => /^question$/i.test(h));
        rIdxs = headerCols.map((h, i) => (/response/i.test(h) ? { i, label: h } : null)).filter(Boolean);
        cIdx = headerCols.findIndex((h) => /^comments?$/i.test(h));
        continue;
      }
      const q = qIdx >= 0 ? (cols[qIdx] || '') : '';
      const responses = rIdxs.map(({ i, label }) => ({ label, value: cols[i] || '' }));
      const c = cIdx >= 0 ? (cols[cIdx] || '') : '';
      if (q || responses.some((r) => r.value)) {
        items.push({ id: ++itemId, question: q, responses, comments: c });
      }
    }
    if (items.length) return normalizeParsedQaItems(items);
  }

  let current = null;
  let fallbackId = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const isQ = /^(\d+[.):]|\bQ\s*\d*\s*[.):])/.test(t) && (t.endsWith('?') || t.length > 30);
    if (isQ) {
      if (current) items.push(current);
      current = {
        id: ++fallbackId,
        question: t.replace(/^(\d+[.):]|\bQ\s*\d*\s*[.):]\s*)/i, '').trim(),
        responses: [],
        comments: '',
      };
    } else if (current && t.length > 5) {
      if (current.responses.length === 0) current.responses.push({ label: 'Response', value: '' });
      current.responses[0].value += (current.responses[0].value ? ' ' : '') + t;
    }
  }
  if (current) items.push(current);
  return normalizeParsedQaItems(items);
}

function normalizeQaItems(items = []) {
  return items.map((item, index) => ({
    ...item,
    sourceId: item.id,
    id: `qa-${index + 1}`,
    displayNumber: index + 1,
  }));
}

function isLessAttention(item) {
  const responseText = (item.responses || []).map((r) => r.value || '').join(' ').trim();
  if (!responseText) return false;
  const lines = responseText.split(/\n/).filter(Boolean);
  const words = responseText.split(/\s+/).filter(Boolean).length;
  return lines.length === 1 && words <= 15;
}

const QA_STATUS = { TODO: 'todo', FLAGGED: 'flagged', COMPLETED: 'completed' };
const QA_STATUS_LABELS = {
  [QA_STATUS.TODO]: 'Not reviewed',
  [QA_STATUS.FLAGGED]: 'Flagged',
  [QA_STATUS.COMPLETED]: 'Completed',
};
const QA_READER_STATE_CACHE = new Map();

function qaItemStatus(statusById, itemId) { return statusById[itemId] || QA_STATUS.TODO; }

function buildRawTextFromQaItems(items = []) {
  return (items || [])
    .map((item) => {
      const responseText = (item.responses || [])
        .map((r, i) => `${r.label || `Response ${i + 1}`}: ${r.value || ''}`)
        .join('\n');
      return `Q${item.displayNumber || item.id}: ${item.question || ''}\n${responseText}`.trim();
    })
    .join('\n\n---\n\n');
}

function inferQaStatusFromReview(answer = '', item, issues = []) {
  const lower = answer.toLowerCase();
  if (/needs edits|needs sme|needs input|not ready|risk|flag|missing|incomplete|does not answer|unsupported claim/.test(lower)) {
    return QA_STATUS.FLAGGED;
  }
  if (relevantQaIssues(item, issues).some((issue) => issue.severity === 'High' || issue.severity === 'Medium')) {
    return QA_STATUS.FLAGGED;
  }
  return QA_STATUS.COMPLETED;
}

function formatQaResponsesForReview(item) {
  const responses = item?.responses || [];
  if (!responses.length) return 'No response provided.';
  return responses
    .map((r, i) => `${r.label || `Response ${i + 1}`}: ${r.value?.trim() || 'No response provided.'}`)
    .join('\n\n');
}

function qaNearbyContext(items, activeId) {
  const index = items.findIndex((item) => item.id === activeId);
  if (index < 0) return [];
  return [items[index - 2], items[index - 1], items[index + 1], items[index + 2]]
    .filter(Boolean)
    .map((item) => ({
      id: item.displayNumber || item.id,
      question: item.question,
      responseLabels: (item.responses || []).map((r) => r.label).filter(Boolean),
    }));
}

function relevantQaIssues(item, issues = []) {
  const haystack = `${item?.question || ''}\n${formatQaResponsesForReview(item)}\n${item?.comments || ''}`.toLowerCase();
  return issues
    .filter((issue) => {
      const evidence = issue.evidence || [];
      return evidence.some((text) => text && haystack.includes(String(text).toLowerCase().slice(0, 80)));
    })
    .slice(0, 5);
}

function buildQaItemReviewRequest({ item, items, issues }) {
  const itemContext = {
    selectedItem: {
      id: item.displayNumber || item.id,
      question: item.question || '',
      responses: item.responses || [],
      comments: item.comments || '',
    },
    matchingRuleFindings: relevantQaIssues(item, issues),
  };
  const instruction = `Review the selected Kaiser Permanente CMAT RFP Q&A item as a question-scoped QA reviewer.
Use only the selected question, response variants, comments, nearby context, and existing rule-based QA findings.
Evaluate the response text that may become the final answer for: approved terminology and style-guide alignment, grammatical and punctuation issues, completeness against the question asked, and clarity/directness of the answer.
You may flag compliance-sensitive absolutes or risky wording if they appear in the response, but stay focused on the selected item rather than broad document strategy.
Do not review unrelated questions. Use nearby context only to understand continuity and avoid contradictions.
The parser may normalize Word/Excel list formatting; do not report missing bullets, list formatting, or line-break issues unless the response/comment text itself clearly contains a malformed list.
Do not flag spacing between a list and a following paragraph when the response is readable; only flag clear in-sentence spacing defects.
Return concise markdown using these exact sections and order:
1. **Style Guide Summary** - one sentence on whether this answer is ready for QA.
2. **Style guide terminology — [x/10]** - terminology, brand voice, tone, forbidden phrasing, and style-guide issues. Use 10/10 if clean.
3. **Grammatical Errors — [x/10]** - grammar, punctuation, spacing, capitalization, and sentence-level writing issues. Use 10/10 if clean.
4. **Completeness — [x/10]** - state what the answer covers, what the question still requires, and any clearly missing data or requested attachment/reference. Use 10/10 if fully responsive.
5. **Clarity — [x/10]** - directness, readability, organization, and whether the answer actually addresses the question being asked. Use 10/10 if clear and direct.
6. **Suggested revision** - provide a polished improved response only if needed; otherwise say 'No rewrite needed.' Suggested revision text must be plain text without markdown bold/italic markers.
7. **Final action** - one of: Ready for QA, Needs edits.
Keep each section specific to the selected answer. Do not invent facts, benefits, URLs, compliance positions, or operational details that are not present in the supplied context.`
  return { question: instruction, qaReview: itemContext, rawText: JSON.stringify(itemContext, null, 2) };
}

function primaryQaResponseIndex(item) {
  const responses = item?.responses || [];
  const populated = responses.findIndex((r) => String(r.value || '').trim());
  return populated >= 0 ? populated : 0;
}

function isRewriteRequest(text = '') {
  return /\b(rewrite|revise|edit|change|make|shorten|tighten|simplify|clarify|polish|improve|more concise|active voice)\b/i.test(text);
}

function buildQaScopedChatRequest({ item, items, issues, userText, chatHistory = [], rewrite = false }) {
  const responseIndex = primaryQaResponseIndex(item);
  const itemContext = {
    selectedItem: {
      id: item.displayNumber || item.id,
      question: item.question || '',
      responses: item.responses || [],
      comments: item.comments || '',
      responseBeingEdited: item.responses?.[responseIndex] || null,
    },
    matchingRuleFindings: relevantQaIssues(item, issues),
    chatHistory: chatHistory.slice(-6),
  };
  const instruction = rewrite
    ? [
        'You are a question-scoped KP CMAT style-guide editing agent.',
        'Rewrite only the selected response for the selected question.',
        'Apply only style-guide mechanics: grammar, punctuation/spacing, approved terminology, and active voice where appropriate.',
        'Preserve all factual meaning from the supplied response. Do not add facts, benefits, URLs, compliance positions, or operational details.',
        'Return plain text only. Do not use markdown bold/italic markers.',
        'Return only the rewritten response text. Do not include markdown headings, commentary, bullets, or explanations.',
        `User request: ${userText}`,
      ].join('\n')
    : [
        'You are a question-scoped KP CMAT style-guide assistant.',
        'Answer only about the selected question and selected response.',
        'Comment on style-guide mechanics only: approved terminology, grammar, punctuation/spacing, and voice/tone consistency.',
        'Do not provide broad content strategy, completeness coaching, or unrelated document recommendations unless explicitly requested.',
        'If the user asks for a rewrite, explain that you can draft one and it should be previewed before applying.',
        `User request: ${userText}`,
      ].join('\n');
  return { question: instruction, qaReview: itemContext, rawText: JSON.stringify(itemContext, null, 2), responseIndex };
}

function escapeRegexToken(text = '') {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedText(text, terms = []) {
  const source = String(text || '');
  const cleanedTerms = [...new Set((terms || []).map((t) => String(t || '').trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .slice(0, 12);
  if (!source || cleanedTerms.length === 0) return source;
  const pattern = new RegExp(`(${cleanedTerms.map(escapeRegexToken).join('|')})`, 'ig');
  const parts = source.split(pattern);
  if (parts.length <= 1) return source;
  return parts.map((part, index) => {
    if (!part) return null;
    const isMatch = cleanedTerms.some((t) => part.toLowerCase() === t.toLowerCase());
    return isMatch
      ? <mark key={index} className="qa-inline-highlight">{part}</mark>
      : <span key={index}>{part}</span>;
  });
}

function cleanSuggestedRevisionText(text = '') {
  let cleaned = String(text || '');
  cleaned = cleaned.replace(/^\s*#+\s*/gm, '');
  cleaned = cleaned.replace(/^\s*(?:\*\*)?\s*(revised response|suggested revision|rewrite)\s*:\s*(?:\*\*)?\s*$/gim, '');
  cleaned = cleaned.replace(/^\s*[-*]\s+/gm, '- ');
  cleaned = cleaned.replace(/\*\*([^*]+)\*\*/g, '$1');
  cleaned = cleaned.replace(/\*([^*\n]+)\*/g, '$1');
  cleaned = cleaned.replace(/`([^`]+)`/g, '$1');
  cleaned = cleaned.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return normalizeInlineLetteredList(cleaned);
}

function extractSuggestedRevision(text = '') {
  const source = String(text || '');
  if (!source.trim()) return '';
  const lines = source.split(/\r?\n/);
  let capturing = false;
  const captured = [];
  for (const raw of lines) {
    const line = String(raw || '');
    const trimmed = line.trim();
    if (!capturing) {
      const isSuggestionHeader = /^[\#\*\d\.\)\s]*(suggested revision|recommended patch|rewrite)[\*\:\s\-]*$/i.test(trimmed);
      if (isSuggestionHeader) {
        capturing = true;
      }
      continue;
    }
    if (/^[\#\*\d\.\)\s]*(final action|style findings|completeness|compliance|risk|next step|summary)[\*\:\s\-]*/i.test(trimmed)) {
      break;
    }
    if (/^\d+[\.\)]\s+\*\*/.test(trimmed)) break;
    if (!trimmed) { if (captured.length) captured.push(''); continue; }
    captured.push(trimmed);
  }
  const result = cleanSuggestedRevisionText(captured.join('\n'));
  if (/^no rewrite needed\.?$/i.test(result.trim())) return '';
  return result;
}

const FINDING_TAG_CLASS = {
  terminology: 'style', style: 'style', 'style guide': 'style',
  tone: 'tone', voice: 'tone', 'voice and tone': 'tone',
  formatting: 'format', punctuation: 'format', 'punctuation/spacing': 'format',
  clarity: 'content', 'content quality': 'content', 'customer-specific': 'content',
  compliance: 'compliance', 'compliance / risk': 'compliance', legal: 'compliance',
  completeness: 'completeness',
};

function tagClassFor(label) {
  const lower = label.toLowerCase();
  for (const [key, cls] of Object.entries(FINDING_TAG_CLASS)) {
    if (lower.includes(key)) return cls;
  }
  return 'style';
}

const FINDING_COLORS = [
  { bg: '#EEF2FF', border: '#C7D2FE', text: '#4338CA' },
  { bg: '#FEF3C7', border: '#FDE68A', text: '#92400E' },
  { bg: '#F0F9FF', border: '#BAE6FD', text: '#0369A1' },
  { bg: '#FEF2F2', border: '#FECACA', text: '#B91C1C' },
  { bg: '#F0FDF4', border: '#BBF7D0', text: '#166534' },
];

function renderLlmMarkdown(text) {
  if (!text) return null;
  const renderInline = (str) => {
    const parts = [];
    const re = /(\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|\*(.+?)\*)/g;
    let last = 0;
    let match;
    while ((match = re.exec(str)) !== null) {
      if (match.index > last) parts.push(str.slice(last, match.index));
      if (match[2]) parts.push(<strong key={match.index}><em>{match[2]}</em></strong>);
      else if (match[3]) parts.push(<strong key={match.index}>{match[3]}</strong>);
      else if (match[4]) parts.push(<em key={match.index}>{match[4]}</em>);
      last = match.index + match[0].length;
    }
    if (last < str.length) parts.push(str.slice(last));
    return parts;
  };
  return text.split(/\n{2,}/).map((block, blockIndex) => {
    const trimmed = block.trim();
    if (!trimmed) return null;
    const headerMatch = trimmed.match(/^\*\*([^*]+?)\*\*\s*:?\s*$/);
    if (headerMatch) return <div key={blockIndex} className="llm-section-header">{headerMatch[1]}</div>;
    const headerBodyMatch = trimmed.match(/^\*\*([^*]+?)\*\*\s*:\s*([\s\S]+)/);
    if (headerBodyMatch) {
      const label = headerBodyMatch[1];
      const body = headerBodyMatch[2].trim();
      const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
      const isList = lines.every((l) => l.startsWith('-'));
      return (
        <div key={blockIndex} className="llm-block">
          <div className="llm-section-header">{label}</div>
          {isList ? (
            <ul className="llm-list">
              {lines.map((l, li) => <li key={li}>{renderInline(l.replace(/^-\s*/, ''))}</li>)}
            </ul>
          ) : (
            lines.map((l, li) => {
              if (l.startsWith('- ')) return <div key={li} className="llm-list-item">- {renderInline(l.slice(2))}</div>;
              return <p key={li} className="llm-para">{renderInline(l)}</p>;
            })
          )}
        </div>
      );
    }
    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.every((l) => l.startsWith('- '))) {
      return <ul key={blockIndex} className="llm-list">{lines.map((l, li) => <li key={li}>{renderInline(l.slice(2))}</li>)}</ul>;
    }
    if (lines.some((l) => l.startsWith('- '))) {
      return (
        <div key={blockIndex} className="llm-block">
          {lines.map((l, li) =>
            l.startsWith('- ')
              ? <div key={li} className="llm-list-item">- {renderInline(l.slice(2))}</div>
              : <p key={li} className="llm-para">{renderInline(l)}</p>
          )}
        </div>
      );
    }
    return <p key={blockIndex} className="llm-para">{renderInline(trimmed)}</p>;
  });
}

function FindingAccordion({ num, label, colorIdx, defaultOpen, finding, onFindingHoverStart, onFindingHoverEnd, children }) {
  const [open, setOpen] = useState(defaultOpen || false);
  const color = FINDING_COLORS[colorIdx % FINDING_COLORS.length];
  return (
    <div
      className={`sg-finding${open ? ' open' : ''}`}
      style={{ borderLeftColor: color.text }}
      onMouseEnter={() => onFindingHoverStart?.(finding)}
      onMouseLeave={() => onFindingHoverEnd?.()}
    >
      <button className="sg-finding-header" onClick={() => setOpen(!open)} type="button">
        <div className="sg-finding-num" style={{ background: color.text }}>{num}</div>
        <div className="sg-finding-label">{label}</div>
        <span className="sg-finding-chevron">{open ? '▾' : '▸'}</span>
      </button>
      {open && <div className="sg-finding-body">{children}</div>}
    </div>
  );
}

function renderLlmFindings(text, options = {}) {
  if (!text) return null;
  const { onFindingHoverStart, onFindingHoverEnd } = options;
  const normalizedText = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/([^\n])\s+(\d+[\.\)]\s+\*\*[^*]+\*\*)/g, '$1\n$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const renderInline = (str) => {
    const parts = [];
    const re = /(\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|\*(.+?)\*)/g;
    let last = 0;
    let match;
    while ((match = re.exec(str)) !== null) {
      if (match.index > last) parts.push(str.slice(last, match.index));
      if (match[2]) parts.push(<strong key={match.index}><em>{match[2]}</em></strong>);
      else if (match[3]) parts.push(<strong key={match.index}>{match[3]}</strong>);
      else if (match[4]) parts.push(<em key={match.index}>{match[4]}</em>);
      last = match.index + match[0].length;
    }
    if (last < str.length) parts.push(str.slice(last));
    return parts;
  };

  const stripStars = (s) => s.replace(/\*+/g, '').trim();
  const inlineNumberedSections = [...normalizedText.matchAll(/(?:^|\n)\s*(\d+)[\.\)]\s+\*\*([^*]+)\*\*\s*([\s\S]*?)(?=(?:\n\s*\d+[\.\)]\s+\*\*|$))/g)];
  const sections = inlineNumberedSections.length
    ? inlineNumberedSections.map((m) => `### ${m[1]}. **${m[2]}**\n${m[3].trim()}`)
    : normalizedText.split(/(?=^###?\s|\n###?\s)/m).map((s) => s.trim()).filter(Boolean);

  const findings = [];
  let summaryText = null;

  for (const section of sections) {
    const headerMatch = section.match(/^###?\s*(\d+)[\.\)]\s*([\s\S]*)/);
    if (headerMatch) {
      const rest = headerMatch[2].trim();
      const firstLineEnd = rest.indexOf('\n');
      const firstLine = firstLineEnd > -1 ? rest.slice(0, firstLineEnd) : rest;
      const body = firstLineEnd > -1 ? rest.slice(firstLineEnd + 1).trim() : '';
      findings.push({ num: parseInt(headerMatch[1]), label: stripStars(firstLine).replace(/:$/, ''), body });
      continue;
    }
    const labelMatch = section.match(/^###?\s*([\s\S]*)/);
    if (labelMatch && !labelMatch[1].includes('###')) {
      const rest = labelMatch[1].trim();
      const firstLineEnd = rest.indexOf('\n');
      const firstLine = firstLineEnd > -1 ? rest.slice(0, firstLineEnd) : rest;
      const body = firstLineEnd > -1 ? rest.slice(firstLineEnd + 1).trim() : '';
      const label = stripStars(firstLine).replace(/:$/, '');
      if (/summary|overall/i.test(label) && findings.length === 0) {
        summaryText = body || label;
      } else {
        findings.push({ num: findings.length + 1, label, body });
      }
      continue;
    }
    if (findings.length === 0 && section.length < 500) {
      summaryText = stripStars(section.replace(/^###?\s*/, ''));
    }
  }

  if (findings.length === 0) return renderLlmMarkdown(normalizedText);

  let summary = null;
  const realFindings = [];
  for (const f of findings) {
    if (/summary|overall/i.test(f.label.toLowerCase()) && realFindings.length === 0) {
      summary = f;
    } else {
      realFindings.push(f);
    }
  }

  return (
    <>
      {(summary || summaryText) && (
        <div className="sg-summary-chip">
          {renderInline(summary ? (summary.body || summary.label) : summaryText)}
        </div>
      )}
      {realFindings.map((f, idx) => {
        const normalizedBody = normalizeInlineLetteredList(String(f.body || '')).replace(/\s+-\s+\*\*/g, '\n- **');
        const bodyLines = normalizedBody.split('\n').map((l) => l.trim()).filter(Boolean);
        const colorIdx = idx % 5;
        return (
          <FindingAccordion
            key={idx}
            num={idx + 1}
            label={f.label}
            colorIdx={colorIdx}
            defaultOpen={idx === 0}
            finding={f}
            onFindingHoverStart={onFindingHoverStart}
            onFindingHoverEnd={onFindingHoverEnd}
          >
            {bodyLines.map((line, li) => {
              const cleaned = line.replace(/^[-•]\s*/, '');
              if (line.startsWith('- ') || line.startsWith('• ')) return <div key={li} className="sg-finding-bullet">• {renderInline(cleaned)}</div>;
              if (/^[a-z]\)\s+/i.test(line)) return <div key={li} className="sg-finding-bullet">• {renderInline(line)}</div>;
              if (line.startsWith('> ')) return <div key={li} className="sg-finding-quote">{renderInline(line.slice(2))}</div>;
              return <div key={li} className="sg-finding-line">{renderInline(line)}</div>;
            })}
          </FindingAccordion>
        );
      })}
    </>
  );
}

// ── QaNavPane ──────────────────────────────────────────────────────────────

function QaNavPane({
  urgent, items, activeId, reviewedIds, statusById, userEditsById, highlightTermsById,
  autoRecommendationById, onSelect, onSetStatus, onEditFinalAnswer, onEditUserComment,
  onUseRecommendedText, onUseOriginalText, hasPreQaForFile, onShowPreQa, onCompare, comparingId,
  onReviewSummary,
}) {
  const GRID_PAGE = 25;
  const [statusFilter, setStatusFilter] = useState('all');
  const [gridOffset, setGridOffset] = useState(0);
  const [zoomItemId, setZoomItemId] = useState(null);
  const cardRefs = useRef({});
  const gridRefs = useRef({});
  const itemIdsKey = items.map((item) => item.id).join(',');

  useEffect(() => { setStatusFilter('all'); setGridOffset(0); }, [itemIdsKey]);

  // Keep grid window in sync with active selection
  useEffect(() => {
    if (!activeId) return;
    const idx = items.findIndex((item) => item.id === activeId);
    if (idx < 0) return;
    setGridOffset((prev) => {
      if (idx >= prev && idx < prev + GRID_PAGE) return prev;
      return Math.floor(idx / GRID_PAGE) * GRID_PAGE;
    });
  }, [activeId, itemIdsKey]);

  const counts = {
    all: items.length,
    [QA_STATUS.TODO]: items.filter((item) => qaItemStatus(statusById, item.id) === QA_STATUS.TODO).length,
    [QA_STATUS.FLAGGED]: items.filter((item) => qaItemStatus(statusById, item.id) === QA_STATUS.FLAGGED).length,
    [QA_STATUS.COMPLETED]: items.filter((item) => qaItemStatus(statusById, item.id) === QA_STATUS.COMPLETED).length,
  };
  const displayItems = statusFilter === 'all' ? items : items.filter((item) => qaItemStatus(statusById, item.id) === statusFilter);

  useEffect(() => {
    if (!displayItems.length) return;
    if (!activeId || !displayItems.some((item) => item.id === activeId)) {
      onSelect(displayItems[0].id);
    }
  }, [activeId, displayItems, onSelect]);

  const total = displayItems.length;
  const activeIndex = displayItems.findIndex((item) => item.id === activeId);
  const activeItem = displayItems.find((item) => item.id === activeId) || null;
  const zoomRec = zoomItemId ? autoRecommendationById[zoomItemId] : null;
  const zoomQItem = zoomItemId ? items.find((item) => item.id === zoomItemId) : null;

  const go = (offset) => {
    if (!displayItems.length) return;
    const currentIndex = activeIndex >= 0 ? activeIndex : 0;
    const nextIndex = Math.max(0, Math.min(displayItems.length - 1, currentIndex + offset));
    onSelect(displayItems[nextIndex].id);
  };

  useEffect(() => {
    if (!activeId) return;
    window.requestAnimationFrame(() => {
      cardRefs.current[activeId]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      gridRefs.current[activeId]?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    });
  }, [activeId, statusFilter, itemIdsKey]);

  const selectFromGrid = (id) => {
    if (!displayItems.some((item) => item.id === id)) setStatusFilter('all');
    onSelect(id);
  };

  return (
    <>
      {zoomRec && zoomQItem && (
        <div className="qa-zoom-overlay" onClick={() => setZoomItemId(null)}>
          <div className="qa-zoom-modal" onClick={(e) => e.stopPropagation()}>
            <div className="qa-zoom-modal-header">
              <div>
                <div className="qa-zoom-modal-title">AI Recommendation — Q{zoomQItem.displayNumber || zoomQItem.id}</div>
                <div className="qa-zoom-modal-subtitle">Side-by-side comparison · Original vs. AI Suggested</div>
              </div>
              <button className="qa-zoom-close" onClick={() => setZoomItemId(null)} title="Close">✕</button>
            </div>
            <div className="qa-zoom-body">
              <div className="qa-zoom-col">
                <div className="qa-zoom-col-header">
                  <span className="qa-zoom-col-label">Original</span>
                  <span className="qa-zoom-col-badge original">Current text</span>
                </div>
                <div className="qa-zoom-col-text">{zoomRec.original || 'No original response text.'}</div>
              </div>
              <div className="qa-zoom-col">
                <div className="qa-zoom-col-header">
                  <span className="qa-zoom-col-label">Suggested</span>
                  <span className="qa-zoom-col-badge suggested">AI revised</span>
                </div>
                <div className="qa-zoom-col-text">{zoomRec.suggested}</div>
              </div>
            </div>
            <div className="qa-zoom-footer">
              <span className="qa-zoom-footer-hint">Choose which version to use as the final answer for this question.</span>
              <button className="qa-zoom-action-btn primary" onClick={() => { onUseRecommendedText(zoomItemId); setZoomItemId(null); }}>Use suggested text</button>
              <button className="qa-zoom-action-btn secondary" onClick={() => { onUseOriginalText(zoomItemId); setZoomItemId(null); }}>Keep original</button>
              <button className="qa-zoom-action-btn ghost" onClick={() => setZoomItemId(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
      <div className="qa-nav-pane">
        <div className="qa-nav-header">
          <span className={`qa-nav-title ${urgent ? 'urgent' : 'calm'}`}>{urgent ? 'Immediate' : 'Less Attention'}</span>
          <span className="qa-nav-counter">{total} shown / {items.length}</span>
          <div className="qa-nav-btns">
            <button className="qa-nav-btn" title="Previous" onClick={() => go(-1)} disabled={total === 0 || activeIndex <= 0}>{'<'}</button>
            <button className="qa-nav-btn" title="Next" onClick={() => go(1)} disabled={total === 0 || activeIndex < 0 || activeIndex >= total - 1}>{'>'}</button>
          </div>
        </div>
        <div className="qa-nav-section-block">
          <div className="qa-nav-filter-row">
            <span className="qa-nav-filter-label">Status</span>
            <div className="qa-status-filters">
              {[
                ['all', 'All'],
                [QA_STATUS.TODO, QA_STATUS_LABELS[QA_STATUS.TODO]],
                [QA_STATUS.FLAGGED, QA_STATUS_LABELS[QA_STATUS.FLAGGED]],
                [QA_STATUS.COMPLETED, QA_STATUS_LABELS[QA_STATUS.COMPLETED]],
              ].map(([key, label]) => (
                <button
                  key={key}
                  className={`qa-status-filter${statusFilter === key ? ' active' : ''}`}
                  onClick={() => setStatusFilter(key)}
                >
                  {label} {counts[key]}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="qa-nav-section-block">
          <div className="qa-nav-section-label">Question map</div>
          <div className="qa-question-map-row">
            <button
              className="qa-qmap-scroll-btn"
              title="Previous 25"
              onClick={() => setGridOffset(Math.max(0, gridOffset - GRID_PAGE))}
              disabled={gridOffset === 0}
            >‹</button>
            <div className="qa-question-strip">
              {items.slice(gridOffset, gridOffset + GRID_PAGE).map((item) => {
                const st = qaItemStatus(statusById, item.id);
                return (
                  <button
                    key={item.id}
                    className={`qa-grid-box status-${st}${activeId === item.id ? ' active' : ''}`}
                    title={`Q${item.displayNumber || item.id} — ${QA_STATUS_LABELS[st]}`}
                    onClick={() => selectFromGrid(item.id)}
                    ref={(node) => { if (node) gridRefs.current[item.id] = node; }}
                  >
                    {item.displayNumber || item.id}
                  </button>
                );
              })}
            </div>
            <button
              className="qa-qmap-scroll-btn"
              title="Next 25"
              onClick={() => setGridOffset(Math.min(Math.max(0, items.length - GRID_PAGE), gridOffset + GRID_PAGE))}
              disabled={gridOffset + GRID_PAGE >= items.length}
            >›</button>
          </div>
          {items.length > 0 && (
            <div className="qa-qmap-counter">
              {gridOffset + 1}–{Math.min(gridOffset + GRID_PAGE, items.length)} of {items.length}
            </div>
          )}
        </div>
        <div className="qa-nav-body">
          {total === 0 ? (
            <div className="qa-nav-empty">No questions match this status filter.</div>
          ) : !activeItem ? (
            <div className="qa-nav-empty">Select a question from the map above to review.</div>
          ) : (() => {
            const item = activeItem;
            const status = qaItemStatus(statusById, item.id);
            const userEdits = userEditsById[item.id] || {};
            const highlightTerms = highlightTermsById[item.id] || [];
            return (
              <div className="qa-nav-card active open">
                <div className="qa-nav-section">
                  <div className="qa-nav-q-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span>Question · Q{item.displayNumber || item.id}</span>
                    <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                      {hasPreQaForFile && (
                        <button className="preqa-trigger-btn" onClick={() => onShowPreQa?.(item.id)}>PRE-QA</button>
                      )}
                      {hasPreQaForFile && (
                        <button className="compare-trigger-btn" disabled={comparingId === item.id} onClick={() => onCompare?.(item.id)}>
                          {comparingId === item.id ? '…' : 'COMPARE'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="qa-nav-q-text">{renderHighlightedText(item.question, highlightTerms)}</div>
                  {item.responses && item.responses.length > 0 ? (
                    item.responses.map((r, i) => (
                      <div key={i}>
                        <div className="qa-nav-a-label">{r.label}</div>
                        {r.value ? <div className="qa-nav-a-text">{renderHighlightedText(r.value, highlightTerms)}</div> : <div className="qa-nav-a-empty">No response provided</div>}
                      </div>
                    ))
                  ) : (
                    <div className="qa-nav-a-empty">No response provided</div>
                  )}
                  {item.comments && (
                    <>
                      <div className="qa-nav-a-label" style={{ color: '#D97706' }}>Source comments</div>
                      <div className="qa-nav-a-text" style={{ color: '#92400E', background: '#FFFBEB', padding: '5px 8px', borderRadius: 5 }}>{renderHighlightedText(item.comments, highlightTerms)}</div>
                    </>
                  )}
                  <div className="qa-nav-user-fields">
                    <div className="qa-nav-a-label">Final answer (for export)</div>
                    <textarea className="qa-nav-input qa-nav-answer-input" value={userEdits.finalAnswer || ''} placeholder="Add the final answer you want in the export." onChange={(e) => onEditFinalAnswer(item.id, e.target.value)} />
                    <div className="qa-nav-a-label">User comment (for export)</div>
                    <textarea className="qa-nav-input" value={userEdits.userComment || ''} placeholder="Add your reviewer note for this question." onChange={(e) => onEditUserComment(item.id, e.target.value)} />
                  </div>
                  {autoRecommendationById[item.id] && (
                    <div className="qa-auto-compare">
                      <div className="qa-auto-compare-title-row">
                        <div className="qa-auto-compare-title">AI Recommendation</div>
                        <button className="qa-zoom-btn" onClick={() => setZoomItemId(item.id)} title="Open full comparison view">⤢ Zoom</button>
                      </div>
                      <div className="qa-auto-compare-grid">
                        <div className="qa-auto-compare-col">
                          <div className="qa-auto-compare-label">Original</div>
                          <div className="qa-auto-compare-text">{autoRecommendationById[item.id].original || 'No original response text.'}</div>
                        </div>
                        <div className="qa-auto-compare-col">
                          <div className="qa-auto-compare-label">Suggested</div>
                          <div className="qa-auto-compare-text">{autoRecommendationById[item.id].suggested}</div>
                        </div>
                      </div>
                      <div className="qa-auto-compare-actions">
                        <button className="qa-rewrite-btn apply" onClick={() => onUseRecommendedText(item.id)}>Use recommended text</button>
                        <button className="qa-rewrite-btn" onClick={() => onUseOriginalText(item.id)}>Use original text</button>
                      </div>
                      <div className="qa-comments-hint" style={{ marginTop: 6 }}>
                        Current final answer uses: <strong>{String(userEdits.finalAnswer || '').trim() === String(autoRecommendationById[item.id].original || '').trim() ? 'Original' : 'Suggested'}</strong>
                      </div>
                    </div>
                  )}
                </div>
                <div className="qa-status-actions">
                  {[
                    [QA_STATUS.TODO, 'Not reviewed'],
                    [QA_STATUS.FLAGGED, 'Flag'],
                    [QA_STATUS.COMPLETED, 'Complete'],
                  ].map(([nextStatus, label]) => (
                    <button
                      key={nextStatus}
                      className={`qa-status-action qa-status-${nextStatus}${status === nextStatus ? ' active' : ''}`}
                      onClick={() => onSetStatus(item.id, nextStatus)}
                      title={`Mark Q${item.displayNumber || item.id} as ${QA_STATUS_LABELS[nextStatus]}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </>
  );
}

// ── QaDocView ──────────────────────────────────────────────────────────────

function QaDocView({ items, activeId, onSelect }) {
  return (
    <div className="qa-doc-scroll">
      <div className="qa-doc-paper">
        <div className="qa-doc-header">
          <div className="qa-doc-title">RFP Document — Questions &amp; Responses</div>
          <div className="qa-doc-meta">{items.length} item{items.length !== 1 ? 's' : ''} parsed</div>
        </div>
        {items.length === 0 && (
          <div className="qa-doc-empty">
            No question-response pairs detected.<br />
            Upload an Excel or Word file with structured columns (Question / Response).
          </div>
        )}
        {items.map((item) => (
          <div key={item.id} className={`qa-doc-item${activeId === item.id ? ' active' : ''}`} onClick={() => onSelect(item.id)}>
            <div className="qa-doc-item-num">Q{item.displayNumber || item.id}</div>
            <div className="qa-doc-item-body">
              <div className="qa-doc-q-label">Question</div>
              <div className="qa-doc-q-text">{item.question}</div>
              {item.responses && item.responses.length > 0 ? (
                item.responses.map((r, ri) => (
                  <div key={ri}>
                    <div className="qa-doc-a-label" style={{ marginTop: ri === 0 ? 12 : 10 }}>{r.label}</div>
                    {r.value ? <div className="qa-doc-a-text">{r.value}</div> : <div className="qa-doc-a-empty">No response provided</div>}
                  </div>
                ))
              ) : (
                <div className="qa-doc-a-empty">No response provided</div>
              )}
              {item.comments && (
                <>
                  <div className="qa-doc-a-label" style={{ marginTop: 12, color: '#D97706' }}>Comments</div>
                  <div className="qa-doc-a-text" style={{ color: '#92400E', background: '#FFFBEB', padding: '6px 8px', borderRadius: 6, marginTop: 4 }}>{item.comments}</div>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── QaCommentsView ─────────────────────────────────────────────────────────

function QaCommentsView({
  items, issues, itemComments, userEditsById, autoRecommendationById, activeId, width,
  chatById, chatKey, chatDraft, chatLoading, rewritePreview, onChatDraft, onSendScopedChat,
  onApplyRewrite, onCancelRewrite, onUseRecommendedText, onUseOriginalText,
  onReviewFindingHover, onReviewFindingLeave, exportToExcel, exportToWordWithComments,
  wordExportLoading, showOnboarding, onDismissOnboarding,
}) {
  const activeItem = items.find((i) => i.id === activeId) || null;
  const llmComment = activeId != null ? itemComments[activeId] : null;
  const activeEdits = activeId != null ? (userEditsById[activeId] || {}) : {};
  const autoRecommendation = activeId != null ? autoRecommendationById[activeId] : null;
  const chatMessages = chatById[chatKey] || [];

  const addUniquePrompt = (list, value) => { if (!value || list.includes(value)) return; list.push(value); };

  const buildReviewFollowUps = (reviewText = '', item = null) => {
    const prompts = [];
    const qNum = item?.displayNumber || item?.id || 'this question';
    const lower = String(reviewText || '').toLowerCase();
    addUniquePrompt(prompts, `Rewrite Q${qNum} in concise active voice with KP terminology.`);
    if (/style|voice|tone|terminology|readability|concise|punctuation|format/.test(lower)) {
      addUniquePrompt(prompts, `List the top 3 style issues in Q${qNum} and show the exact fix.`);
    }
    return prompts.slice(0, 4);
  };

  const buildIssueFollowUps = (sourceIssues = []) => {
    const prompts = [];
    addUniquePrompt(prompts, 'Summarize the top 3 edits needed before this document is ready.');
    const categoryText = sourceIssues.map((issue) => String(issue.category || '')).join(' ').toLowerCase();
    if (/style|tone|voice|terminology|format/.test(categoryText)) addUniquePrompt(prompts, 'Give me a style-only fix list I can apply quickly.');
    if (/compliance|risk|legal/.test(categoryText)) addUniquePrompt(prompts, 'List compliance/risk findings and safer replacement language.');
    if (/complete|completeness|content/.test(categoryText)) addUniquePrompt(prompts, 'Which answers are incomplete and what should be added?');
    return prompts.slice(0, 4);
  };

  if (activeItem) {
    const reviewPrompts = buildReviewFollowUps(llmComment, activeItem);
    return (
      <div className="qa-comments-scroll" style={{ width }}>
        <div className="qa-review-content">
          <div className="qa-comments-header">
            <div className="qa-comments-title-section">
              <div className="qa-comments-title">AI Review — Q{activeItem.displayNumber || activeItem.id}</div>
              <div className="qa-comments-hint">Style-guide first. Scoped to the selected question. Hover a finding to highlight exact matching phrases only.</div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button className="qa-export-btn" onClick={exportToWordWithComments} disabled={items.length === 0 || wordExportLoading} title="Add user comments to original Word document">
                {wordExportLoading ? 'Exporting…' : '💬 Export'}
              </button>
            </div>
          </div>
          {llmComment == null || llmComment === 'loading' ? (
            <div className="qa-comment-empty">
              <div className="kp-typing"><span /><span /><span /></div>
              <span>Reviewing with AI…</span>
            </div>
          ) : (
            <div className="llm-review-card">
              {renderLlmFindings(llmComment, { onFindingHoverStart: onReviewFindingHover, onFindingHoverEnd: onReviewFindingLeave })}
            </div>
          )}
        </div>
        <div className="qa-side-agent">
          <div className="qa-side-agent-title">Follow-up chat</div>
          <div className="qa-side-agent-hint">Continue directly from this review. Rewrites still preview before applying.</div>
          {reviewPrompts.length > 0 && (
            <div className="qa-followup-prompts">
              <div className="qa-followup-label">Suggested prompts</div>
              <div className="qa-followup-chip-row">
                {reviewPrompts.map((prompt, index) => (
                  <button key={index} className="qa-followup-chip" onClick={() => onSendScopedChat(chatKey, prompt)} disabled={chatLoading}>{prompt}</button>
                ))}
              </div>
            </div>
          )}
          {rewritePreview && (
            <div className="qa-rewrite-preview">
              <div className="qa-rewrite-preview-title">Preview rewrite for {rewritePreview.label}</div>
              <div className="qa-rewrite-preview-body">{rewritePreview.text}</div>
              <div className="qa-rewrite-actions">
                <button className="qa-rewrite-btn apply" onClick={() => onApplyRewrite(activeItem.id)}>Apply to selected response</button>
                <button className="qa-rewrite-btn" onClick={() => onCancelRewrite(activeItem.id)}>Discard</button>
              </div>
            </div>
          )}
          <div className="qa-side-chat-log">
            {chatMessages.length === 0 && <div className="qa-side-chat-empty">Try: "Make this more concise" or "Does this follow the style guide?"</div>}
            {chatMessages.map((m, i) => <div key={i} className={`qa-side-chat-msg ${m.role}`}>{m.content}</div>)}
            {chatLoading && <div className="qa-side-chat-msg assistant">Thinking…</div>}
          </div>
          <div className="qa-side-input-row">
            <textarea
              className="qa-side-input"
              value={chatDraft}
              placeholder="Ask about this question or request a rewrite…"
              rows={1}
              onChange={(e) => onChatDraft(chatKey, e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSendScopedChat(chatKey); } }}
            />
            <button className="qa-side-send" disabled={!String(chatDraft || '').trim() || chatLoading} onClick={() => onSendScopedChat(chatKey)}>Send</button>
          </div>
        </div>
      </div>
    );
  }

  const displayIssues = issues;
  const issuePrompts = buildIssueFollowUps(displayIssues);
  return (
    <div className="qa-comments-scroll" style={{ width }}>
      <div className="qa-review-content">
        <div className="qa-comments-header">
          <div className="qa-comments-title-section">
            <div className="qa-comments-title">AI Review — All Findings</div>
            <div className="qa-comments-hint">Select a question on the left for item-level review.</div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="qa-export-btn" onClick={exportToExcel} disabled={items.length === 0}>✓ Review &amp; Export</button>
            <button className="qa-export-btn" onClick={exportToWordWithComments} disabled={items.length === 0 || wordExportLoading}>
              {wordExportLoading ? 'Adding comments...' : 'Export Word Comments'}
            </button>
          </div>
        </div>
        {showOnboarding && (
          <div className="qa-onboarding-banner">
            <button className="qa-onboarding-close" onClick={onDismissOnboarding}>✕</button>
            💡 <strong>Pro tip:</strong> Use <strong>Chat</strong> to ask general questions about the document, or <strong>Document Reader</strong> to review each question with AI assistance.
          </div>
        )}
        {displayIssues.length === 0 && <div className="qa-comment-empty">Run a QA review in the Chat tab to see findings here.</div>}
        {displayIssues.map((issue, i) => (
          <div key={i} className="qa-comment-card" style={{ borderLeftColor: SEVERITY_COLOR[issue.severity] || '#6B7280' }}>
            <div className="qa-comment-card-header">
              <span className="qa-severity-badge" style={{ background: SEVERITY_BG[issue.severity] || '#F3F4F6', color: SEVERITY_COLOR[issue.severity] || '#6B7280' }}>{issue.severity}</span>
              <span className="qa-comment-category">{issue.category}</span>
            </div>
            <div className="qa-comment-title">{issue.title}</div>
            <div className="qa-comment-detail">{issue.detail}</div>
            {issue.evidence?.length > 0 && (
              <div className="qa-comment-evidence">
                {issue.evidence.slice(0, 2).map((e, ei) => <div key={ei} className="qa-comment-evidence-item">"{e}"</div>)}
              </div>
            )}
          </div>
        ))}
        <div className="qa-side-agent">
          <div className="qa-side-agent-title">Follow-up chat</div>
          <div className="qa-side-agent-hint">Ask anything about the uploaded document or its style-guide compliance.</div>
          {issuePrompts.length > 0 && (
            <div className="qa-followup-prompts">
              <div className="qa-followup-label">Suggested prompts</div>
              <div className="qa-followup-chip-row">
                {issuePrompts.map((prompt, index) => (
                  <button key={index} className="qa-followup-chip" onClick={() => onSendScopedChat(chatKey, prompt)} disabled={chatLoading}>{prompt}</button>
                ))}
              </div>
            </div>
          )}
          <div className="qa-side-chat-log">
            {chatMessages.length === 0 && <div className="qa-side-chat-empty">Try: "Summarize the key issues" or "What are the style-guide violations?"</div>}
            {chatMessages.map((m, i) => <div key={i} className={`qa-side-chat-msg ${m.role}`}>{m.content}</div>)}
            {chatLoading && <div className="qa-side-chat-msg assistant">Thinking…</div>}
          </div>
          <div className="qa-side-input-row">
            <textarea
              className="qa-side-input"
              value={chatDraft}
              placeholder="Ask about this document…"
              rows={1}
              onChange={(e) => onChatDraft(chatKey, e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSendScopedChat(chatKey); } }}
            />
            <button className="qa-side-send" disabled={!String(chatDraft || '').trim() || chatLoading} onClick={() => onSendScopedChat(chatKey)}>Send</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── QaReaderPane (main export) ─────────────────────────────────────────────

export default function QaReaderPane({ uploadedFiles, sessionKey }) {
  const [items, setItems] = useState([]);
  const [issues, setIssues] = useState([]);
  const [itemComments, setItemComments] = useState({});
  const [reviewedIds, setReviewedIds] = useState(new Set());
  const [statusById, setStatusById] = useState({});
  const [userEditsById, setUserEditsById] = useState({});
  const [findingHighlightTermsById, setFindingHighlightTermsById] = useState({});
  const [autoRecommendationById, setAutoRecommendationById] = useState({});
  const [activeId, setActiveId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState('immediate');
  const [reviewPaneWidth, setReviewPaneWidth] = useState(360);
  const [isResizingReviewPane, setIsResizingReviewPane] = useState(false);
  const [scopedChatById, setScopedChatById] = useState({});
  const [scopedDraftById, setScopedDraftById] = useState({});
  const [scopedLoadingById, setScopedLoadingById] = useState({});
  const [rewritePreviewById, setRewritePreviewById] = useState({});
  const [showOnboarding, setShowOnboarding] = useState(true);
  const [wordExportLoading, setWordExportLoading] = useState(false);
  const [previousSessionByFile, setPreviousSessionByFile] = useState({});
  const [isCurrentFilePreQa, setIsCurrentFilePreQa] = useState(false);
  const [preQaPopupId, setPreQaPopupId] = useState(null);
  const [comparePopupId, setComparePopupId] = useState(null);
  const [compareResult, setCompareResult] = useState(null);

  const qaCacheKey = useMemo(
    () => `${sessionKey || 'no-session'}::${fileListSignature(uploadedFiles || [])}`,
    [sessionKey, uploadedFiles]
  );

  const exportRows = items.map((item) => {
    const edits = userEditsById[item.id] || {};
    const finalAnswerInput = String(edits.finalAnswer || '').trim();
    const userCommentInput = String(edits.userComment || '').trim();
    const hasUserUpdate = Boolean(finalAnswerInput || userCommentInput);
    const defaultResponse = String(item.responses?.[primaryQaResponseIndex(item)]?.value || '').trim();
    return { questionNumber: item.displayNumber || item.id, question: item.question || '', finalAnswer: hasUserUpdate ? finalAnswerInput : defaultResponse, userComment: userCommentInput };
  });

  const exportToExcel = () => {
    if (!items.length) return;
    const withFinalAnswer = exportRows.filter((r) => r.finalAnswer).length;
    const withUserComment = exportRows.filter((r) => r.userComment).length;
    const touchedRows = exportRows.filter((r) => r.finalAnswer || r.userComment).length;
    const untouchedRows = exportRows.length - touchedRows;
    const confirmText = [
      'Review & Confirm Export', '',
      `Total questions: ${exportRows.length}`,
      `With final answer: ${withFinalAnswer}`,
      `With user comment: ${withUserComment}`,
      `Without updates: ${untouchedRows}`, '',
      'The export will include only: Question #, Question, Final Answer, and User Comment.',
      'Proceed with export?',
    ].join('\n');
    if (!window.confirm(confirmText)) return;
    try {
      const { utils, write } = XLSX;
      const ws_data = exportRows.map((r) => ({ 'Question #': r.questionNumber, Question: r.question, 'Final Answer': r.finalAnswer, 'User Comment': r.userComment }));
      const ws = utils.json_to_sheet(ws_data);
      const wb = utils.book_new();
      utils.book_append_sheet(wb, ws, 'User Updates');
      write(wb, { bookType: 'xlsx', type: 'array', filename: 'qa-user-updates.xlsx' });
    } catch (e) {
      console.error('Export failed:', e);
      alert('Could not export Excel file');
    }
  };

  const exportToWordWithComments = async () => {
    const docxFile = uploadedFiles?.find((f) => f.name.toLowerCase().endsWith('.docx'));
    if (!docxFile) { alert('No Word (.docx) file found in the uploaded files.'); return; }
    const commentRows = exportRows.filter((r) => r.userComment);
    if (!commentRows.length) { alert('No user comments to add. Add a comment to at least one question first.'); return; }
    setWordExportLoading(true);
    try {
      const comments = commentRows.map((r) => ({ questionText: r.question, userComment: r.userComment }));
      const blob = await addWordComments({ file: docxFile, comments });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = docxFile.name.replace(/\.docx$/i, '-reviewed.docx');
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`Could not export Word file with comments: ${err.message}`);
    } finally {
      setWordExportLoading(false);
    }
  };

  useEffect(() => {
    if (!uploadedFiles?.length) { setIsCurrentFilePreQa(false); return; }
    const fileName = uploadedFiles[0]?.name;
    if (!fileName) return;
    loadQaSessions().then((stored) => {
      const entry = stored[fileName];
      if (entry?.__preQaTag) { setIsCurrentFilePreQa(true); return; }
      setIsCurrentFilePreQa(false);
      if (entry?.__preQaRef && entry?.__preQaRefData) { setPreviousSessionByFile((prev) => ({ ...prev, [fileName]: entry.__preQaRefData })); return; }
      if (entry && Object.keys(entry).some((k) => !k.startsWith('__'))) { setPreviousSessionByFile((prev) => ({ ...prev, [fileName]: entry })); return; }
      const normalize = (v) => String(v || '').toLowerCase().replace(/[_\-\s\.]+/g, ' ').replace(/\.(docx?|xlsx?|pdf|txt)$/i, '').trim();
      const fileNameNorm = normalize(fileName);
      const fileWords = fileNameNorm.split(' ').filter(Boolean);
      let bestMatch = null, bestScore = 0;
      Object.entries(stored || {}).forEach(([key, value]) => {
        if (!key || key === fileName || !value) return;
        const keyNorm = normalize(key);
        const keyWords = keyNorm.split(' ').filter(Boolean);
        const shared = fileWords.filter((w) => keyWords.includes(w)).length;
        const score = shared / Math.max(fileWords.length, keyWords.length, 1);
        if (score > bestScore) { bestScore = score; bestMatch = value; }
      });
      if (bestMatch && bestScore >= 0.6) setPreviousSessionByFile((prev) => ({ ...prev, [fileName]: bestMatch }));
    });
  }, [uploadedFiles?.[0]?.name]);

  useEffect(() => {
    if (!uploadedFiles?.length) {
      setItems([]); setIssues([]); setItemComments({}); setReviewedIds(new Set()); setStatusById({});
      setUserEditsById({}); setFindingHighlightTermsById({}); setAutoRecommendationById({});
      setActiveId(null); setScopedChatById({}); setScopedDraftById({}); setScopedLoadingById({}); setRewritePreviewById({});
      return;
    }
    setLoading(true);
    setError(null);
    const cachedState = QA_READER_STATE_CACHE.get(qaCacheKey);
    if (cachedState) {
      setItems(cachedState.items || []); setIssues(cachedState.issues || []); setItemComments(cachedState.itemComments || {});
      setReviewedIds(new Set(cachedState.reviewedIds || [])); setStatusById(cachedState.statusById || {});
      setUserEditsById(cachedState.userEditsById || {}); setFindingHighlightTermsById(cachedState.findingHighlightTermsById || {});
      setAutoRecommendationById(cachedState.autoRecommendationById || {}); setActiveId(cachedState.activeId || null);
      setScopedChatById(cachedState.scopedChatById || {}); setScopedDraftById(cachedState.scopedDraftById || {});
      setScopedLoadingById(cachedState.scopedLoadingById || {}); setRewritePreviewById(cachedState.rewritePreviewById || {});
      setActiveTab(cachedState.activeTab || 'immediate');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setItemComments({}); setReviewedIds(new Set()); setStatusById({}); setUserEditsById({});
    setFindingHighlightTermsById({}); setAutoRecommendationById({}); setActiveId(null);
    setScopedChatById({}); setScopedDraftById({}); setScopedLoadingById({}); setRewritePreviewById({});
    setActiveTab('immediate');
    parseFilesWithBackend({ files: uploadedFiles })
      .then(({ rawText = '', fileNames = [] }) => {
        if (cancelled) return;
        const extracted = normalizeQaItems(extractQaItems(rawText));
        setItems(extracted);
        const review = runQaReview({ rawText, fileNames, parsedFiles: [] });
        setIssues(review.issues);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[QA Reader] Backend parse failed:', err);
        setError('Could not reach the parser backend. Make sure the server is running.');
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [qaCacheKey, uploadedFiles]);

  useEffect(() => {
    if (!uploadedFiles?.length || !items.length) return;
    QA_READER_STATE_CACHE.set(qaCacheKey, {
      items, issues, itemComments, reviewedIds: [...reviewedIds], statusById, userEditsById,
      findingHighlightTermsById, autoRecommendationById, activeId, activeTab,
      scopedChatById, scopedDraftById, scopedLoadingById, rewritePreviewById,
    });
  }, [qaCacheKey, uploadedFiles, items, issues, itemComments, reviewedIds, statusById, userEditsById, findingHighlightTermsById, autoRecommendationById, activeId, activeTab, scopedChatById, scopedDraftById, scopedLoadingById, rewritePreviewById]);

  const immediateItems = useMemo(() => items.filter((item) => !isLessAttention(item)), [items]);
  const lessItems = useMemo(() => items.filter((item) => isLessAttention(item)), [items]);
  const currentFilename = uploadedFiles?.[0]?.name || null;
  const hasPreQaForFile = !isCurrentFilePreQa && !!(currentFilename && previousSessionByFile[currentFilename]);

  const normalizeQText = (text) => String(text || '').toLowerCase().replace(/^[\d]+[\.\)\:]?\s*/, '').replace(/\s+/g, ' ').trim();

  const preQaPopupData = (() => {
    if (!preQaPopupId || !currentFilename) return null;
    const stored = previousSessionByFile[currentFilename];
    if (!stored) return null;
    const currentItem = items.find((item) => item.id === preQaPopupId);
    const currentNorm = normalizeQText(currentItem?.question);
    if (!currentNorm) return stored[preQaPopupId] || null;
    let bestEntry = null, bestScore = 0;
    for (const entry of Object.values(stored)) {
      const entryNorm = normalizeQText(entry.question);
      if (!entryNorm) continue;
      const currentWords = new Set(currentNorm.split(' ').filter((w) => w.length > 2));
      const entryWords = entryNorm.split(' ').filter((w) => w.length > 2);
      const matches = entryWords.filter((w) => currentWords.has(w)).length;
      const score = matches / Math.max(currentWords.size, entryWords.length, 1);
      if (score > bestScore) { bestScore = score; bestEntry = entry; }
    }
    return bestScore >= 0.4 ? bestEntry : null;
  })();

  const handleCompare = useCallback(async (itemId) => {
    const item = items.find((c) => c.id === itemId);
    if (!item) return;
    let currentReview = itemComments[itemId] || '';
    if (!currentReview) {
      try {
        const reviewRequest = buildQaItemReviewRequest({ item, items, issues });
        const generated = await answerCustomQaQuestion(reviewRequest);
        currentReview = String(generated || '').trim();
        if (currentReview) {
          setItemComments((prev) => ({ ...prev, [itemId]: currentReview }));
          setReviewedIds((prev) => new Set([...prev, itemId]));
          setStatusById((prev) => ({ ...prev, [itemId]: inferQaStatusFromReview(currentReview, item, issues) }));
        }
      } catch { currentReview = ''; }
    }
    const stored = currentFilename ? previousSessionByFile[currentFilename] : null;
    let preEntry = null;
    if (stored) {
      const currentNorm = normalizeQText(item.question);
      let bestScore = 0;
      for (const entry of Object.values(stored)) {
        if (entry.__preQaTag !== undefined) continue;
        const norm = normalizeQText(entry.question);
        const currentWords = new Set(currentNorm.split(' ').filter((w) => w.length > 2));
        const entryWords = norm.split(' ').filter((w) => w.length > 2);
        const score = entryWords.filter((w) => currentWords.has(w)).length / Math.max(currentWords.size, entryWords.length, 1);
        if (score > bestScore) { bestScore = score; preEntry = entry; }
      }
      if (bestScore < 0.4) preEntry = null;
    }
    let preQaReview = preEntry?.aiReviewRawText || '';
    if (!preQaReview && preEntry?.question) {
      try {
        const preItem = { id: Number(preEntry.questionNumber || 1), displayNumber: Number(preEntry.questionNumber || 1), question: preEntry.question || '', responses: Array.isArray(preEntry.responses) ? preEntry.responses : [], comments: '' };
        const preReviewRequest = buildQaItemReviewRequest({ item: preItem, items: [preItem], issues: [] });
        preQaReview = String(await answerCustomQaQuestion(preReviewRequest) || '').trim();
      } catch { preQaReview = ''; }
    }
    if (!currentReview && !preQaReview) {
      setComparePopupId(itemId);
      setCompareResult({ error: 'No AI review text is available for current or pre-QA versions. Open the question once in Document Reader to generate AI review, then compare again.' });
      return;
    }
    setComparePopupId(itemId);
    setCompareResult('loading');
    compareQaReviews({ question: item.question, preQaReview, currentReview })
      .then((result) => setCompareResult(result))
      .catch((err) => setCompareResult({ error: err.message }));
  }, [items, itemComments, issues, currentFilename, previousSessionByFile]);

  useEffect(() => {
    if (!isResizingReviewPane) return;
    const onMove = (e) => setReviewPaneWidth(Math.max(300, Math.min(760, window.innerWidth - e.clientX - 18)));
    const onUp = () => setIsResizingReviewPane(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [isResizingReviewPane]);

  if (loading) {
    return (
      <div className="qa-reader-loading">
        <div className="kp-typing"><span /><span /><span /></div>
        <span>Parsing document via backend…</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="qa-reader-loading">
        <span style={{ fontSize: 28 }}>⚠️</span>
        <span style={{ color: '#DC2626', textAlign: 'center', maxWidth: 360, lineHeight: 1.5 }}>{error}</span>
      </div>
    );
  }

  const handleSelectItem = (id) => {
    setActiveId(id);
    setFindingHighlightTermsById({});
    if (!id || itemComments[id]) return;
    const item = items.find((i) => i.id === id);
    if (!item) return;
    const reviewRequest = buildQaItemReviewRequest({ item, items, issues });
    setItemComments((prev) => ({ ...prev, [id]: 'loading' }));
    answerCustomQaQuestion(reviewRequest)
      .then((answer) => {
        setItemComments((prev) => ({ ...prev, [id]: answer }));
        setReviewedIds((prev) => new Set([...prev, id]));
        setStatusById((prev) => ({ ...prev, [id]: inferQaStatusFromReview(answer, item, issues) }));
        const suggested = extractSuggestedRevision(answer);
        if (suggested) {
          const responseIndex = primaryQaResponseIndex(item);
          const original = item.responses?.[responseIndex]?.value || '';
          setAutoRecommendationById((prev) => ({ ...prev, [id]: { original, suggested, responseIndex } }));
        }
      })
      .catch((err) => setItemComments((prev) => ({ ...prev, [id]: `Could not load review: ${err.message}` })));
  };

  const handleSetStatus = (id, status) => setStatusById((prev) => ({ ...prev, [id]: status }));

  const findingHighlightTerms = (finding, item) => {
    if (!finding || !item) return [];
    const source = `${finding.label || ''}\n${finding.body || ''}`;
    const haystack = [item.question || '', ...(item.responses || []).map((r) => r.value || ''), item.comments || ''].join(' ');
    const haystackLower = haystack.toLowerCase();
    const terms = [];
    const pushIfMatch = (value) => {
      const next = String(value || '').replace(/\s+/g, ' ').trim();
      if (!next) return;
      const isMultiWord = next.includes(' ');
      const isAllowedShortToken = /^(KP|AARP|RFR|RFP|RFI)$/i.test(next);
      if (!isMultiWord && !isAllowedShortToken) return;
      if (!haystackLower.includes(next.toLowerCase())) return;
      if (!terms.includes(next)) terms.push(next);
    };
    for (const match of source.matchAll(/["'""'']([^"'""'']{2,120})["'""'']/g)) pushIfMatch(match[1]);
    for (const token of source.match(/\b[A-Z]{2,6}\b/g) || []) pushIfMatch(token);
    if (!terms.length) {
      const stop = new Set(['the','and','with','that','this','from','have','needs','should','could','would','response','question','style','finding','findings','clarity','complete','completeness','compliance','risk','wording','customer','focus','tone','formatting','terminology','replace','consider','more','less','needs','none','noted']);
      String(finding.body || '').split('\n').map((l) => l.replace(/^[-•]\s*/, '').trim()).filter(Boolean).forEach((line) => {
        const normalized = line.replace(/^[A-Za-z /-]+:\s*/, '');
        const words = normalized.split(/[^A-Za-z0-9/-]+/).map((w) => w.trim()).filter((w) => w && !stop.has(w.toLowerCase()));
        for (let i = 0; i < words.length; i++) {
          const biGram = i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : '';
          const triGram = i + 2 < words.length ? `${words[i]} ${words[i + 1]} ${words[i + 2]}` : '';
          if (biGram.length >= 8) pushIfMatch(biGram);
          if (triGram.length >= 12) pushIfMatch(triGram);
        }
      });
    }
    return terms.slice(0, 6);
  };

  const handleReviewFindingHover = (finding) => {
    if (!activeId) return;
    const item = items.find((c) => c.id === activeId);
    if (!item) return;
    const terms = findingHighlightTerms(finding, item);
    if (!terms.length) return;
    setFindingHighlightTermsById((prev) => ({ ...prev, [activeId]: terms }));
  };

  const handleReviewFindingLeave = () => {
    if (!activeId) return;
    setFindingHighlightTermsById((prev) => { const next = { ...prev }; delete next[activeId]; return next; });
  };

  const handleEditFinalAnswer = (id, value) => setUserEditsById((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), finalAnswer: value } }));
  const handleUseRecommendedText = (id) => {
    const recommendation = autoRecommendationById[id];
    if (!recommendation) return;
    setUserEditsById((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), finalAnswer: cleanSuggestedRevisionText(recommendation.suggested) } }));
  };
  const handleUseOriginalText = (id) => {
    const recommendation = autoRecommendationById[id];
    if (!recommendation) return;
    setUserEditsById((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), finalAnswer: recommendation.original } }));
  };
  const handleEditUserComment = (id, value) => setUserEditsById((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), userComment: value } }));

  const GENERIC_CHAT_KEY = '__doc__';
  const chatKey = activeId || GENERIC_CHAT_KEY;

  const handleScopedDraft = (id, value) => setScopedDraftById((prev) => ({ ...prev, [id]: value }));

  const handleSendScopedChat = (id, overrideText = null) => {
    const userText = String(overrideText != null ? overrideText : (scopedDraftById[id] || '')).trim();
    if (!userText || scopedLoadingById[id]) return;
    const item = id !== GENERIC_CHAT_KEY ? items.find((i) => i.id === id) : null;
    const priorMessages = scopedChatById[id] || [];
    const nextMessages = [...priorMessages, { role: 'user', content: userText }];
    const rewrite = item ? isRewriteRequest(userText) : false;
    const request = item
      ? buildQaScopedChatRequest({ item, items, issues, userText, chatHistory: priorMessages, rewrite })
      : {
          question: `You are a QA style-guide reviewer for Kaiser Permanente proposals. Answer the user's question about the uploaded document. Be concise and cite KP style-guide rules where applicable.\n\nUser question: ${userText}`,
          qaReview: { documentContext: items.slice(0, 8).map((c) => ({ id: c.displayNumber || c.id, question: c.question, responses: (c.responses || []).map((r) => r.value || '') })), chatHistory: priorMessages.slice(-6) },
          rawText: items.slice(0, 8).map((c) => `Q${c.displayNumber || c.id}: ${c.question}\nA: ${(c.responses || []).map((r) => r.value || '').join(' / ')}`).join('\n\n'),
        };
    setScopedChatById((prev) => ({ ...prev, [id]: nextMessages }));
    setScopedDraftById((prev) => ({ ...prev, [id]: '' }));
    setScopedLoadingById((prev) => ({ ...prev, [id]: true }));
    answerCustomQaQuestion(request)
      .then((answer) => {
        const cleanAnswer = String(answer || '').trim();
        setScopedChatById((prev) => ({ ...prev, [id]: [...(prev[id] || nextMessages), { role: 'assistant', content: rewrite ? 'I drafted a rewrite preview. Review it below, then choose Apply if you want it placed into the selected response.' : cleanAnswer }] }));
        if (rewrite) {
          const response = item.responses?.[request.responseIndex] || { label: 'Response' };
          setRewritePreviewById((prev) => ({ ...prev, [id]: { text: cleanAnswer, responseIndex: request.responseIndex, label: response.label || `Response ${request.responseIndex + 1}` } }));
        }
      })
      .catch((err) => {
        setScopedChatById((prev) => ({ ...prev, [id]: [...(prev[id] || nextMessages), { role: 'assistant', content: `Could not answer: ${err.message}` }] }));
      })
      .finally(() => setScopedLoadingById((prev) => ({ ...prev, [id]: false })));
  };

  const handleApplyRewrite = (id) => {
    const preview = rewritePreviewById[id];
    if (!preview) return;
    setItems((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      const responses = item.responses?.length ? item.responses : [{ label: 'Response', value: '' }];
      const index = Math.max(0, Math.min(preview.responseIndex, responses.length - 1));
      return { ...item, responses: responses.map((r, ri) => ri === index ? { ...r, value: preview.text } : r) };
    }));
    setRewritePreviewById((prev) => { const next = { ...prev }; delete next[id]; return next; });
    setUserEditsById((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), finalAnswer: preview.text } }));
    setScopedChatById((prev) => ({ ...prev, [id]: [...(prev[id] || []), { role: 'assistant', content: 'Applied the preview to the selected response on the left.' }] }));
  };

  const handleCancelRewrite = (id) => {
    setRewritePreviewById((prev) => { const next = { ...prev }; delete next[id]; return next; });
  };

  return (
    <div className={`qa-reader${isResizingReviewPane ? ' resizing' : ''}`}>
      <div className="qa-doc-split">
        <div className="qa-pane-tabs">
          <button className={`qa-pane-tab${activeTab === 'immediate' ? ' active' : ''}`} onClick={() => setActiveTab('immediate')}>
            Immediate Attention
            <span className="qa-pane-tab-count">{immediateItems.length}</span>
          </button>
          <button className={`qa-pane-tab${activeTab === 'less' ? ' active' : ''}`} onClick={() => setActiveTab('less')}>
            Less Attention
            <span className="qa-pane-tab-count">{lessItems.length}</span>
          </button>
        </div>
        <QaNavPane
          urgent={activeTab === 'immediate'}
          items={activeTab === 'immediate' ? immediateItems : lessItems}
          activeId={activeId}
          reviewedIds={reviewedIds}
          statusById={statusById}
          userEditsById={userEditsById}
          highlightTermsById={findingHighlightTermsById}
          autoRecommendationById={autoRecommendationById}
          onSelect={handleSelectItem}
          onSetStatus={handleSetStatus}
          onEditFinalAnswer={handleEditFinalAnswer}
          onEditUserComment={handleEditUserComment}
          onUseRecommendedText={handleUseRecommendedText}
          onUseOriginalText={handleUseOriginalText}
          hasPreQaForFile={hasPreQaForFile}
          onShowPreQa={setPreQaPopupId}
          onCompare={handleCompare}
          comparingId={compareResult === 'loading' ? comparePopupId : null}
          onReviewSummary={() => {}}
        />
      </div>
      <div
        className="qa-reader-divider"
        title="Drag to resize AI review pane"
        onMouseDown={(e) => { e.preventDefault(); setIsResizingReviewPane(true); }}
      />
      <QaCommentsView
        items={items}
        issues={issues}
        itemComments={itemComments}
        userEditsById={userEditsById}
        autoRecommendationById={autoRecommendationById}
        activeId={activeId}
        width={reviewPaneWidth}
        chatById={scopedChatById}
        chatKey={chatKey}
        chatDraft={scopedDraftById[chatKey] || ''}
        chatLoading={Boolean(scopedLoadingById[chatKey])}
        rewritePreview={activeId ? rewritePreviewById[activeId] : null}
        onChatDraft={handleScopedDraft}
        onSendScopedChat={handleSendScopedChat}
        onApplyRewrite={handleApplyRewrite}
        onCancelRewrite={handleCancelRewrite}
        onUseRecommendedText={handleUseRecommendedText}
        onUseOriginalText={handleUseOriginalText}
        onReviewFindingHover={handleReviewFindingHover}
        onReviewFindingLeave={handleReviewFindingLeave}
        exportToExcel={exportToExcel}
        exportToWordWithComments={exportToWordWithComments}
        wordExportLoading={wordExportLoading}
        showOnboarding={showOnboarding}
        onDismissOnboarding={() => setShowOnboarding(false)}
      />
      {preQaPopupId && (
        <div className="preqa-overlay" onClick={() => setPreQaPopupId(null)}>
          <div className="preqa-modal" onClick={(e) => e.stopPropagation()}>
            <div className="preqa-modal-header">
              <div>
                <div className="preqa-modal-title">Pre-QA History · Q{items.find((item) => item.id === preQaPopupId)?.displayNumber ?? preQaPopupId}</div>
                <div className="preqa-modal-meta">{currentFilename}</div>
              </div>
              <button className="preqa-close-btn" onClick={() => setPreQaPopupId(null)}>Close ✕</button>
            </div>
            <div className="preqa-body">
              {!preQaPopupData ? (
                <div className="preqa-no-data">No previous session data found for this question.</div>
              ) : (
                <>
                  <div className="preqa-section">
                    <div className="preqa-section-label">Question</div>
                    {preQaPopupData.question ? <div className="preqa-section-value">{preQaPopupData.question}</div> : <div className="preqa-section-empty">Not recorded</div>}
                  </div>
                  <div className="preqa-section">
                    <div className="preqa-section-label">Previous Response</div>
                    {(preQaPopupData.responses || []).length > 0
                      ? preQaPopupData.responses.map((r, i) => (
                          <div key={i} className="preqa-section-value" style={{ borderTop: i > 0 ? '1px solid #E2E8F0' : 'none' }}>
                            {r.label && <strong style={{ fontSize: 11, color: '#64748B' }}>{r.label}: </strong>}
                            {r.value || <em style={{ color: '#94A3B8' }}>No response</em>}
                          </div>
                        ))
                      : <div className="preqa-section-empty">No response recorded</div>}
                  </div>
                  <div className="preqa-section">
                    <div className="preqa-section-label">AI Recommendation — Original</div>
                    {preQaPopupData.aiRecommendationOriginal ? <div className="preqa-section-value">{preQaPopupData.aiRecommendationOriginal}</div> : <div className="preqa-section-empty">Not generated</div>}
                  </div>
                  <div className="preqa-section">
                    <div className="preqa-section-label">AI Recommendation — Suggested</div>
                    {preQaPopupData.aiRecommendationSuggested ? <div className="preqa-section-value">{preQaPopupData.aiRecommendationSuggested}</div> : <div className="preqa-section-empty">Not generated</div>}
                  </div>
                  <div className="preqa-section">
                    <div className="preqa-section-label">User Comment</div>
                    {preQaPopupData.userComment ? <div className="preqa-section-value">{preQaPopupData.userComment}</div> : <div className="preqa-section-empty">No comment added</div>}
                  </div>
                  <div className="preqa-section">
                    <div className="preqa-section-label">AI Review (full)</div>
                    {preQaPopupData.aiReviewRawText ? <div className="preqa-section-value">{preQaPopupData.aiReviewRawText}</div> : <div className="preqa-section-empty">No AI review generated</div>}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {comparePopupId && (
        <div className="compare-overlay" onClick={() => { setComparePopupId(null); setCompareResult(null); }}>
          <div className="compare-modal" onClick={(e) => e.stopPropagation()}>
            <div className="compare-header">
              <div>
                <div className="compare-header-title">Pre-QA vs Current Review</div>
                <div className="compare-header-sub">Q{items.find((item) => item.id === comparePopupId)?.displayNumber || comparePopupId} · {currentFilename}</div>
              </div>
              <button className="compare-close-btn" onClick={() => { setComparePopupId(null); setCompareResult(null); }}>Close</button>
            </div>
            <div className="compare-body">
              {compareResult === 'loading' && <div className="compare-loading"><div className="compare-spinner" /><span>Comparing reviews...</span></div>}
              {compareResult && compareResult !== 'loading' && compareResult.error && <div className="compare-error">Failed to compare: {compareResult.error}</div>}
              {compareResult && compareResult !== 'loading' && !compareResult.error && (
                <>
                  {compareResult.overall_summary ? <div className="compare-summary-box">{compareResult.overall_summary}</div> : null}
                  <div className="compare-pct-row">
                    <div className="compare-pct-card addressed">
                      <div className="compare-pct-num">{typeof compareResult.addressed_pct === 'number' ? compareResult.addressed_pct : '-'}%</div>
                      <div className="compare-pct-label">Addressed from Pre-QA</div>
                    </div>
                    <div className="compare-pct-card unaddressed">
                      <div className="compare-pct-num">{typeof compareResult.not_addressed_pct === 'number' ? compareResult.not_addressed_pct : '-'}%</div>
                      <div className="compare-pct-label">Still Not Addressed</div>
                    </div>
                  </div>
                  {[['Addressed', compareResult.addressed || [], '#15803D'], ['Not Addressed', compareResult.not_addressed || [], '#C2410C'], ['New Suggestions', compareResult.new_suggestions || [], '#1D4ED8']].map(([label, list, color]) => (
                    <div key={label} className="compare-list-section">
                      <div className="compare-list-header">{label}<span className="compare-list-badge">{list.length}</span></div>
                      <div className="compare-list-items">
                        {list.length ? list.map((entry, i) => (
                          <div key={i} className="compare-list-item"><span className="compare-list-dot" style={{ background: color }} />{entry}</div>
                        )) : <span style={{ color: '#94A3B8', fontSize: 12 }}>None</span>}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
