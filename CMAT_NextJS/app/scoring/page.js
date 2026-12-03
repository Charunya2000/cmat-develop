'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import ChatHeader from '../../components/layout/ChatHeader';
import QuickActions from '../../components/layout/QuickActions';
import MessageList from '../../components/layout/MessageList';
import InputBar from '../../components/layout/InputBar';
import { callAgentApi } from '../../lib/callAgentApi';
import { QuestionGapModal } from '../../src/scoring/QuestionGapModal.jsx';
import { WeakQuestionsModal } from '../../src/scoring/WeakQuestionModal.jsx';
import { useSession } from '../../lib/SessionContext';
import RubricPromptModal from '../../components/scoring/RubricPromptModal';

const AGENT_KEY = 'score';
const SCORE_PROVIDER_KEY = 'cmat.score-model-provider';

const looksLikeRubric = (file) =>
  /(rubric|scoring[-_ ]?(sheet|matrix|criteria|guide)|evaluation[-_ ]?(criteria|matrix|sheet)|weights?[-_ ]?sheet)/i
    .test(file?.name || '');

const normalizeProvider = (v = '') => (String(v || '').toLowerCase() === 'anthropic' ? 'anthropic' : 'gpt');
const readStoredProvider = () => {
  try { return normalizeProvider(window.localStorage.getItem(SCORE_PROVIDER_KEY) || 'gpt'); } catch { return 'gpt'; }
};

