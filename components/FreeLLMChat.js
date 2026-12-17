'use client';

import { useState } from 'react';

export default function FreeLLMChat({ onApplyPrompt }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function sendMessage(event) {
    event?.preventDefault();
    const content = input.trim();
    if (!content || loading) return;

    const updated = [...messages, { role: 'user', content }];
    setMessages(updated);
    setInput('');
    setError('');
    setLoading(true);

    try {
      const response = await fetch('/api/llm/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: updated }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Chat request failed.');

      setMessages([...updated, { role: 'assistant', content: data.reply }]);
    } catch (err) {
      setError(err.message || 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="h-full w-full flex flex-col bg-[#050505] text-white">
      <header className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
        <div>
          <h1 className="font-semibold text-lg">AI Chat</h1>
          <p className="text-xs text-white/40 mt-1">
            FreeLLMAPI · Nemotron 3 Nano
          </p>
        </div>
        <button
          type="button"
          onClick={() => { if (!loading) { setMessages([]); setError(''); } }}
          disabled={loading || messages.length === 0}
          className="text-xs text-white/50 hover:text-white disabled:opacity-30"
        >
          Clear chat
        </button>
      </header>

      <section className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
        <div className="max-w-3xl mx-auto space-y-4">
          {messages.length === 0 && (
            <div className="min-h-[45vh] flex flex-col items-center justify-center text-center">
              <div className="w-14 h-14 rounded-2xl bg-cyan-400/10 border border-cyan-400/20 flex items-center justify-center text-cyan-300 text-2xl mb-5">
                ✦
              </div>
              <h2 className="text-xl font-semibold">What would you like to work on?</h2>
              <p className="text-sm text-white/40 mt-2 max-w-md">
                Chat with the model connected through your FreeLLMAPI server.
              </p>
            </div>
          )}

          {messages.map((message, index) => (
            <div
              key={index}
              className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div className={`max-w-[90%] sm:max-w-[80%] rounded-2xl px-4 py-3 text-sm leading-6 whitespace-pre-wrap break-words ${
                message.role === 'user'
                  ? 'bg-cyan-400/15 border border-cyan-300/20 text-white'
                  : 'bg-white/[0.06] border border-white/10 text-white/90'
              }`}>
                {message.content}
              </div>
              {message.role === 'assistant' && (
                <div className="flex flex-wrap gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => onApplyPrompt?.(message.content, 'image')}
                    className="text-xs rounded-lg border border-cyan-300/20 px-3 py-1.5 text-cyan-200 hover:bg-cyan-400/10"
                  >
                    Use in Image Studio
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyPrompt?.(message.content, 'video')}
                    className="text-xs rounded-lg border border-violet-300/20 px-3 py-1.5 text-violet-200 hover:bg-violet-400/10"
                  >
                    Use in Video Studio
                  </button>
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="text-sm text-cyan-300/70 animate-pulse">Thinking…</div>
          )}
          {error && (
            <div role="alert" className="text-sm text-red-400 bg-red-400/10 border border-red-400/20 rounded-xl p-3">
              {error}
            </div>
          )}
        </div>
      </section>

      <form onSubmit={sendMessage} className="border-t border-white/10 p-4 sm:p-5">
        <div className="max-w-3xl mx-auto flex items-end gap-3 rounded-2xl bg-white/[0.06] border border-white/10 p-2">
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                sendMessage();
              }
            }}
            placeholder="Message AI Chat…"
            rows={1}
            maxLength={20000}
            disabled={loading}
            className="flex-1 resize-y min-h-10 max-h-40 bg-transparent text-sm text-white placeholder:text-white/30 outline-none px-2 py-2 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="rounded-xl bg-cyan-400 text-black font-semibold text-sm px-4 py-2.5 hover:bg-cyan-300 disabled:opacity-30 disabled:cursor-not-allowed"
          >
            Send
          </button>
        </div>
        <p className="max-w-3xl mx-auto text-[11px] text-white/25 mt-2 px-1">
          Enter to send · Shift + Enter for a new line
        </p>
      </form>
    </main>
  );
}
