import { Geist, JetBrains_Mono } from 'next/font/google';

const geist = Geist({ subsets: ['latin', 'vietnamese'], variable: '--font-geist-sans' });
const jetbrainsMono = JetBrains_Mono({ subsets: ['latin', 'vietnamese'], variable: '--font-jetbrains-mono' });

/** The class names that put the app's two typefaces on `<html>`; every root layout sets them. */
export const fontVariables = `${geist.variable} ${jetbrainsMono.variable}`;
