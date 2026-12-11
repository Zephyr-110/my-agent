import { useEffect, useState } from 'react';
import { ArrowRight, Palette } from 'lucide-react';
import type { UploadDto } from '@my-agent/shared';
import { api } from '../lib/api';
import { extractCustomBgUploadId, getPetBackgroundPreset, type PetBackgroundId } from '../lib/petBackgrounds';
import type { WsSubscribeFn } from '../lib/ws';
import { PageHeader } from './PageHeader';
import { PetBackgroundLayer } from './PetBackgroundLayer';
import { PersonaPortrait } from './pet/PersonaPortrait';

interface PetViewProps {
  isActive: boolean;
  petBgId: PetBackgroundId;
  onMissingPetBg?: (id: PetBackgroundId) => void;
  subscribeWs: WsSubscribeFn;
  onNavigateSettingsAppearance: () => void;
}

export function PetView({ isActive, petBgId, onMissingPetBg, subscribeWs, onNavigateSettingsAppearance }: PetViewProps) {
  const [pendingDraftCount, setPendingDraftCount] = useState<number | null>(null);
  const [customBgs, setCustomBgs] = useState<UploadDto[]>([]);
  const customUploadId = extractCustomBgUploadId(petBgId);

  useEffect(() => {
    if (!isActive) return;
    let active = true;
    const refresh = () => api.getOpsPetDraftPage(undefined, 1).then(({ pendingDraftCount }) => {
      if (active) setPendingDraftCount(pendingDraftCount);
    }).catch(() => {});
    void refresh();
    const unsubscribe = subscribeWs((event) => {
      if (event.type === 'pet.draft_submitted') void refresh();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isActive, subscribeWs]);

  useEffect(() => {
    if (!customUploadId || !isActive) return;
    let active = true;
    void api.listUploads('pet_background', 20).then((uploads) => {
      if (active) setCustomBgs(uploads);
    }).catch(() => {});
    return () => { active = false; };
  }, [customUploadId, isActive]);

  const activeCustomBg = customUploadId
    ? customBgs.find((b) => b.id === customUploadId) ?? null
    : null;
  const activeBgPreset = getPetBackgroundPreset(petBgId);
  const currentBgName = customUploadId ? activeCustomBg?.name ?? '自定义背景' : activeBgPreset.name;
  const currentBgDesc = customUploadId
    ? activeCustomBg?.is_animated
      ? '已启用自定义动图背景（切后台或运维面自动冻结省电）'
      : '已启用自定义静态背景图（多端自动同步）'
    : activeBgPreset.description;

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
      <div data-page-stagger-root="true" className="max-w-4xl mx-auto space-y-5">
        <PageHeader title="抠抠" description="陪伴与外观" />
        {isActive && <PersonaPortrait persona="pet" />}
        {pendingDraftCount !== null && (
          <p className="text-xs text-[var(--text-secondary)] tabular-nums">待审草稿 {pendingDraftCount}</p>
        )}
        <button
          type="button"
          onClick={onNavigateSettingsAppearance}
          className="btn-tactile muse-card w-full p-[var(--density-card-pad)] text-left flex flex-col sm:flex-row sm:items-center gap-4 hover:border-[var(--border-strong)] group cursor-pointer"
        >
          <div className="relative h-28 sm:h-24 w-full sm:w-44 shrink-0 rounded-[var(--radius-control)] border border-[var(--border)] overflow-hidden bg-[var(--bg-canvas)]">
            <div
              data-theme="pet"
              data-pet-bg-preview="true"
              className="relative h-full w-full bg-[var(--bg-canvas)]"
            >
              <PetBackgroundLayer
                bgId={petBgId}
                isPetTheme
                forcePetPreview
                isActiveSurface={isActive}
                onMissingBackground={onMissingPetBg}
              />
              <div className="relative z-10 h-full p-2.5 flex flex-col justify-between pointer-events-none">
                <div className="self-end h-3.5 w-16 rounded-full bg-[var(--primary-soft)] border border-[var(--border)]" />
                <div className="self-start h-5 w-24 rounded-[var(--radius-control)] bg-[var(--bg-card)] border border-[var(--border)] shadow-xs" />
              </div>
            </div>
          </div>

          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <Palette className="h-4 w-4 text-[var(--primary)] shrink-0" />
              <span className="text-[15px] font-bold text-[var(--text-primary)]">
                宠物面内容区背景
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                当前：{currentBgName}
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {currentBgDesc}
            </p>
            <div className="pt-1 text-xs font-semibold text-[var(--primary)] inline-flex items-center gap-1">
              <span>前往「设置 → 外观」更换或上传背景</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </div>
          </div>
        </button>
      </div>
    </div>
  );
}
