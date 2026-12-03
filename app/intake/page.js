'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import ChatHeader from '../../components/layout/ChatHeader';
import QuickActions from '../../components/layout/QuickActions';
import MessageList from '../../components/layout/MessageList';
import InputBar from '../../components/layout/InputBar';
import IntakeRulesModal from '../../components/intake/IntakeRulesModal';
import { callAgentApi } from '../../lib/callAgentApi';
import {
  DEFAULT_INTAKE_RULE_CONFIG,
  normalizeIntakeRuleConfig,
  readStoredIntakeRuleConfig,
  serializeIntakeRuleConfig,
  INTAKE_RULE_CONFIG_STORAGE_KEY,
} from '../../src/intake/ruleConfig.js';
import { useSession } from '../../lib/SessionContext';

const AGENT_KEY = 'intake';
let _msgCounter = 0;
const makeId = () => `m_${++_msgCounter}_${Date.now()}`;
const timeLabel = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function IntakePage() {
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [thinkingSnippets, setThinkingSnippets] = useState([]);
  const [promptDraft, setPromptDraft] = useState(null);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [intakeRuleConfig, setIntakeRuleConfig] = useState(DEFAULT_INTAKE_RULE_CONFIG);
  const fileInputRef = useRef(null);
  const { currentSessionId, uploadedFiles, addFiles, removeFile } = useSession(AGENT_KEY);

  // SSR-safe: read stored config on mount
  useEffect(() => {
    setIntakeRuleConfig(readStoredIntakeRuleConfig());
  }, []);

  // Reset chat state when session changes (new session or session switch)
  useEffect(() => {
    setMessages([]);
    setIsLoading(false);
    setIsStreaming(false);
    setThinkingSnippets([]);
    setPromptDraft(null);
  }, [currentSessionId]);

  const uploadedFile = uploadedFiles[uploadedFiles.length - 1] || null;
  const hasFile = !!uploadedFile;
  const hasValidatedState = true; // intake classification check wired in later

  const addMessage = useCallback((role, content, extra = {}) => {
    const msg = { id: makeId(), role, content, time: timeLabel(), ...extra };
    setMessages((prev) => [...prev, msg]);
    return msg.id;
  }, []);

  const updateLastAssistant = useCallback((id, content) => {
    setMessages((prev) => prev.map((m) => m.id === id ? { ...m, content } : m));
  }, []);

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
      const reply = await callAgentApi('/api/intake', {
        files: uploadedFiles,
        payload: {
          messages: history,
          llmEnabled: true,
          modelProvider: 'gpt',
          ruleConfig: intakeRuleConfig ?? null,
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
      if (streamedId) {
        setMessages((prev) => prev.filter((m) => m.id !== streamedId));
      }
      setMessages((prev) => [...prev, {
        id: makeId(), role: 'assistant', time: timeLabel(),
        content: `**I couldn't complete that request.**\n\nTechnical detail: ${detail}\n\nPlease try again. If this keeps happening, refresh and re-upload the file.`,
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

  const handleAttach = useCallback(() => fileInputRef.current?.click(), []);

  const handleRemoveFile = useCallback(() => {
    removeFile(uploadedFiles.length - 1);
  }, [removeFile, uploadedFiles.length]);

  const handleSaveRules = useCallback((newConfig) => {
    const normalized = normalizeIntakeRuleConfig(newConfig);
    setIntakeRuleConfig(normalized);
    try { window.localStorage.setItem(INTAKE_RULE_CONFIG_STORAGE_KEY, serializeIntakeRuleConfig(normalized)); } catch { /* ignore */ }
    setRulesModalOpen(false);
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
        intakeRuleConfig={intakeRuleConfig}
        onOpenIntakeRules={() => setRulesModalOpen(true)}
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
      />
      <InputBar
        agentKey={AGENT_KEY}
        isLoading={isLoading || isStreaming}
        onSend={handleSendMessage}
        onAttach={handleAttach}
        promptDraft={promptDraft}
      />
      <IntakeRulesModal
        open={rulesModalOpen}
        config={intakeRuleConfig}
        onSave={handleSaveRules}
        onCancel={() => setRulesModalOpen(false)}
      />
    </>
  );
}
