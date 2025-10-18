import { GoogleGenAI, FunctionDeclaration, Type, Modality } from "@google/genai";

// Fix: Added missing type definitions for ChatMessage, Reminder, and UserProfile.
export interface ChatMessage {
    id: string;
    sender: 'user' | 'bot';
    text: string;
    image?: { mimeType: string; data: string } | null;
}

export interface Reminder {
    id: string;
    title: string;
    type: 'watering' | 'fertilizing' | 'care';
    dueDate: number; // Storing as a timestamp for easy sorting and comparison
}

export interface UserProfile {
    name: string;
    picture: string;
    email: string;
    gender?: 'male' | 'female';
}