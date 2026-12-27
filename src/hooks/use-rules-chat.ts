'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { readErrorMessage } from '@/lib/http';
import {
  RULES_CHAT_MAX_MESSAGES,
  RULES_CHAT_MAX_MESSAGE_LENGTH,
  RULES_CHAT_MAX_TOTAL_LENGTH,
} from '@/lib/rules-chat-limits';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export type RulesChatStatus = 'idle' | 'streaming' | 'error';

const MESSAGES_KEY = 'rulers.rulesChat.messages.v1';
const MAX_TURNS = 40;

function loadPersistedMessages(): ChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = sessionStorage.getItem(MESSAGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      sessionStorage.removeItem(MESSAGES_KEY);
      return [];
    }
    return parsed.slice(-MAX_TURNS);
  } catch {
    sessionStorage.removeItem(MESSAGES_KEY);
    return [];
  }
}

function persistMessages(messages: ChatMessage[]) {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(MESSAGES_KEY, JSON.stringify(messages.slice(-MAX_TURNS)));
  } catch {
    // storage full or unavailable
  }
}

function buildRequestMessages(messages: ChatMessage[]) {
  const history: Pick<ChatMessage, 'role' | 'content'>[] = [];
  let remaining = RULES_CHAT_MAX_TOTAL_LENGTH;

  for (let i = messages.length - 1; i >= 0 && history.length < RULES_CHAT_MAX_MESSAGES; i--) {
    const { role, content } = messages[i];
    const trimmed = content.trim();
    if (!trimmed) continue;

    const length = Math.min(trimmed.length, RULES_CHAT_MAX_MESSAGE_LENGTH);
    if (length > remaining) break;
    history.push({ role, content: trimmed.slice(0, length) });
    remaining -= length;
  }

  return history.reverse();
}

export function useRulesChat() {
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadPersistedMessages());
  const [status, setStatus] = useState<RulesChatStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  useEffect(() => {
    if (status !== 'streaming') {
      persistMessages(messagesRef.current);
    }
  }, [messages, status]);

  const submit = useCallback(async (content: string, history: ChatMessage[]) => {
    const trimmed = content.trim().slice(0, RULES_CHAT_MAX_MESSAGE_LENGTH);
    if (!trimmed || abortRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: trimmed,
    };
    const assistantMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
    };

    const updatedMessages = [...history, userMessage, assistantMessage];
    setMessages(updatedMessages);
    setStatus('streaming');
    setError(null);

    let responseText = '';
    try {
      const response = await fetch('/api/rules-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: buildRequestMessages(updatedMessages) }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(await readErrorMessage(response, `HTTP ${response.status}`));
      }

      if (!response.body) throw new Error('No response body');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();

      for (;;) {
        const { done, value } = await reader.read();
        if (abortRef.current !== controller) return;
        if (controller.signal.aborted) break;

        const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (text) {
          responseText += text;
          const message = { ...assistantMessage, content: responseText };
          setMessages((prev) => {
            if (prev.at(-1)?.id !== message.id) return prev;
            const next = prev.slice();
            next[next.length - 1] = message;
            return next;
          });
        }
        if (done) break;
      }

      setStatus('idle');
    } catch (err) {
      if (abortRef.current !== controller) return;
      if (controller.signal.aborted) {
        setStatus('idle');
      } else {
        setError(err instanceof Error ? err.message : 'Something went wrong');
        setStatus('error');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        if (!responseText) {
          setMessages((prev) => prev.at(-1)?.id === assistantMessage.id ? prev.slice(0, -1) : prev);
        }
      }
    }
  }, []);

  const sendMessage = useCallback((content: string) => submit(content, messagesRef.current), [submit]);

  const abort = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const retryLast = useCallback(() => {
    const msgs = messagesRef.current;
    const lastUserIdx = msgs.findLastIndex((m) => m.role === 'user');
    if (lastUserIdx === -1) return;

    void submit(msgs[lastUserIdx].content, msgs.slice(0, lastUserIdx));
  }, [submit]);

  const clearChat = useCallback(() => {
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
    setMessages([]);
    setError(null);
    setStatus('idle');
    sessionStorage.removeItem(MESSAGES_KEY);
  }, []);

  const isStreaming = status === 'streaming';

  return { messages, status, isStreaming, error, sendMessage, clearChat, abort, retryLast };
}
