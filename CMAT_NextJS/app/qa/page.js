'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import ChatHeader from '../../components/layout/ChatHeader';
import QuickActions from '../../components/layout/QuickActions';
import MessageList from '../../components/layout/MessageList';
import InputBar from '../../components/layout/InputBar';
import QaReaderPane from '../../components/qa/QaReaderPane';
import { callAgentApi } from '../../lib/callAgentApi';
import { useSession } from '../../lib/SessionContext';
import PreQaUploadModal from '../../components/qa/PreQaUploadModal';
import { loadQaSessions, saveQaSession, deleteQaSession } from '../../src/intake/llmClient.js';

const AGENT_KEY = 'qa';
let _msgCounter = 0;
const makeId = () => `m_${++_msgCounter}_${Date.now()}`;
const timeLabel = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function QaPage() {
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [thinkingSnippets, setThinkingSnippets] = useState([]);
  const [promptDraft, setPromptDraft] = useState(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const fileInputRef = useRef(null);
  const { currentSessionId, uploadedFiles, addFiles, removeFile, registerFileInterceptor, unregisterFileInterceptor } = useSession('qa');
  const [preQaDialog, setPreQaDialog] = useState(null); // { files, allSessions, candidates }
  const [preQaSelectedRef, setPreQaSelectedRef] = useState(null);
  const [preQaDeletingRef, setPreQaDeletingRef] = useState(null);

  // Reset chat state when session changes (new session or session switch)
  useEffect(() => {
    setMessages([]);
    setIsLoading(false);
    setIsStreaming(false);
    setThinkingSnippets([]);
    setPromptDraft(null);
    setReaderOpen(false);
  }, [currentSessionId]);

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
      const reply = await callAgentApi('/api/qa', {
        files: uploadedFiles,
        payload: {
          messages: history,
          llmEnabled: true,
          modelProvider: 'gpt',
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
        content: `**I couldn't complete that request.**\n\nTechnical detail: ${detail}\n\nPlease try again.`,
      }]);
    }

    setIsLoading(false);
    setIsStreaming(false);
    setThinkingSnippets([]);
  }, [isLoading, messages, uploadedFiles]);

  const handlePromptClick = useCallback((text) => {
    if (!hasFile) return;
    handleSendMessage(text);
  }, [hasFile, handleSendMessage]);

  // Register a file interceptor so ALL qa file additions (sidebar + page input) trigger the Pre-QA dialog.
  useEffect(() => {
    const normalize = (v) => String(v || '').toLowerCase().replace(/[_\-\s.]+/g, ' ').replace(/\.(docx?|xlsx?|pdf|txt)$/i, '').trim();
    registerFileInterceptor((incoming, commit) => {
      loadQaSessions()
        .then((allSessions) => {
          const fileName = incoming[0]?.name || '';
          const fileNameNorm = normalize(fileName);
          const fileWords = fileNameNorm.split(' ').filter(Boolean);
          const candidates = Object.keys(allSessions || {})
            .filter((k) => k !== fileName)
            .map((k) => {
              const kNorm = normalize(k);
              const kWords = kNorm.split(' ').filter(Boolean);
              const shared = fileWords.filter((w) => kWords.includes(w)).length;
              return { filename: k, score: shared / Math.max(fileWords.length, kWords.length, 1) };
            })
            .filter((c) => c.score > 0.2)
            .sort((a, b) => b.score - a.score);
          setPreQaDialog({ files: incoming, allSessions, candidates, commit });
          setPreQaSelectedRef(null);
        })
        .catch(() => {
          setPreQaDialog({ files: incoming, allSessions: {}, candidates: [], commit });
          setPreQaSelectedRef(null);
        });
    });
    return () => unregisterFileInterceptor();
  }, [registerFileInterceptor, unregisterFileInterceptor]);

  const handlePreQaConfirm = useCallback(async () => {
    if (!preQaDialog) return;
    const { files, allSessions, commit } = preQaDialog;
    const fileName = files[0]?.name;
    if (fileName) {
      const existing = allSessions[fileName] || {};
      await saveQaSession({ filename: fileName, sessionData: { ...existing, __preQaTag: true } });
    }
    setPreQaDialog(null); setPreQaSelectedRef(null);
    commit(files);
  }, [preQaDialog]);

  const handlePreQaUseRef = useCallback(async () => {
    if (!preQaDialog || !preQaSelectedRef) return;
    const { files, allSessions, commit } = preQaDialog;
    const refData = allSessions[preQaSelectedRef] || {};
    await saveQaSession({ filename: files[0]?.name, sessionData: { __preQaRef: preQaSelectedRef, __preQaRefData: refData } });
    setPreQaDialog(null); setPreQaSelectedRef(null);
    commit(files);
  }, [preQaDialog, preQaSelectedRef]);

  const handlePreQaSkip = useCallback(() => {
    if (!preQaDialog) return;
    const { files, commit } = preQaDialog;
    setPreQaDialog(null); setPreQaSelectedRef(null);
    commit(files);
  }, [preQaDialog]);

  const handlePreQaDeleteRef = useCallback(async (filename) => {
    if (!preQaDialog || !filename) return;
    if (!window.confirm(`Delete saved Pre-QA reference "${filename}"?`)) return;
    setPreQaDeletingRef(filename);
    await deleteQaSession(filename).catch(() => {});
    setPreQaDeletingRef(null);
    setPreQaDialog((prev) => prev ? {
      ...prev,
      candidates: prev.candidates.filter((c) => c.filename !== filename),
      allSessions: Object.fromEntries(Object.entries(prev.allSessions).filter(([k]) => k !== filename)),
    } : null);
    if (preQaSelectedRef === filename) setPreQaSelectedRef(null);
  }, [preQaDialog, preQaSelectedRef]);

  const handleAttach = useCallback(() => fileInputRef.current?.click(), []);

  const handleRemoveFile = useCallback(() => {
    removeFile(uploadedFiles.length - 1);
    setReaderOpen(false);
  }, [removeFile, uploadedFiles.length]);

  const handleToggleReader = useCallback((open) => {
    setReaderOpen(open);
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
      <ChatHeader
        agentKey={AGENT_KEY}
        hasFile={hasFile}
        readerOpen={readerOpen}
        onToggleReader={handleToggleReader}
      />
      {readerOpen ? (
        <QaReaderPane uploadedFiles={uploadedFiles} sessionKey={currentSessionId || 'qa-default'} />
      ) : (
        <>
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
          />
          <InputBar
            agentKey={AGENT_KEY}
            isLoading={isLoading || isStreaming}
            onSend={handleSendMessage}
            onAttach={handleAttach}
            promptDraft={promptDraft}
          />
        </>
      )}
      <PreQaUploadModal
        open={Boolean(preQaDialog)}
        candidates={preQaDialog?.candidates || []}
        allSessions={preQaDialog?.allSessions || {}}
        selectedRef={preQaSelectedRef}
        deletingRef={preQaDeletingRef}
        fileName={preQaDialog?.files?.[0]?.name || ''}
        onSelectRef={setPreQaSelectedRef}
        onDeleteRef={handlePreQaDeleteRef}
        onConfirmPreQa={handlePreQaConfirm}
        onUseReference={handlePreQaUseRef}
        onSkip={handlePreQaSkip}
        onClose={() => { setPreQaDialog(null); setPreQaSelectedRef(null); }}
      />
    </>
  );
}
