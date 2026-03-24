export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export type AssistantMode = 'typing' | 'voice';

export interface VoiceState {
  isListening: boolean;
  isSpeaking: boolean;
  isConnecting: boolean;
}
