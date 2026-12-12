import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { syncBrowserPath } from '../../lib/routes';
import type { PetProfile } from '../../lib/tenant';
import type { AgentConnection } from '../../lib/ws';
import { PetAdoption } from './PetAdoption';
import { TenantChat } from './TenantChat';

export function TenantHome({ connection, onLogout }: { connection: AgentConnection; onLogout: () => void }) {
  const [profile, setProfile] = useState<PetProfile | null | undefined>(undefined);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    syncBrowserPath('/', 'replace');
  }, []);

  useEffect(() => {
    let active = true;
    void api.getPetProfile().then(({ configured, ...pet }) => {
      if (active) setProfile(configured ? pet : null);
    }).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    document.title = profile ? `${profile.name} · Coco` : '领养猫咪 · Coco';
  }, [profile]);

  if (profile) {
    return (
      <TenantChat
        connection={connection}
        profile={profile}
        onProfileUpdated={setProfile}
        onLogout={onLogout}
      />
    );
  }

  return (
    <div data-theme="pet" className="app-shell-viewport relative flex flex-col overflow-y-auto muse-canvas-glow text-[var(--text-primary)]">
      {profile === null ? <PetAdoption onAdopted={setProfile} onLogout={onLogout} /> : (
        <main className="m-auto p-6 text-center">
          {error ? <>
            <p role="alert">猫咪档案加载失败，请检查连接。</p>
            <button type="button" className="btn-primary mt-3 px-4 py-2" onClick={() => { setError(false); setAttempt((n) => n + 1); }}>重试</button>
          </> : <p role="status">正在加载猫咪档案…</p>}
          <button type="button" className="btn-secondary ml-3 px-4 py-2" onClick={onLogout}>退出登录</button>
        </main>
      )}
    </div>
  );
}
