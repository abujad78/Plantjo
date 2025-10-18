import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality, Blob, LiveSession, FunctionDeclaration, Type } from '@google/genai';
import { ChatMessage as ChatMessageType, Reminder as ReminderType, UserProfile } from './types';
import { generateResponse, setCareReminderTool, generateSpeech, showRemindersTool, showTipsTool, logoutTool } from './services/geminiService';
import ChatBubble from './components/ChatBubble';
import UserInput from './components/UserInput';
import Loader from './components/Loader';
import { Header } from './components/Header';
import RemindersModal from './components/RemindersModal';
import TipsModal from './components/TipsModal';
import GuestInfoModal from './components/GuestInfoModal';
import { encode, decode, decodeAudioData } from './utils/audioUtils';

const App: React.FC = () => {
    // Attempt to load user from localStorage on initial load
    const [user, setUser] = useState<UserProfile | null>(() => {
        try {
            const storedUser = localStorage.getItem('userProfile');
            return storedUser ? JSON.parse(storedUser) : null;
        } catch {
            localStorage.removeItem('userProfile');
            return null;
        }
    });

    const [messages, setMessages] = useState<ChatMessageType[]>([]);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);
    const [reminders, setReminders] = useState<ReminderType[]>([]);
    const [isRemindersModalOpen, setIsRemindersModalOpen] = useState<boolean>(false);
    const [isTipsModalOpen, setIsTipsModalOpen] = useState<boolean>(false);
    const [isRecording, setIsRecording] = useState<boolean>(false);
    
    // Auth State - Simplified for guest-only mode
    const [isGuestInfoModalOpen, setIsGuestInfoModalOpen] = useState<boolean>(!user);
    
    // TTS State
    const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
    const [isTtsLoading, setIsTtsLoading] = useState<string | null>(null);
    
    // --- Refs ---
    const chatContainerRef = useRef<HTMLDivElement>(null);
    const ttsAudioContextRef = useRef<AudioContext | null>(null);
    const ttsSourceRef = useRef<AudioBufferSourceNode | null>(null);
    const ttsRequestRef = useRef<string | null>(null); // To handle TTS race conditions
    const lastAutoplayedMessageId = useRef<string | null>(null); // To prevent autoplay loops
    const sessionPromiseRef = useRef<Promise<LiveSession> | null>(null);
    const inputAudioContextRef = useRef<AudioContext | null>(null);
    const outputAudioContextRef = useRef<AudioContext | null>(null);
    const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const mediaStreamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const inputTranscriptionRef = useRef('');
    const outputTranscriptionRef = useRef('');
    const nextStartTime = useRef(0);
    const playingSources = useRef(new Set<AudioBufferSourceNode>());


    // --- Persistence Logic ---
    // Load state from localStorage on initial render for messages and reminders
    useEffect(() => {
        try {
            const storedMessages = localStorage.getItem('chatMessages');
            if (storedMessages) {
                setMessages(JSON.parse(storedMessages));
            }

            const storedReminders = localStorage.getItem('reminders');
            if (storedReminders) {
                setReminders(JSON.parse(storedReminders));
            }
        } catch (error) {
            console.error("Failed to load data from localStorage", error);
            localStorage.clear(); // Clear potentially corrupted data
        }
    }, []);

    // Save user profile to localStorage
    useEffect(() => {
        if (user) {
            localStorage.setItem('userProfile', JSON.stringify(user));
        }
    }, [user]);

    // Save chat messages to localStorage
    useEffect(() => {
        if (messages.length > 0) {
            localStorage.setItem('chatMessages', JSON.stringify(messages));
        } else {
             localStorage.removeItem('chatMessages');
        }
    }, [messages]);

    // Save reminders to localStorage
    useEffect(() => {
        localStorage.setItem('reminders', JSON.stringify(reminders));
    }, [reminders]);

    // --- Auth Logic (Simplified) ---
    const handleLogout = useCallback(() => {
        setUser(null);
        setMessages([]);
        setReminders([]);

        // Clear localStorage
        localStorage.removeItem('userProfile');
        localStorage.removeItem('chatMessages');
        localStorage.removeItem('reminders');
        
        // Show the modal to create a new guest user
        setIsGuestInfoModalOpen(true);
    }, []);
    
    // Effect to set the initial message for a new or returning user
    useEffect(() => {
        if (user && messages.length === 0) {
            setMessages([
                {
                    id: '1',
                    sender: 'bot',
                    text: `أهلاً بك يا ${user.name.split(' ')[0]}! أنا وردة جورية. كيف حال نباتاتك اليوم؟`
                }
            ]);
        }
    }, [user, messages.length]);


    // --- Other Effects ---
    useEffect(() => {
        if (chatContainerRef.current) {
            chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
        }
    }, [messages]);
    

    // --- Text-to-Speech Logic ---
    const stopTtsPlayback = useCallback(() => {
        if (ttsSourceRef.current) {
            ttsSourceRef.current.onended = null;
            ttsSourceRef.current.stop();
            ttsSourceRef.current = null;
        }
        setPlayingMessageId(null);
    }, []);

    const handlePlayTextToSpeech = useCallback(async (messageId: string, text: string) => {
        if (playingMessageId === messageId) {
            stopTtsPlayback();
            return;
        }

        stopTtsPlayback();
        const currentRequestId = messageId;
        ttsRequestRef.current = currentRequestId;

        setIsTtsLoading(currentRequestId);
        setPlayingMessageId(currentRequestId);

        try {
            if (!ttsAudioContextRef.current || ttsAudioContextRef.current.state === 'closed') {
                ttsAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
            }
            
            const audioBase64 = await generateSpeech(text);

            if (ttsRequestRef.current !== currentRequestId) return;

            const audioBuffer = await decodeAudioData(decode(audioBase64), ttsAudioContextRef.current, 24000, 1);

            if (ttsRequestRef.current !== currentRequestId) return;

            const source = ttsAudioContextRef.current.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(ttsAudioContextRef.current.destination);
            
            ttsSourceRef.current = source;
            source.onended = () => {
                if (ttsSourceRef.current === source) {
                    setPlayingMessageId(null);
                    ttsSourceRef.current = null;
                }
            };
            source.start();

        } catch (err) {
            if (ttsRequestRef.current === currentRequestId) {
                console.error("TTS Error:", err);
                setError("عذراً، لم أستطع التحدث الآن.");
                setPlayingMessageId(null);
            }
        } finally {
            if (ttsRequestRef.current === currentRequestId) {
                setIsTtsLoading(null);
            }
        }
    }, [playingMessageId, stopTtsPlayback]);
    
    // Effect to autoplay bot messages
    useEffect(() => {
        const lastMessage = messages[messages.length - 1];
        if (lastMessage && lastMessage.sender === 'bot' && lastAutoplayedMessageId.current !== lastMessage.id) {
            lastAutoplayedMessageId.current = lastMessage.id;
            handlePlayTextToSpeech(lastMessage.id, lastMessage.text);
        }
    }, [messages, handlePlayTextToSpeech]);


    // --- Core App Logic Handlers ---
     const handleGuestInfoSubmit = useCallback((name: string, gender: 'male' | 'female') => {
        const userFirstName = name.split(' ')[0];
        setUser({
            name: userFirstName,
            picture: 'https://i.postimg.cc/K81n6cSx/VID-20251017-WA0000-unscreen.gif',
            email: 'guest@example.com',
            gender: gender,
        });
        setMessages([]); // Clear any previous messages before showing the new welcome message
        setIsGuestInfoModalOpen(false);
    }, []);

    const handleAddReminder = useCallback((title: string, type: 'watering' | 'fertilizing' | 'care', dueDate: number) => {
        const newReminder: ReminderType = {
            id: Date.now().toString(),
            title,
            type,
            dueDate,
        };
        setReminders(prev => [...prev, newReminder].sort((a, b) => a.dueDate - b.dueDate));
    }, []);

    const handleDeleteReminder = useCallback((id: string) => {
        setReminders(prev => prev.filter(r => r.id !== id));
    }, []);


    const handleSendMessage = useCallback(async (userInput: string, image: { mimeType: string; data: string } | null) => {
        if (!userInput.trim() && !image) return;

        stopTtsPlayback();
        setIsLoading(true);
        setError(null);

        const userMessage: ChatMessageType = {
            id: Date.now().toString(),
            sender: 'user',
            text: userInput,
            image: image
        };

        setMessages(prev => [...prev, userMessage]);

        try {
            const botResponseText = await generateResponse(userInput, image, user?.gender);
            const botMessage: ChatMessageType = {
                id: (Date.now() + 1).toString(),
                sender: 'bot',
                text: botResponseText
            };
            setMessages(prev => [...prev, botMessage]);
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : 'حدث خطأ غير متوقع.';
            setError('عذراً، لم أستطع الرد الآن. ربما الشبكة ضعيفة أو أنا مشغولة بسقي نباتاتي. حاول مرة أخرى بعد قليل.');
            console.error('Gemini API Error:', errorMessage);
        } finally {
            setIsLoading(false);
        }
    }, [stopTtsPlayback, user]);

    // --- Voice Assistant Logic ---
    const stopRecording = useCallback(async () => {
        if (sessionPromiseRef.current) {
            const session = await sessionPromiseRef.current;
            session.close();
            sessionPromiseRef.current = null;
        }
        if (mediaStreamSourceRef.current && scriptProcessorRef.current) {
            mediaStreamSourceRef.current.disconnect(scriptProcessorRef.current);
            scriptProcessorRef.current.disconnect(inputAudioContextRef.current!.destination);
        }
        inputAudioContextRef.current?.close();
        outputAudioContextRef.current?.close();
        setIsRecording(false);
    }, []);

    const toggleRecording = useCallback(async () => {
        if (isRecording) {
            await stopRecording();
            return;
        }
        
        setError(null);
        setIsRecording(true);

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY! });

            inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
            outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
            nextStartTime.current = 0;

            sessionPromiseRef.current = ai.live.connect({
                model: 'gemini-2.5-flash-native-audio-preview-09-2025',
                callbacks: {
                    onopen: () => {
                        mediaStreamSourceRef.current = inputAudioContextRef.current!.createMediaStreamSource(stream);
                        scriptProcessorRef.current = inputAudioContextRef.current!.createScriptProcessor(4096, 1, 1);
                        
                        scriptProcessorRef.current.onaudioprocess = (audioProcessingEvent) => {
                            const inputData = audioProcessingEvent.inputBuffer.getChannelData(0);
                            const l = inputData.length;
                            const int16 = new Int16Array(l);
                            for (let i = 0; i < l; i++) {
                                const s = Math.max(-1, Math.min(1, inputData[i]));
                                int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                            }
                            const pcmBlob: Blob = {
                                data: encode(new Uint8Array(int16.buffer)),
                                mimeType: 'audio/pcm;rate=16000',
                            };
                            sessionPromiseRef.current?.then((session) => {
                                session.sendRealtimeInput({ media: pcmBlob });
                            });
                        };
                        mediaStreamSourceRef.current.connect(scriptProcessorRef.current);
                        scriptProcessorRef.current.connect(inputAudioContextRef.current.destination);
                    },
                    onmessage: async (message: LiveServerMessage) => {
                        if (message.serverContent?.inputTranscription) {
                            inputTranscriptionRef.current += message.serverContent.inputTranscription.text;
                        }
                        if (message.serverContent?.outputTranscription) {
                            outputTranscriptionRef.current += message.serverContent.outputTranscription.text;
                        }
                        if (message.serverContent?.turnComplete) {
                            const userInput = inputTranscriptionRef.current.trim();
                            const botResponse = outputTranscriptionRef.current.trim();
                            
                            if (userInput) {
                                setMessages(prev => [...prev, { id: Date.now().toString(), sender: 'user', text: userInput }]);
                            }
                            if (botResponse) {
                                setMessages(prev => [...prev, { id: (Date.now() + 1).toString(), sender: 'bot', text: botResponse }]);
                            }
                            inputTranscriptionRef.current = '';
                            outputTranscriptionRef.current = '';
                        }
                        
                        const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
                        if (audioData) {
                            const audioBuffer = await decodeAudioData(decode(audioData), outputAudioContextRef.current!, 24000, 1);
                            const currentTime = outputAudioContextRef.current!.currentTime;
                            const startTime = Math.max(currentTime, nextStartTime.current);
                            const source = outputAudioContextRef.current!.createBufferSource();
                            source.buffer = audioBuffer;
                            source.connect(outputAudioContextRef.current!.destination);
                            source.start(startTime);
                            nextStartTime.current = startTime + audioBuffer.duration;
                            playingSources.current.add(source);
                            source.onended = () => playingSources.current.delete(source);
                        }

                        if (message.serverContent?.interrupted) {
                             playingSources.current.forEach(source => source.stop());
                             playingSources.current.clear();
                             nextStartTime.current = 0;
                        }

                        if(message.toolCall?.functionCalls) {
                            for (const fc of message.toolCall.functionCalls) {
                                 let result = 'تمام، تم.'; // Default result
                                 let functionName = fc.name;

                                if (functionName === 'setCareReminder') {
                                    const { title, type, datetime } = fc.args;
                                    if (title && type && datetime) {
                                        const dueDate = new Date(datetime).getTime();
                                        handleAddReminder(title, type, dueDate);
                                        result = `تم ضبط تذكير لـ ${title}`;
                                    } else {
                                        result = 'لم أتمكن من ضبط التذكير، المعلومات ناقصة.';
                                    }
                                } else if (functionName === 'showReminders') {
                                    setIsRemindersModalOpen(true);
                                    result = 'فتحت لك التذكيرات.';
                                } else if (functionName === 'showTips') {
                                    setIsTipsModalOpen(true);
                                    result = 'تفضل، هذه بعض النصائح.';
                                } else if (functionName === 'logout') {
                                    handleLogout();
                                    result = 'جاري إعادة البدء. مع السلامة!';
                                }

                                const session = await sessionPromiseRef.current;
                                session?.sendToolResponse({
                                    functionResponses: {
                                        id: fc.id,
                                        name: functionName,
                                        response: { result: result }
                                    }
                                });
                            }
                        }
                    },
                    onclose: () => stream.getTracks().forEach(track => track.stop()),
                    onerror: (e) => {
                        console.error('Live session error:', e);
                        setError('حدث خطأ في الاتصال الصوتي. الرجاء المحاولة مرة أخرى.');
                        stream.getTracks().forEach(track => track.stop());
                    },
                },
                config: {
                    responseModalities: [Modality.AUDIO],
                    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    tools: [{ functionDeclarations: [setCareReminderTool, showRemindersTool, showTipsTool, logoutTool] }]
                },
            });
        } catch (err) {
            console.error("Failed to start recording:", err);
            setError("لم أتمكن من الوصول إلى الميكروفون. يرجى التحقق من الأذونات.");
            setIsRecording(false);
        }
    }, [isRecording, handleAddReminder, stopRecording, handleLogout]);

    if (!user) {
        // This will only be true for a brief moment on the first load before the modal is shown.
        // The GuestInfoModal will handle the user creation flow.
        return (
            <>
                <GuestInfoModal
                    isOpen={isGuestInfoModalOpen}
                    onSubmit={handleGuestInfoSubmit}
                />
                {/* Render a minimal loader or empty state while the modal is the primary view */}
                <div className="flex h-screen w-full items-center justify-center">
                    <Loader />
                </div>
            </>
        );
    }


    return (
        <>
            <div className="flex flex-col h-screen bg-green-100/50 max-w-3xl mx-auto shadow-2xl">
                <Header 
                    user={user}
                    onLogout={handleLogout}
                    onToggleReminders={() => setIsRemindersModalOpen(true)}
                    onToggleTips={() => setIsTipsModalOpen(true)}
                />
                <div ref={chatContainerRef} className="flex-1 overflow-y-auto p-6 space-y-6">
                    {messages.map(msg => (
                        <ChatBubble 
                            key={msg.id} 
                            message={msg}
                            onPlayAudio={handlePlayTextToSpeech}
                            onShowReminders={() => setIsRemindersModalOpen(true)}
                            playingMessageId={playingMessageId}
                            isTtsLoading={isTtsLoading === msg.id}
                        />
                    ))}
                    {isLoading && (
                        <div className="flex justify-start items-center space-x-3 rtl:space-x-reverse">
                           <img src="https://i.postimg.cc/K81n6cSx/VID-20251017-WA0000-unscreen.gif" alt="Avatar" className="w-10 h-10 rounded-full object-cover border-2 border-white shadow-md" />
                           <div className="bg-white p-3 rounded-lg shadow-md">
                             <Loader />
                           </div>
                        </div>
                    )}
                     {error && (
                        <div className="flex justify-center">
                            <div className="bg-red-100 border-l-4 border-red-500 text-red-700 p-4 rounded-md shadow-md" role="alert">
                                <p className="font-bold">خطأ</p>
                                <p>{error}</p>
                            </div>
                        </div>
                    )}
                </div>
                <UserInput 
                    onSendMessage={handleSendMessage} 
                    isLoading={isLoading || isRecording}
                    isRecording={isRecording}
                    onToggleRecording={toggleRecording}
                />
            </div>
            <RemindersModal
                isOpen={isRemindersModalOpen}
                onClose={() => setIsRemindersModalOpen(false)}
                reminders={reminders}
                onAddReminder={handleAddReminder}
                onDeleteReminder={handleDeleteReminder}
            />
            <TipsModal
                isOpen={isTipsModalOpen}
                onClose={() => setIsTipsModalOpen(false)}
            />
            <GuestInfoModal
                isOpen={isGuestInfoModalOpen}
                onSubmit={handleGuestInfoSubmit}
            />
        </>
    );
};

export default App;