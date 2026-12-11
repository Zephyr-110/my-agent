import { useLayoutEffect, useState } from 'react';
import type { Attachment } from '@my-agent/shared';
import { api } from '../../lib/api';
import { UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE, validateClientChatFile } from '../../lib/uploadValidation';

interface PendingComposerAttachment {
  localId: string;
  fileName: string;
  sizeBytes: number;
  previewUrl: string | null;
  progress: number;
  status: 'uploading' | 'ready' | 'error';
  error?: string;
  uploaded?: Attachment;
}

export function useComposerAttachments(sessionId: string, persona: 'ops' | 'pet') {
  const [pendingAttachments, setPendingAttachments] = useState<PendingComposerAttachment[]>([]);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [scope, setScope] = useState(() => ({ sessionId, persona, draft: new Map<string, string | null>() }));
  if (scope.sessionId !== sessionId || scope.persona !== persona) {
    setScope({ sessionId, persona, draft: new Map() });
    setPendingAttachments([]);
    setUploadNotice(null);
  }
  const { draft } = scope;
  useLayoutEffect(() => () => clearDraft(draft), [draft]);

  const handleFilesSelected = (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploadNotice(null);

    const activeCount = pendingAttachments.filter((item) => item.status !== 'error').length;
    const remainingSlots = UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE - activeCount;
    if (remainingSlots <= 0) {
      setUploadNotice(`单条消息最多附带 ${UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE} 个附件。`);
      return;
    }
    if (files.length > remainingSlots) {
      setUploadNotice(`单条消息最多 ${UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE} 个附件，已自动选取前 ${remainingSlots} 个。`);
    }

    for (const file of files.slice(0, remainingSlots)) {
      const check = validateClientChatFile(file);
      if (!check.ok) {
        setUploadNotice(check.error);
        continue;
      }

      const localId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const isImg = file.type.startsWith('image/') && !file.name.toLowerCase().endsWith('.svg') && !file.type.includes('svg');
      const previewUrl = isImg ? URL.createObjectURL(file) : null;
      draft.set(localId, previewUrl);
      setPendingAttachments((prev) => [...prev, {
        localId, fileName: file.name, sizeBytes: file.size, previewUrl, progress: 2, status: 'uploading',
      }]);

      const updateAttachment = (updates: Partial<PendingComposerAttachment>) => {
        if (!draft.has(localId)) return;
        setPendingAttachments((prev) => prev.map((item) =>
          item.localId === localId ? { ...item, ...updates } : item
        ));
      };

      void api.uploadFile(file, {
        purpose: 'chat',
        sessionId: sessionId || undefined,
        onProgress: (progress) => updateAttachment({ progress }),
      }).then(({ id, kind, name, mime_type, size_bytes, path, url, created_at }) => {
        updateAttachment({ progress: 100, status: 'ready', uploaded: { id, kind, name, mime_type, size_bytes, path, url, created_at } });
      }).catch((err) => {
        if (!draft.has(localId)) return;
        const message = err instanceof Error ? err.message : '上传失败';
        setUploadNotice(message);
        updateAttachment({ status: 'error', error: message });
      });
    }
  };

  const handleRemovePendingAttachment = (localId: string) => {
    const url = draft.get(localId);
    if (url) URL.revokeObjectURL(url);
    draft.delete(localId);
    setPendingAttachments((prev) => prev.filter((item) => item.localId !== localId));
  };

  const clearPendingAttachments = () => {
    clearDraft(draft);
    setPendingAttachments([]);
  };

  return {
    pendingAttachments,
    uploadNotice,
    setUploadNotice,
    handleFilesSelected,
    handleRemovePendingAttachment,
    clearPendingAttachments,
    isUploadingAttachments: pendingAttachments.some((item) => item.status === 'uploading'),
    readyAttachments: pendingAttachments.flatMap((item) => item.status === 'ready' && item.uploaded ? [item.uploaded] : []),
  };
}

function clearDraft(draft: Map<string, string | null>) {
  for (const url of draft.values()) if (url) URL.revokeObjectURL(url);
  draft.clear();
}
