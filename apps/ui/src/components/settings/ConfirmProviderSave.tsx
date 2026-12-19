import { useEffect, useRef } from 'react';
import { useBackOverlay } from '../../lib/appBack';
import { dismissMobileKeyboard } from '../../lib/mobileKeyboard';
import type { LlmProtocol } from '@my-agent/shared';

const PROTOCOL_LABELS: Record<LlmProtocol, string> = {
  'openai-compatible': 'OpenAI 兼容协议',
  openai: 'OpenAI 官方协议',
  anthropic: 'Anthropic 协议',
  google: 'Google Gemini 协议',
};

export function ConfirmProviderSave({ provider, protocol, endpoint, replacesKey, cancel, confirm }: {
  provider: string;
  protocol: LlmProtocol;
  endpoint: string;
  replacesKey: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useBackOverlay(true, cancel);
  useEffect(() => {
    const element = dialog.current!;
    dismissMobileKeyboard();
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="provider-save-title"
      onCancel={(event) => { event.preventDefault(); cancel(); }}
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto w-[min(90vw,28rem)] max-h-[85dvh] overflow-y-auto rounded-[var(--radius-card)] bg-[var(--bg-surface)] text-[var(--text-primary)] p-6 space-y-4 shadow-xl backdrop:bg-[var(--bg-overlay)]"
    >
      <h2 id="provider-save-title" className="text-xl font-bold">确认保存凭证</h2>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt>服务商</dt><dd className="break-all">{provider}</dd>
        <dt>接口协议</dt><dd>{PROTOCOL_LABELS[protocol]}</dd>
        <dt>接口地址</dt><dd className="break-all">{endpoint || '服务商默认地址'}</dd>
        <dt>密钥</dt><dd>{replacesKey ? '使用刚输入的密钥' : '保留原有密钥设置'}</dd>
      </dl>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={cancel} className="btn-secondary px-4 py-2 cursor-pointer">取消</button>
        <button type="button" onClick={confirm} className="btn-primary px-4 py-2 cursor-pointer">确认保存</button>
      </div>
    </dialog>
  );
}
