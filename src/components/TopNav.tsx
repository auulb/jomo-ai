import { SECTIONS, type SectionId } from '@shared/index';
import { JomoLogo, MoonIcon, SearchIcon, SunIcon } from './Icons';
import { VipProButton } from './VipProButton';
import { buildHomeUrl, type ThemeMode } from './workbench-helpers';

export interface TopNavProps {
  basePath: string;
  activeSection: 'discover' | SectionId;
  theme: ThemeMode;
  isPro: boolean;
  isAuthenticated: boolean;
  onSelectSection: (sectionId: 'discover' | SectionId) => void;
  onOpenSearch: () => void;
  onOpenLogin: () => void;
  onOpenPro: () => void;
  onToggleTheme: () => void;
}

export function TopNav({
  basePath,
  activeSection,
  theme,
  isPro,
  isAuthenticated,
  onSelectSection,
  onOpenSearch,
  onOpenLogin,
  onOpenPro,
  onToggleTheme,
}: TopNavProps) {
  const isDiscover = activeSection === 'discover';

  return (
    <header class="topbar">
      <div class="topbar-inner">
        <a
          class="brand"
          href={buildHomeUrl(basePath)}
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              onSelectSection('discover');
            }
          }}
        >
          <JomoLogo />
          <span class="brand-name">JOMO</span>
        </a>

        <nav class="top-nav" aria-label="主栏目导航">
          <button
            type="button"
            data-section-id="discover"
            class={`top-nav-tab ${isDiscover ? 'is-active' : ''}`}
            aria-current={isDiscover ? 'page' : undefined}
            onClick={() => onSelectSection('discover')}
          >
            发现
          </button>
          {SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              data-section-id={sec.id}
              class={`top-nav-tab ${activeSection === sec.id ? 'is-active' : ''}`}
              aria-current={activeSection === sec.id ? 'page' : undefined}
              onClick={() => onSelectSection(sec.id)}
            >
              {sec.name}
            </button>
          ))}
        </nav>

        <div class="topbar-actions">
          <button
            type="button"
            class="icon-btn search-trigger"
            onClick={onOpenSearch}
            aria-label="全局检索 (⌘K)"
            title="全局检索 (⌘K)"
          >
            <SearchIcon />
            <span class="search-trigger-label">检索</span>
            <span class="kbd">⌘K</span>
          </button>

          <button type="button" class="vip-nav-login" onClick={onOpenLogin}>
            {isAuthenticated ? '会员' : '登录'}
          </button>

          <VipProButton isPro={isPro} onClick={onOpenPro} />

          <button
            type="button"
            class="icon-btn icon-btn--square"
            onClick={onToggleTheme}
            aria-label="切换白天/黑夜模式"
            title="切换白天/黑夜模式"
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </div>
    </header>
  );
}
