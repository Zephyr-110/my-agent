export const COPY_FEEDBACK_MS = 1500;

export const COPY_FALLBACK_TOAST_MESSAGE = '自动复制失败，请长按文本手动复制';

type ToastListener = (message: string) => void;
const toastListeners = new Set<ToastListener>();

export function subscribeGlobalToast(listener: ToastListener): () => void {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
  };
}

export function emitGlobalToast(message: string): void {
  for (const listener of toastListeners) {
    listener(message);
  }
}

/**
 * Copies pure plain text (zero HTML) with mobile-WebView-safe fallback:
 * 1. `navigator.clipboard.writeText(text)` (primary)
 * 2. Off-screen readonly `<textarea>` + `document.execCommand('copy')` (fallback)
 * 3. Emits a global toast instructing manual long-press copy if both fail.
 */
export async function copyPlainText(
  text: string,
  options: { notifyOnFailure?: boolean } = {}
): Promise<boolean> {
  const { notifyOnFailure = true } = options;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea + execCommand fallback
    }
  }

  if (typeof document !== 'undefined') {
    let textarea: HTMLTextAreaElement | null = null;
    try {
      textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      textarea.style.fontSize = '16px';
      document.body.appendChild(textarea);

      const selection = document.getSelection();
      const previousRange =
        selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;

      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);

      const copied = document.execCommand('copy');

      if (previousRange && selection) {
        selection.removeAllRanges();
        selection.addRange(previousRange);
      }

      if (copied) {
        return true;
      }
    } catch {
      // Fall through to failure toast
    } finally {
      if (textarea && textarea.parentNode) {
        textarea.parentNode.removeChild(textarea);
      }
    }
  }

  if (notifyOnFailure) {
    emitGlobalToast(COPY_FALLBACK_TOAST_MESSAGE);
  }
  return false;
}
