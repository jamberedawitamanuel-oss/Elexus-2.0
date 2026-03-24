import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export const typingModel = "gemini-3-flash-preview";
export const voiceModel = "gemini-2.5-flash-native-audio-preview-12-2025";

export function getAI() {
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
}
