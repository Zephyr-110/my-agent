import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

export function PersonaPortrait({ persona }: { persona: 'ops' | 'pet' }) {
  const [image, setImage] = useState<{ persona: 'ops' | 'pet'; url: string }>();
  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    void api.getPersonaPortrait(persona, controller.signal).then((blob) => {
      if (!blob || controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setImage({ persona, url });
    }).catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [persona]);

  return image?.persona === persona ? (
    <img
      src={image.url}
      alt={persona === 'ops' ? '酷酷定妆图' : '抠抠定妆图'}
      className="mb-4 max-h-64 max-w-full rounded-[var(--radius-control)] object-contain"
    />
  ) : null;
}
