import { createContext } from 'react';

export const ChatImagePreviewContext = createContext<((src: string, name: string) => void) | null>(null);
export const MarkdownImageLinkContext = createContext(false);
