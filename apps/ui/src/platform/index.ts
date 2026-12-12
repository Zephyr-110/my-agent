import { Capacitor } from '@capacitor/core';
import { android } from './android.ts';
import { web } from './web.ts';

export const platform = Capacitor.getPlatform() === 'android' ? android : web;
