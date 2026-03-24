import React, { useState, useRef, useEffect } from 'react';
import { Send, Mic, MicOff, Keyboard, Volume2, VolumeX } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import ReactMarkdown from 'react-markdown';
import { cn } from './lib/utils';
import { Message, AssistantMode, VoiceState } from './types';
import { getAI, typingModel, voiceModel } from './lib/gemini';
import { LiveServerMessage, Modality } from '@google/genai';

export default function App() {
  const [mode, setMode] = useState<AssistantMode>('typing');
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>({
    isListening: false,
    isSpeaking: false,
    isConnecting: false,
  });

  const chatRef = useRef<HTMLDivElement>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sessionRef = useRef<any>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);

  // Initial Welcome Message
  useEffect(() => {
    if (messages.length === 0) {
      setMessages([{
        id: 'welcome',
        role: 'assistant',
        content: "Hello! I'm Elexus. I can chat with you via text or voice. How can I help you today?",
        timestamp: Date.now(),
      }]);
    }
  }, []);

  const clearChat = () => {
    setMessages([{
      id: Date.now().toString(),
      role: 'assistant',
      content: "Chat cleared. What's on your mind?",
      timestamp: Date.now(),
    }]);
  };
  const handleSend = async () => {
    if (!inputText.trim() || isTyping) return;

    const userMsg: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: inputText,
      timestamp: Date.now(),
    };

    setMessages(prev => [...prev, userMsg]);
    setInputText('');
    setIsTyping(true);

    try {
      const ai = getAI();
      const chat = ai.chats.create({ model: typingModel });
      const response = await chat.sendMessage({ message: inputText });
      
      const assistantMsg: Message = {
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: response.text || "I'm sorry, I couldn't process that.",
        timestamp: Date.now(),
      };
      setMessages(prev => [...prev, assistantMsg]);
    } catch (error) {
      console.error("Typing error:", error);
    } finally {
      setIsTyping(false);
    }
  };

  // Voice Logic (Live API)
  const startVoice = async () => {
    if (voiceState.isConnecting) return;
    
    setVoiceState(prev => ({ ...prev, isConnecting: true }));
    
    try {
      const ai = getAI();
      const session = await ai.live.connect({
        model: voiceModel,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } },
          },
          systemInstruction: "You are Elexus, a helpful and empathetic AI assistant. Keep your responses concise and natural for a voice conversation.",
        },
        callbacks: {
          onopen: () => {
            console.log("Live session opened");
            setVoiceState(prev => ({ ...prev, isConnecting: false, isListening: true }));
            setupAudioInput();
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.serverContent?.modelTurn?.parts) {
              const audioPart = message.serverContent.modelTurn.parts.find(p => p.inlineData);
              if (audioPart?.inlineData?.data) {
                const base64Audio = audioPart.inlineData.data;
                const pcmData = base64ToFloat32(base64Audio);
                audioQueueRef.current.push(pcmData);
                if (!isPlayingRef.current) {
                  playNextInQueue();
                }
              }
              
              const textPart = message.serverContent.modelTurn.parts.find(p => p.text);
              if (textPart?.text) {
                // Optionally add to chat history
              }
            }
            
            if (message.serverContent?.interrupted) {
              stopPlayback();
            }
          },
          onclose: () => {
            console.log("Live session closed");
            stopVoice();
          },
          onerror: (err) => {
            console.error("Live error:", err);
            stopVoice();
          }
        }
      });
      sessionRef.current = session;
    } catch (error) {
      console.error("Failed to connect voice:", error);
      setVoiceState(prev => ({ ...prev, isConnecting: false }));
    }
  };

  const stopVoice = () => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    setVoiceState({ isListening: false, isSpeaking: false, isConnecting: false });
    stopPlayback();
  };

  const setupAudioInput = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioContextRef.current = new AudioContext({ sampleRate: 16000 });
      const source = audioContextRef.current.createMediaStreamSource(stream);
      processorRef.current = audioContextRef.current.createScriptProcessor(4096, 1, 1);

      processorRef.current.onaudioprocess = (e) => {
        const inputData = e.inputBuffer.getChannelData(0);
        const pcm16 = float32ToInt16(inputData);
        const base64 = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)));
        
        if (sessionRef.current) {
          sessionRef.current.sendRealtimeInput({
            audio: { data: base64, mimeType: 'audio/pcm;rate=16000' }
          });
        }
      };

      source.connect(processorRef.current);
      processorRef.current.connect(audioContextRef.current.destination);
    } catch (err) {
      console.error("Microphone access denied:", err);
      stopVoice();
    }
  };

  const playNextInQueue = () => {
    if (audioQueueRef.current.length === 0) {
      isPlayingRef.current = false;
      setVoiceState(prev => ({ ...prev, isSpeaking: false }));
      return;
    }

    isPlayingRef.current = true;
    setVoiceState(prev => ({ ...prev, isSpeaking: true }));
    const pcmData = audioQueueRef.current.shift()!;
    
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext({ sampleRate: 24000 });
    }

    const buffer = audioContextRef.current.createBuffer(1, pcmData.length, 24000);
    buffer.getChannelData(0).set(pcmData);
    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContextRef.current.destination);
    source.onended = playNextInQueue;
    source.start();
  };

  const stopPlayback = () => {
    audioQueueRef.current = [];
    isPlayingRef.current = false;
    setVoiceState(prev => ({ ...prev, isSpeaking: false }));
  };

  // Audio Utils
  const float32ToInt16 = (buffer: Float32Array) => {
    const l = buffer.length;
    const buf = new Int16Array(l);
    for (let i = 0; i < l; i++) {
      buf[i] = Math.min(1, buffer[i]) * 0x7FFF;
    }
    return buf;
  };

  const base64ToFloat32 = (base64: string) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768.0;
    }
    return float32;
  };

  return (
    <div className="flex flex-col h-screen bg-[#050505] text-white selection:bg-violet-500/30">
      {/* Header */}
      <header className="flex items-center justify-between px-6 py-4 glass z-20">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-violet-600 to-fuchsia-600 flex items-center justify-center shadow-lg shadow-violet-500/20">
            <div className="w-4 h-4 rounded-full bg-white/20 animate-pulse" />
          </div>
          <h1 className="font-display font-bold text-xl tracking-tight">ELEXUS</h1>
        </div>
        
        <div className="flex items-center gap-4">
          <button
            onClick={clearChat}
            className="text-[10px] uppercase tracking-widest text-white/40 hover:text-white transition-colors"
          >
            Clear History
          </button>
          <div className="flex items-center gap-2 bg-white/5 p-1 rounded-full border border-white/10">
            <button
              onClick={() => setMode('typing')}
              className={cn(
                "px-4 py-1.5 rounded-full text-sm font-medium transition-all duration-300",
                mode === 'typing' ? "bg-white text-black shadow-xl" : "text-white/60 hover:text-white"
              )}
            >
              <Keyboard className="w-4 h-4 inline-block mr-2" />
              Typing
            </button>
            <button
              onClick={() => setMode('voice')}
              className={cn(
                "px-4 py-1.5 rounded-full text-sm font-medium transition-all duration-300",
                mode === 'voice' ? "bg-white text-black shadow-xl" : "text-white/60 hover:text-white"
              )}
            >
              <Mic className="w-4 h-4 inline-block mr-2" />
              Voice
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 relative overflow-hidden flex flex-col items-center justify-center">
        {/* Background Aura */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden">
          <motion.div
            animate={{
              scale: voiceState.isListening || voiceState.isSpeaking ? [1, 1.2, 1] : 1,
              opacity: voiceState.isListening || voiceState.isSpeaking ? 0.8 : 0.4,
            }}
            transition={{ duration: 2, repeat: Infinity }}
            className={cn(
              "aura-orb w-[600px] h-[600px] transition-colors duration-1000",
              voiceState.isListening ? "bg-violet-600" : voiceState.isSpeaking ? "bg-fuchsia-600" : "bg-blue-600"
            )}
          />
        </div>

        <AnimatePresence mode="wait">
          {mode === 'voice' ? (
            <motion.div
              key="voice-mode"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 1.1 }}
              className="z-10 flex flex-col items-center gap-12"
            >
              <div className="relative">
                <motion.div
                  animate={{
                    scale: voiceState.isListening || voiceState.isSpeaking ? [1, 1.1, 1] : 1,
                    rotate: 360,
                  }}
                  transition={{
                    scale: { duration: 2, repeat: Infinity },
                    rotate: { duration: 20, repeat: Infinity, ease: "linear" }
                  }}
                  className="w-48 h-48 rounded-full border-2 border-white/10 flex items-center justify-center relative"
                >
                  <div className="absolute inset-0 rounded-full border-t-2 border-violet-500 animate-spin" style={{ animationDuration: '3s' }} />
                  <div className="w-40 h-40 rounded-full glass flex items-center justify-center">
                    {voiceState.isSpeaking ? (
                      <Volume2 className="w-12 h-12 text-violet-400 animate-pulse" />
                    ) : voiceState.isListening ? (
                      <Mic className="w-12 h-12 text-violet-400 animate-bounce" />
                    ) : (
                      <MicOff className="w-12 h-12 text-white/20" />
                    )}
                  </div>
                </motion.div>
              </div>

              <div className="text-center space-y-2">
                <h2 className="text-2xl font-display font-bold tracking-tight">
                  {voiceState.isConnecting ? "Connecting..." : 
                   voiceState.isListening ? "Listening..." : 
                   voiceState.isSpeaking ? "Elexus is speaking" : "Ready to talk"}
                </h2>
                <p className="text-white/40 text-sm">
                  {voiceState.isListening ? "I'm listening to you" : "Click the button to start"}
                </p>
              </div>

              <button
                onClick={voiceState.isListening ? stopVoice : startVoice}
                disabled={voiceState.isConnecting}
                className={cn(
                  "px-8 py-4 rounded-full font-bold text-lg transition-all duration-500 transform hover:scale-105 active:scale-95",
                  voiceState.isListening 
                    ? "bg-red-500/10 border border-red-500/50 text-red-500 hover:bg-red-500/20" 
                    : "bg-white text-black shadow-2xl shadow-white/10"
                )}
              >
                {voiceState.isListening ? "End Conversation" : "Start Voice AI"}
              </button>
            </motion.div>
          ) : (
            <motion.div
              key="typing-mode"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="z-10 w-full max-w-3xl h-[70vh] flex flex-col glass rounded-3xl overflow-hidden border border-white/10 shadow-2xl"
            >
              {/* Chat Messages */}
              <div 
                ref={chatRef}
                className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-hide"
              >
                {messages.length === 0 && (
                  <div className="h-full flex flex-col items-center justify-center text-center space-y-4 opacity-40">
                    <div className="w-16 h-16 rounded-2xl border-2 border-dashed border-white/20 flex items-center justify-center">
                      <Send className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="font-display font-bold text-lg">Start a conversation</h3>
                      <p className="text-sm">Type anything to begin chatting with Aura</p>
                    </div>
                  </div>
                )}
                {messages.map((msg) => (
                  <motion.div
                    key={msg.id}
                    initial={{ opacity: 0, x: msg.role === 'user' ? 20 : -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    className={cn(
                      "flex flex-col max-w-[80%]",
                      msg.role === 'user' ? "ml-auto items-end" : "mr-auto items-start"
                    )}
                  >
                    <div className={cn(
                      "px-4 py-3 rounded-2xl text-sm",
                      msg.role === 'user' 
                        ? "bg-violet-600 text-white rounded-tr-none" 
                        : "bg-white/5 border border-white/10 text-gray-200 rounded-tl-none"
                    )}>
                      <div className="markdown-body">
                        <ReactMarkdown>{msg.content}</ReactMarkdown>
                      </div>
                    </div>
                    <span className="text-[10px] text-white/20 mt-1 px-1">
                      {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </motion.div>
                ))}
                {isTyping && (
                  <div className="flex items-center gap-2 text-white/40 text-xs animate-pulse">
                    <div className="w-1.5 h-1.5 rounded-full bg-current" />
                    <div className="w-1.5 h-1.5 rounded-full bg-current" />
                    <div className="w-1.5 h-1.5 rounded-full bg-current" />
                    <span>Elexus is thinking...</span>
                  </div>
                )}
              </div>

              {/* Chat Input */}
              <div className="p-4 bg-black/40 border-t border-white/5">
                <div className="relative flex items-center">
                  <input
                    type="text"
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                    placeholder="Type your message..."
                    className="w-full bg-white/5 border border-white/10 rounded-2xl px-5 py-4 pr-14 text-sm focus:outline-none focus:border-violet-500/50 transition-all placeholder:text-white/20"
                  />
                  <button
                    onClick={handleSend}
                    disabled={!inputText.trim() || isTyping}
                    className="absolute right-2 p-2.5 rounded-xl bg-violet-600 text-white hover:bg-violet-500 disabled:opacity-50 disabled:hover:bg-violet-600 transition-all"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Footer / Status */}
      <footer className="px-6 py-3 flex items-center justify-between text-[10px] uppercase tracking-[0.2em] text-white/20 font-medium">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <div className={cn("w-1 h-1 rounded-full", voiceState.isListening ? "bg-green-500 animate-pulse" : "bg-white/20")} />
            VOICE ENGINE: {voiceState.isListening ? "ACTIVE" : "IDLE"}
          </div>
          <div className="flex items-center gap-1.5">
            <div className={cn("w-1 h-1 rounded-full", isTyping ? "bg-violet-500 animate-pulse" : "bg-white/20")} />
            TEXT ENGINE: {isTyping ? "PROCESSING" : "READY"}
          </div>
        </div>
        <div>ELEXUS v1.0 // MULTIMODAL INTERFACE</div>
      </footer>
    </div>
  );
}
