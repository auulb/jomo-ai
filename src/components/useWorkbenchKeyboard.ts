import { useEffect } from 'preact/hooks';
import type { SignalSelectionItem } from '@src/lib/archive-view';

export interface UseWorkbenchKeyboardParams {
  visibleItems: readonly SignalSelectionItem[];
  selectedKey: string | undefined;
  isPackagePulse: boolean;
  searchOpen: boolean;
  drawerOpen: boolean;
  modalOpen?: boolean;
  onToggleSearch: () => void;
  onCloseSearch: () => void;
  onCloseDrawer: () => void;
  onSelectKey: (key: string) => void;
}

export function useWorkbenchKeyboard({
  visibleItems,
  selectedKey,
  isPackagePulse,
  searchOpen,
  drawerOpen,
  modalOpen = false,
  onToggleSearch,
  onCloseSearch,
  onCloseDrawer,
  onSelectKey,
}: UseWorkbenchKeyboardParams): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (modalOpen) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onToggleSearch();
        return;
      }
      if (event.key === 'Escape') {
        if (searchOpen) {
          event.preventDefault();
          onCloseSearch();
          return;
        }
        if (drawerOpen) {
          event.preventDefault();
          onCloseDrawer();
          return;
        }
      }
      if (searchOpen || isPackagePulse || visibleItems.length === 0) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

      event.preventDefault();
      const currentIdx = visibleItems.findIndex((item) => item.key === selectedKey);
      const safeIdx = currentIdx < 0 ? 0 : currentIdx;
      const nextIdx =
        event.key === 'ArrowDown'
          ? Math.min(visibleItems.length - 1, safeIdx + 1)
          : Math.max(0, safeIdx - 1);
      const nextItem = visibleItems[nextIdx];
      if (nextItem) {
        onSelectKey(nextItem.key);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    visibleItems,
    selectedKey,
    isPackagePulse,
    searchOpen,
    drawerOpen,
    modalOpen,
    onToggleSearch,
    onCloseSearch,
    onCloseDrawer,
    onSelectKey,
  ]);
}
