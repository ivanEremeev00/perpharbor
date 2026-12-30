import { useEffect, useState } from 'react';
import { BrandDrawer } from './components/BrandDrawer';
import { DesktopWorkspace } from './components/DesktopWorkspace';
import { Header } from './components/Header';
import { MobileWorkspace } from './components/MobileWorkspace';
import { applyBrandThemeToDocument, useBrandStore } from './store/brandStore';
import { useMarketStore } from './store/marketStore';

const DESKTOP_BREAKPOINT = 900;

export function App() {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= DESKTOP_BREAKPOINT : true,
  );
  const [layoutResetNonce, setLayoutResetNonce] = useState(0);

  const themeId = useBrandStore((s) => s.themeId);
  const accentColor = useBrandStore((s) => s.accentColor);
  const brandName = useBrandStore((s) => s.brandName);

  useEffect(() => {
    applyBrandThemeToDocument(themeId, accentColor, brandName);
  }, [themeId, accentColor, brandName]);

  useEffect(() => {
    const startFeed = useMarketStore.getState().startFeed;
    const stopFeed = useMarketStore.getState().stopFeed;
    startFeed('live');
    return () => {
      stopFeed();
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      setIsDesktop(window.innerWidth >= DESKTOP_BREAKPOINT);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <Header
        isDesktop={isDesktop}
        onResetLayout={() => setLayoutResetNonce((n) => n + 1)}
      />
      {isDesktop ? (
        <DesktopWorkspace resetNonce={layoutResetNonce} />
      ) : (
        <MobileWorkspace />
      )}
      <BrandDrawer />
    </div>
  );
}

export default App;