let _msgCounter = 0;
const makeId = () => `m_${++_msgCounter}_${Date.now()}`;
const timeLabel = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function ScoringPage() {
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [thinkingSnippets, setThinkingSnippets] = useState([]);
  const [promptDraft, setPromptDraft] = useState(null);
  const { currentSessionId, uploadedFiles, addFiles, removeFile } = useSession(AGENT_KEY);
  const [scoreModelProvider, setScoreModelProvider] = useState('gpt');
  const [gapModalOpen, setGapModalOpen] = useState(false);
  const [selectedGap, setSelectedGap] = useState(null);
  const [selectedCriterion, setSelectedCriterion] = useState(null);
  const [weakQuestionsModalOpen, setWeakQuestionsModalOpen] = useState(false);
  const [selectedCriterionForQuestions, setSelectedCriterionForQuestions] = useState(null);
  const [selectedCriterionQuestions, setSelectedCriterionQuestions] = useState([]);
  const fileInputRef = useRef(null);
  const rubricFileInputRef = useRef(null);
  const [rubricPromptOpen, setRubricPromptOpen] = useState(false);
  const rubricSkippedSessions = useRef(new Set());
  const suppressRubricRef = useRef(false);
  const prevFilesLengthRef = useRef(0);

  // Read stored model provider on mount (localStorage not available during SSR)
  useEffect(() => {
    setScoreModelProvider(readStoredProvider());
  }, []);

  // Reset chat state when session changes (new session or session switch)
  useEffect(() => {
    setMessages([]);
    setIsLoading(false);
    setIsStreaming(false);
    setThinkingSnippets([]);
    setPromptDraft(null);
    setRubricPromptOpen(false);
    prevFilesLengthRef.current = 0;
    suppressRubricRef.current = false;
  }, [currentSessionId]);

  // Persist model provider choice
  useEffect(() => {
    try { window.localStorage.setItem(SCORE_PROVIDER_KEY, normalizeProvider(scoreModelProvider)); } catch { /* ignore */ }
  }, [scoreModelProvider]);

  // Prompt for rubric when new non-rubric files are added
  useEffect(() => {
    if (uploadedFiles.length <= prevFilesLengthRef.current) {
      prevFilesLengthRef.current = uploadedFiles.length;
      return;
    }
    prevFilesLengthRef.current = uploadedFiles.length;
    if (suppressRubricRef.current) return;
    if (uploadedFiles.some(looksLikeRubric)) return;
    if (rubricSkippedSessions.current.has(currentSessionId)) return;
    setRubricPromptOpen(true);
  }, [uploadedFiles, currentSessionId]);

  const handleRubricUpload = useCallback(() => {
    setRubricPromptOpen(false);
    rubricFileInputRef.current?.click();
  }, []);

  const handleRubricUseDefault = useCallback(() => {
    rubricSkippedSessions.current.add(currentSessionId);
    setRubricPromptOpen(false);
    setMessages((prev) => [...prev, { id: makeId(), role: 'system', content: 'use default metrics', hidden: true, time: timeLabel() }]);
  }, [currentSessionId]);

  const handleRubricClose = useCallback(() => {
    setRubricPromptOpen(false);
  }, []);

  const uploadedFile = uploadedFiles[uploadedFiles.length - 1] || null;
  const hasFile = !!uploadedFile;
  const hasValidatedState = true;

  const handleSendMessage = useCallback(async (text) => {
    if (isLoading) return;
    const userMsg = { id: makeId(), role: 'user', content: text, time: timeLabel() };
    const history = [...messages, userMsg];
    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);
    setIsStreaming(false);
    setThinkingSnippets([]);

    let streamedId = null;
    let streamedText = '';

    const onToken = (token) => {
      const chunk = String(token || '');
      if (!chunk) return;
      setThinkingSnippets((prev) => [...prev.slice(-5), chunk.slice(0, 140)]);
      if (!streamedId) {
        const id = makeId();
        streamedId = id;
        setMessages((prev) => [...prev, { id, role: 'assistant', content: '', time: timeLabel() }]);
        setIsLoading(false);
        setIsStreaming(true);
      }
      streamedText += chunk;
      setMessages((prev) => prev.map((m) => m.id === streamedId ? { ...m, content: streamedText } : m));
    };

    try {
      const reply = await callAgentApi('/api/scoring', {
        files: uploadedFiles,
        payload: {
          messages: history,
          llmEnabled: true,
          modelProvider: normalizeProvider(scoreModelProvider),
        },
        onToken,
      });
      if (streamedId) {
        if (reply !== streamedText) {
          setMessages((prev) => prev.map((m) => m.id === streamedId ? { ...m, content: reply } : m));
        }
      } else {
        setMessages((prev) => [...prev, { id: makeId(), role: 'assistant', content: reply, time: timeLabel() }]);
      }
    } catch (err) {
      const detail = String(err?.message || err || 'Unknown error').slice(0, 300);
      if (streamedId) setMessages((prev) => prev.filter((m) => m.id !== streamedId));
      setMessages((prev) => [...prev, {
        id: makeId(), role: 'assistant', time: timeLabel(),
        content: `**I couldn't complete that request.**\n\nTechnical detail: ${detail}\n\nPlease try again. If this keeps happening, refresh and re-upload the file.`,
      }]);
    }

    setIsLoading(false);
    setIsStreaming(false);
    setThinkingSnippets([]);
  }, [isLoading, messages, uploadedFiles, scoreModelProvider]);

  const handlePromptClick = useCallback((text) => {
    if (!hasFile) return;
    handleSendMessage(text);
  }, [hasFile, handleSendMessage]);

  const handleAttach = useCallback(() => fileInputRef.current?.click(), []);

  const handleRemoveFile = useCallback(() => {
    removeFile(uploadedFiles.length - 1);
  }, [removeFile, uploadedFiles.length]);

  const handleCriterionGapClick = useCallback((gap, criterion) => {
    setSelectedGap(gap);
    setSelectedCriterion(criterion);
    setGapModalOpen(true);
  }, []);

  const handleOpenWeakQuestionsModal = useCallback((criterion, questions) => {
    setSelectedCriterionForQuestions(criterion);
    setSelectedCriterionQuestions(questions || []);
    setWeakQuestionsModalOpen(true);
  }, []);

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        style={{ display: 'none' }}
        multiple
        accept=".pdf,.doc,.docx,.pptx,.xls,.xlsx,.xlsm,.csv,.txt,.md,.png,.jpg,.jpeg"
        onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
      />
      <input
        ref={rubricFileInputRef}
        type="file"
        style={{ display: 'none' }}
        accept=".pdf,.doc,.docx,.pptx,.xls,.xlsx,.xlsm,.csv,.txt,.md,.png,.jpg,.jpeg"
        onChange={(e) => { if (e.target.files?.length) { suppressRubricRef.current = true; addFiles(e.target.files); suppressRubricRef.current = false; } e.target.value = ''; }}
      />
      <ChatHeader
        agentKey={AGENT_KEY}
        hasFile={hasFile}
        scoreModelProvider={scoreModelProvider}
        onScoreModelChange={(v) => setScoreModelProvider(normalizeProvider(v))}
      />
      <QuickActions
        agentKey={AGENT_KEY}
        hasFile={hasFile}
        hasValidatedState={hasValidatedState}
        onPromptClick={handlePromptClick}
      />
      <MessageList
        agentKey={AGENT_KEY}
        messages={messages}
        isLoading={isLoading && !isStreaming}
        thinkingSnippets={thinkingSnippets}
        onPromptClick={handlePromptClick}
        uploadedFile={uploadedFile}
        onRemoveFile={handleRemoveFile}
        onCriterionGapClick={handleCriterionGapClick}
        onOpenWeakQuestionsModal={handleOpenWeakQuestionsModal}
      />
      <InputBar
        agentKey={AGENT_KEY}
        isLoading={isLoading || isStreaming}
        onSend={handleSendMessage}
        onAttach={handleAttach}
        promptDraft={promptDraft}
      />
      {gapModalOpen && (
        <QuestionGapModal
          gap={selectedGap}
          criterion={selectedCriterion}
          onBack={weakQuestionsModalOpen ? () => { setGapModalOpen(false); setSelectedGap(null); setSelectedCriterion(null); } : null}
          onClose={() => { setGapModalOpen(false); setSelectedGap(null); setSelectedCriterion(null); }}
        />
      )}
      <RubricPromptModal
        open={rubricPromptOpen}
        onUpload={handleRubricUpload}
        onUseDefault={handleRubricUseDefault}
        onClose={handleRubricClose}
      />
      {weakQuestionsModalOpen && (
        <WeakQuestionsModal
          criterion={selectedCriterionForQuestions}
          questions={selectedCriterionQuestions}
          onQuestionClick={handleCriterionGapClick}
          onClose={() => { setWeakQuestionsModalOpen(false); setSelectedCriterionForQuestions(null); setSelectedCriterionQuestions([]); }}
        />
      )}
    </>
  );
}
