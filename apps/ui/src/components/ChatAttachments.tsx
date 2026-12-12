import { useBackOverlay } from '../lib/appBack';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Download, FileText, Film, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { Attachment } from '@my-agent/shared';
import { downloadAuthenticatedFile, useAuthenticatedMediaUrl } from '../lib/authMedia';
import { useAnimatedPresence } from '../lib/motionOrchestration';
import { formatFileSize } from '../lib/uploadValidation';
import { ChatImagePreviewContext, MarkdownImageLinkContext } from './chat/imagePreviewContext';

export function MarkdownImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const openPreview = useContext(ChatImagePreviewContext);
  const inLink = useContext(MarkdownImageLinkContext);
  const uploadPath = openPreview && src?.startsWith('/api/uploads/') ? src : null;
  const media = useAuthenticatedMediaUrl(uploadPath);
  const imageSrc = uploadPath ? media.url : src;
  const name = alt || title || '图片';

  if (!imageSrc) return <span>{name}{media.loading ? '…' : ''}</span>;
  const image = <img src={imageSrc} alt={alt ?? ''} title={title} loading="lazy" className={`max-w-full h-auto ${openPreview ? 'max-h-80 object-contain' : ''}`} />;
  if (!openPreview || inLink) return image;

  return (
    <button
      type="button"
      className="inline-block max-w-full cursor-zoom-in align-middle"
      aria-label={`查看大图 ${name}`}
      onClick={() => openPreview(imageSrc, name)}
    >
      {image}
    </button>
  );
}

function ImageAttachmentTile({
  att,
  onOpenLightbox,
}: {
  att: Attachment;
  onOpenLightbox: (src: string, name: string) => void;
}) {
  const media = useAuthenticatedMediaUrl(att.url);

  if (media.loading) {
    return (
      <div className="h-32 w-32 rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] flex items-center justify-center">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--text-muted)]" />
      </div>
    );
  }

  if (media.error || !media.url) {
    return (
      <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-muted)] inline-flex items-center gap-1.5">
        <ImageIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate max-w-[180px]">{att.name}（加载失败）</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpenLightbox(media.url!, att.name)}
      className="group relative block rounded-[var(--radius-control)] overflow-hidden border border-[var(--border)] bg-[var(--bg-soft)] cursor-pointer max-w-[240px]"
      aria-label={`查看大图 ${att.name}`}
    >
      <img
        src={media.url}
        alt={att.name}
        loading="lazy"
        className="max-h-56 w-auto max-w-full object-cover block"
      />
    </button>
  );
}

function VideoAttachmentCard({ att }: { att: Attachment }) {
  const media = useAuthenticatedMediaUrl(att.url);

  return (
    <div className="w-full max-w-[300px] rounded-[var(--radius-control)] overflow-hidden border border-[var(--border)] bg-[var(--terminal-bg)]">
      {media.loading ? (
        <div className="h-40 flex items-center justify-center text-xs text-[var(--terminal-muted)] gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>正在加载视频…</span>
        </div>
      ) : media.error || !media.url ? (
        <div className="px-3 py-3 text-xs text-[var(--terminal-muted)] flex items-center gap-2">
          <Film className="h-4 w-4 shrink-0" />
          <span className="truncate">{att.name}（视频加载失败）</span>
        </div>
      ) : (
        <video
          src={media.url}
          controls
          playsInline
          preload="metadata"
          className="w-full max-h-60 bg-black block"
        />
      )}
      <div className="px-2.5 py-1.5 bg-[var(--terminal-header)] text-[11px] text-[var(--terminal-muted)] flex items-center justify-between gap-2">
        <span className="truncate font-mono">{att.name}</span>
        <span className="shrink-0 font-mono tabular-nums">{formatFileSize(att.size_bytes)}</span>
      </div>
    </div>
  );
}

function FileAttachmentCard({ att }: { att: Attachment }) {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadAuthenticatedFile(att.url, att.name);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleDownload()}
      disabled={downloading}
      className="btn-tactile min-h-[44px] max-w-full rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] hover:border-[var(--border-strong)] px-3 py-2 flex items-center gap-2.5 text-left cursor-pointer"
    >
      <span className="h-8 w-8 rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--primary)]">
        <FileText className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium text-[var(--text-primary)] truncate max-w-[180px]">
          {att.name}
        </span>
        <span className="block text-[10.5px] font-mono text-[var(--text-muted)] tabular-nums">
          {formatFileSize(att.size_bytes)}
        </span>
      </span>
      {downloading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)] shrink-0" />
      ) : (
        <Download className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
      )}
    </button>
  );
}

export function MessageAttachmentsList({
  attachments,
  align = 'end',
  onOpenLightbox,
}: {
  attachments: Attachment[];
  align?: 'start' | 'end';
  onOpenLightbox: (src: string, name: string) => void;
}) {
  if (!attachments || attachments.length === 0) return null;

  const images = attachments.filter((a) => a.kind === 'image');
  const videos = attachments.filter((a) => a.kind === 'video');
  const files = attachments.filter((a) => a.kind === 'file');

  return (
    <div
      className={`flex flex-col gap-2 max-w-[88%] ${
        align === 'end' ? 'items-end' : 'items-start'
      }`}
    >
      {images.length > 0 && (
        <div
          className={`flex flex-wrap gap-1.5 ${
            align === 'end' ? 'justify-end' : 'justify-start'
          }`}
        >
          {images.map((att) => (
            <ImageAttachmentTile key={att.id} att={att} onOpenLightbox={onOpenLightbox} />
          ))}
        </div>
      )}
      {videos.map((att) => (
        <VideoAttachmentCard key={att.id} att={att} />
      ))}
      {files.length > 0 && (
        <div
          className={`flex flex-wrap gap-1.5 ${
            align === 'end' ? 'justify-end' : 'justify-start'
          }`}
        >
          {files.map((att) => (
            <FileAttachmentCard key={att.id} att={att} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ImageLightbox({
  image,
  onClose,
}: {
  image: { src: string; name: string } | null;
  onClose: () => void;
}) {
  useBackOverlay(Boolean(image), onClose);
  const presence = useAnimatedPresence(Boolean(image), 220);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [presence.mounted]);

  const [renderedImage, setRenderedImage] = useState(image);
  if (image && renderedImage !== image) {
    setRenderedImage(image);
  }
  const activeImage = image ?? renderedImage;

  if (!presence.mounted || !activeImage) return null;
  return (
    <dialog
      ref={dialogRef}
      aria-label={`预览图片 ${activeImage.name}`}
      data-overlay-stage={presence.stage}
      className={`overlay-backdrop-${presence.stage} fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-black/80 backdrop-blur-[2px] backdrop:bg-transparent flex flex-col items-center justify-center p-4 ${
        presence.stage === 'exit' ? 'pointer-events-none' : ''
      }`}
      onClick={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="w-full max-w-4xl flex items-center justify-between gap-3 mb-3">
        <span className="text-xs font-mono text-white/85 truncate">{activeImage.name}</span>
        <button
          type="button"
          aria-label="关闭大图预览"
          className="btn-icon h-10 w-10 md:h-9 md:w-9 bg-white/15 hover:bg-white/25 text-white cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <img
        src={activeImage.src}
        alt={activeImage.name}
        onClick={(e) => e.stopPropagation()}
        className={`modal-panel-${presence.stage} max-h-[82vh] max-w-full object-contain rounded-[var(--radius-control)] shadow-2xl`}
      />
    </dialog>
  );
}
