// The support agent's chat panel. The thread ID is the conversation ID; history reloads from the server.
import { createApplicationTanStackConnection } from '@archimancy/ai-tanstack/client';
import { useChat } from '@tanstack/ai-react';
import { useMemo } from 'react';
import { ReplyAssistant } from './application.js';

export function ReplyPanel({ conversationId }: { readonly conversationId: string }) {
  const connection = useMemo(() => createApplicationTanStackConnection({ agent: ReplyAssistant }), []);
  const { messages, sendMessage, isLoading, stop } = useChat({ connection, threadId: conversationId, persistence: true });
  return (
    <section>
      {messages.map(message => (
        <p key={message.id}>
          {message.role}: {message.parts.map(part => (part.type === 'text' ? part.content : '')).join('')}
        </p>
      ))}
      <button type="button" disabled={isLoading} onClick={() => sendMessage('Draft a reply that apologizes for the delay.')}>
        Draft reply
      </button>
      {isLoading ? <button type="button" onClick={stop}>Stop</button> : null}
    </section>
  );
}
